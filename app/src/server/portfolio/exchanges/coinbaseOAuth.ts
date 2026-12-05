/**
 * Coinbase, connected with "Sign in with Coinbase" (OAuth 2.0 + PKCE).
 *
 * ## Why this exists alongside `coinbase.ts`
 *
 * `coinbase.ts` connects with a CDP API key the user creates and pastes. That
 * works, and it is the wrong primary flow for a multi-user product: it asks
 * every customer to generate a credential in a developer portal, choose a
 * signature algorithm, and trust us with a secret whose permissions we cannot
 * verify — a key created with Trade or Transfer enabled looks identical to a
 * read-only one from here. OAuth inverts all three. Coinbase renders the
 * consent screen, Coinbase enforces the scope list, and the user can see and
 * revoke the grant from their own account page.
 *
 * So this is now the only way to connect Coinbase. The key path stays in the
 * codebase because connections made with it are still live and still syncing;
 * see the dispatcher in `coinbase.ts`.
 *
 * ## The flow, and the two parts that are easy to get wrong
 *
 * `login.coinbase.com/oauth2/auth` → user consents → back to
 * `/exchanges/callback/coinbase?code=…&state=…` → `POST /oauth2/token`.
 *
 * - **PKCE is real here, unlike on Uphold.** Coinbase accepts
 *   `code_challenge` / `code_challenge_method=S256` on the authorize request
 *   and requires the matching `code_verifier` at token exchange. The verifier
 *   has to survive a round trip through the user's browser, and it is a secret,
 *   so it rides inside the signed `state` token *sealed* — see `oauthState.ts`.
 *   An attacker who intercepts the redirect gets the code and an opaque blob.
 * - **Refresh tokens rotate.** Every refresh invalidates the refresh token that
 *   was used and issues a new one. That makes persistence part of the refresh,
 *   not a step after it: a refresh whose result is dropped on the floor has
 *   permanently broken the connection. `refreshTokens` returns the new pair and
 *   `exchanges/index.ts` writes it before using it.
 *
 * ## Reading balances
 *
 * `GET /v2/accounts` — the Coinbase App API, not Advanced Trade. `/v2` is what
 * `wallet:accounts:read` grants, it covers every wallet on the account, and its
 * balances are what the person sees in the Coinbase app. The key-based adapter
 * reads `/api/v3/brokerage/accounts` instead, which is a different shape and a
 * different definition of "balance"; the two normalizers are deliberately
 * separate rather than one function with branches, because the difference is
 * semantic and hiding it would produce a total nobody can explain.
 */

import { createHash, randomBytes } from 'node:crypto';
import { getConfig } from 'modelence/server';

import type {
  ExchangeCredentials,
  NormalizedBalances,
  ExchangeBalance,
  SkippedBalance,
} from './types';
import { ExchangeAuthError, ExchangeRateLimitError, ExchangeUnavailableError } from './types';
import { COINBASE_V2_ACCOUNTS_FIXTURE, COINBASE_V2_USER_FIXTURE } from './fixtures';

const LOGIN = 'https://login.coinbase.com';
const API = 'https://api.coinbase.com';

/**
 * Every scope requested, and nothing else.
 *
 * - `wallet:accounts:read` — the balances. The whole point.
 * - `wallet:user:read` — the account id, which is what stops the same Coinbase
 *   account being connected twice and every balance on it counted twice.
 * - `wallet:transactions:read` — not read yet. Requested now anyway, because
 *   adding a scope later forces every existing user back through the consent
 *   screen, and "we will need to ask again in a fortnight" is worse friction
 *   than one extra read-only line on today's consent screen. It grants reading
 *   a transaction list; it cannot create one.
 *
 * Never `wallet:transactions:send`, `wallet:transactions:transfer`,
 * `wallet:buys:create`, `wallet:sells:create`, `wallet:payment-methods:*`, or
 * any other write. A grant that can move money is not a grant a portfolio
 * tracker has any business holding.
 */
const SCOPES = 'wallet:accounts:read wallet:user:read wallet:transactions:read';

/**
 * Coinbase dates its API rather than versioning it. Pinned, so a change on
 * their side shows up as a deliberate edit here instead of as a response shape
 * that quietly stopped matching.
 */
const CB_VERSION = '2021-08-06';

export const COINBASE_REDIRECT_PATH = '/exchanges/callback/coinbase';

const PAGE_LIMIT = 100;
/** An account with more wallets than this is not an account, it's a loop. */
const MAX_PAGES = 20;
const REQUEST_TIMEOUT_MS = 15_000;

/**
 * Refresh this far before the token actually dies.
 *
 * A sync that starts 20 seconds before expiry can finish after it, so treating
 * "expired" as literal produces an avoidable 401 on a token we were holding a
 * valid refresh for.
 */
const REFRESH_SKEW_MS = 5 * 60 * 1000;

/* --------------------------------------------------------------- types --- */

/** The subset of `GET /v2/accounts` this adapter reads. */
export interface CoinbaseV2Account {
  id?: string;
  name?: string;
  type?: string;
  /** An object on current API dates, a bare code on older ones. */
  currency?: { code?: string; name?: string; type?: string } | string;
  balance?: { amount?: string; currency?: string } | null;
}

export interface CoinbaseV2AccountsResponse {
  data?: CoinbaseV2Account[];
  pagination?: { next_starting_after?: string | null; next_uri?: string | null } | null;
}

/** What `POST /oauth2/token` hands back, and what we keep of it. */
export interface CoinbaseTokenSet {
  accessToken: string;
  refreshToken: string;
  /** ISO 8601. Absent would mean "never expires", which Coinbase never says. */
  expiresAt: string;
  /** Recorded so a scope Coinbase declined to grant is visible, not assumed. */
  scope: string;
}

/* --------------------------------------------------------- normalizing --- */

/** Fiat we can value without an FX feed. Same rule as the key-based adapter. */
const PRICEABLE_FIAT = new Set(['USD', 'USDC', 'USDT']);

function parseAmount(raw: unknown): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  if (typeof raw !== 'string') return 0;
  const parsed = Number(raw.trim());
  return Number.isFinite(parsed) ? parsed : 0;
}

function currencyOf(account: CoinbaseV2Account): { code: string; isFiat: boolean } {
  const raw = account?.currency;
  if (typeof raw === 'string') {
    const code = raw.trim().toUpperCase();
    // No type information on the old shape, so fall back to the account type.
    return { code, isFiat: String(account?.type ?? '').toLowerCase() === 'fiat' };
  }
  const code = String(raw?.code ?? '').trim().toUpperCase();
  const isFiat =
    String(raw?.type ?? '').toLowerCase() === 'fiat' ||
    String(account?.type ?? '').toLowerCase() === 'fiat';
  return { code, isFiat };
}

/**
 * `GET /v2/accounts` → unified balances.
 *
 * Exported and pure so every judgement below is testable against a fixture with
 * no network, no token and no database.
 *
 * - **`balance.amount` is taken as the whole balance.** `/v2` reports one
 *   figure per wallet and has no separate hold field — unlike Advanced Trade,
 *   where available and held are split and the key-based adapter adds them. So
 *   there is nothing to add here, and nothing missing.
 * - **Zero balances are dropped silently.** Coinbase creates a wallet for every
 *   listed asset, so an untouched account can return two hundred empty rows.
 *   Nothing is lost by dropping them, so nothing needs reporting.
 * - **USD becomes an `other`-class row priced at exactly 1.00.** Cash on an
 *   exchange is part of net worth. Filing it as `crypto` would distort the
 *   allocation split, and dropping it would understate the total.
 * - **Other fiat is skipped and named.** There is no FX feed, and valuing EUR
 *   at a dollar would be a fabricated number.
 * - **Rows collapse on the currency code, not the wallet id.** Two wallets in
 *   the same currency — Coinbase does this — must be one position, or the same
 *   coins appear twice.
 */
export function normalizeCoinbaseV2Accounts(accounts: CoinbaseV2Account[]): NormalizedBalances {
  const byAsset = new Map<string, ExchangeBalance>();
  const skipped = new Map<string, SkippedBalance>();

  for (const account of accounts) {
    const { code, isFiat } = currencyOf(account);
    if (!code) continue;

    const quantity = parseAmount(account?.balance?.amount);
    if (quantity <= 0) continue;

    if (isFiat && !PRICEABLE_FIAT.has(code)) {
      skipped.set(code, {
        assetKey: code,
        reason: `${code} balance not imported — Hawkfolio has no foreign exchange feed, so it can't be valued in USD.`,
      });
      continue;
    }

    const existing = byAsset.get(code);
    if (existing) {
      existing.quantity += quantity;
      continue;
    }

    const isCash = isFiat && code === 'USD';
    byAsset.set(code, {
      assetKey: code,
      symbol: code,
      name: isCash ? 'US dollars' : code,
      quantity,
      assetClass: isCash ? 'other' : 'crypto',
      priceMode: isCash ? 'manual' : 'live',
      unitPrice: isCash ? 1 : null,
    });
  }

  return {
    balances: [...byAsset.values()].sort((a, b) => a.symbol.localeCompare(b.symbol)),
    skipped: [...skipped.values()],
  };
}

/* --------------------------------------------------------------- setup --- */

function mockMode(): boolean {
  return Boolean(getConfig('portfolio.exchangeMockMode'));
}

function clientId(): string {
  return String(getConfig('portfolio.coinbaseClientId') ?? '').trim();
}

function clientSecret(): string {
  return String(getConfig('portfolio.coinbaseClientSecret') ?? '').trim();
}

/** True when an OAuth application is registered and the flow can start at all. */
export function isCoinbaseOAuthConfigured(): boolean {
  return Boolean(clientId() && clientSecret());
}

/**
 * The redirect URL the Coinbase OAuth application has to be registered with.
 *
 * Derived from the site URL rather than hardcoded: sandbox and production are
 * different hosts, and Coinbase matches the registered value exactly. Shown in
 * the UI so the string being registered is the string the server will be
 * reached at, character for character.
 */
export function coinbaseRedirectUri(): string {
  const base = String(getConfig('_system.site.url') ?? '').replace(/\/+$/, '');
  return `${base}${COINBASE_REDIRECT_PATH}`;
}

/* ---------------------------------------------------------------- pkce --- */

export interface PkcePair {
  /** Secret. Never leaves the server unsealed. */
  verifier: string;
  /** Public. Goes in the authorize URL. */
  challenge: string;
}

/**
 * A fresh PKCE pair, S256.
 *
 * 64 random bytes base64url-encode to 86 characters, inside Coinbase's 43–128
 * range with room to spare. `plain` is never used: it puts the verifier in the
 * authorize URL, which defeats the entire mechanism.
 */
export function createPkcePair(): PkcePair {
  const verifier = randomBytes(64).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

/**
 * Where to send the browser.
 *
 * `account=all` matters: without it Coinbase asks the user to pick a single
 * wallet, and a portfolio tracker that can see one of someone's eleven wallets
 * reports a wrong total rather than a partial one.
 */
export function coinbaseAuthorizeUrl(state: string, codeChallenge: string): string {
  const id = clientId();
  if (!id) {
    throw new Error(
      'Coinbase is not set up on this server yet. Add the Coinbase OAuth client id and secret in the Modelence dashboard configuration.'
    );
  }

  const query = new URLSearchParams({
    response_type: 'code',
    client_id: id,
    redirect_uri: coinbaseRedirectUri(),
    scope: SCOPES,
    state,
    account: 'all',
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  });

  return `${LOGIN}/oauth2/auth?${query.toString()}`;
}

/* --------------------------------------------------------------- token --- */

function tokenError(detail: string): ExchangeAuthError {
  return new ExchangeAuthError(
    `Coinbase would not complete this connection (${detail}). Start the connection again from the exchanges page.`
  );
}

/**
 * One call against the token endpoint.
 *
 * Form-encoded, which is what RFC 6749 specifies and what Coinbase's unified
 * login endpoint accepts. The client secret is in the body rather than a Basic
 * header because that is the form Coinbase documents; either is permitted by
 * the spec, and mixing them is how you get an `invalid_client` with no clue
 * attached.
 *
 * Not retried. A token request either succeeds or has consumed a single-use
 * code, and repeating it turns one legible failure into two.
 */
async function tokenRequest(body: Record<string, string>): Promise<CoinbaseTokenSet> {
  const id = clientId();
  const secret = clientSecret();
  if (!id || !secret) {
    throw new Error('Coinbase OAuth is not configured on this server.');
  }

  let response: Response;
  try {
    response = await fetch(`${LOGIN}/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ...body, client_id: id, client_secret: secret }).toString(),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new ExchangeUnavailableError(`Could not reach Coinbase: ${(error as Error).message}`);
  }

  let payload: Record<string, unknown>;
  try {
    payload = (await response.json()) as Record<string, unknown>;
  } catch {
    throw new ExchangeUnavailableError(`Coinbase returned an unreadable token response (${response.status}).`);
  }

  if (!response.ok) {
    // Coinbase names the fault in `error`; the description is free text and can
    // contain the request, so only the short code is surfaced.
    throw tokenError(String(payload?.error ?? response.status));
  }

  const accessToken = String(payload?.access_token ?? '').trim();
  const refreshToken = String(payload?.refresh_token ?? '').trim();
  if (!accessToken) throw tokenError('no access token was returned');
  if (!refreshToken) {
    // Without one, the connection dies in an hour with no way back except
    // re-consent. Better to refuse now than to store something that expires.
    throw tokenError('no refresh token was returned');
  }

  const expiresIn = Number(payload?.expires_in);
  return {
    accessToken,
    refreshToken,
    expiresAt: new Date(
      Date.now() + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600) * 1000
    ).toISOString(),
    scope: String(payload?.scope ?? SCOPES),
  };
}

/** Redeem the authorization code. The verifier must match the challenge sent. */
export function exchangeCodeForTokens(code: string, codeVerifier: string): Promise<CoinbaseTokenSet> {
  return tokenRequest({
    grant_type: 'authorization_code',
    code,
    redirect_uri: coinbaseRedirectUri(),
    code_verifier: codeVerifier,
  });
}

/**
 * Trade the refresh token for a new pair.
 *
 * The old refresh token is dead when this returns, whether or not the caller
 * stores the new one. That is Coinbase's design (rotation), and it is why the
 * caller persists before using.
 */
export function refreshTokens(refreshToken: string): Promise<CoinbaseTokenSet> {
  return tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });
}

/**
 * Ask Coinbase to revoke the grant.
 *
 * Best effort by design: the caller deletes our copy regardless. Someone who
 * asked us to stop holding their token should not be told "no, Coinbase is
 * down". Coinbase requires the client credentials on revoke, which is why this
 * cannot be a bare token POST.
 */
export async function revokeCoinbaseToken(accessToken: string): Promise<void> {
  const id = clientId();
  const secret = clientSecret();
  if (!id || !secret) return;

  const response = await fetch(`${LOGIN}/oauth2/revoke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: accessToken, client_id: id, client_secret: secret }).toString(),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) throw new Error(`Coinbase revoke returned ${response.status}`);
}

/* ------------------------------------------------------------ requests --- */

/**
 * One authenticated GET against the Coinbase App API, with backoff.
 *
 * 401 and 403 are never retried and become {@link ExchangeAuthError}, which is
 * what the sync layer turns into a refresh attempt and, failing that, into
 * `needs_reauth`.
 */
async function authedFetch(accessToken: string, path: string, query: Record<string, string> = {}): Promise<any> {
  const search = new URLSearchParams(query).toString();
  const url = `${API}${path}${search ? `?${search}` : ''}`;

  let lastError: Error | null = null;

  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, Math.min(1000 * 2 ** (attempt - 1), 8000)));
    }

    let response: Response;
    try {
      response = await fetch(url, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'CB-VERSION': CB_VERSION,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      lastError = new ExchangeUnavailableError(`Could not reach Coinbase: ${(error as Error).message}`);
      continue;
    }

    if (response.status === 401 || response.status === 403) {
      throw new ExchangeAuthError(
        'Coinbase rejected this connection. The authorization was revoked, or it expired and could not be renewed. Reconnect the account.'
      );
    }

    if (response.status === 429) {
      const retryAfter = Number(response.headers.get('retry-after'));
      lastError = new ExchangeRateLimitError(
        'Coinbase is rate limiting this connection.',
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null
      );
      if (Number.isFinite(retryAfter) && retryAfter > 0) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(retryAfter * 1000, 10_000)));
      }
      continue;
    }

    if (response.status >= 500) {
      lastError = new ExchangeUnavailableError(`Coinbase returned ${response.status}.`);
      continue;
    }

    if (!response.ok) throw new ExchangeUnavailableError(`Coinbase returned ${response.status}.`);

    try {
      return await response.json();
    } catch {
      throw new ExchangeUnavailableError('Coinbase returned a response that could not be read.');
    }
  }

  throw lastError ?? new ExchangeUnavailableError('Coinbase did not respond.');
}

/** Walk `pagination.next_starting_after` until Coinbase stops offering one. */
async function fetchAllV2Accounts(accessToken: string): Promise<CoinbaseV2Account[]> {
  const accounts: CoinbaseV2Account[] = [];
  let startingAfter = '';

  for (let page = 0; page < MAX_PAGES; page++) {
    const query: Record<string, string> = { limit: String(PAGE_LIMIT) };
    if (startingAfter) query.starting_after = startingAfter;

    const body = (await authedFetch(accessToken, '/v2/accounts', query)) as CoinbaseV2AccountsResponse;
    if (Array.isArray(body?.data)) accounts.push(...body.data);

    const next = body?.pagination?.next_starting_after;
    if (!next) break;
    startingAfter = String(next);
  }

  return accounts;
}

/**
 * The Coinbase account id behind this grant.
 *
 * Used as the duplicate-detection key. It has to be the *account's* id and not
 * the token's, because one account can hold any number of grants — fingerprint
 * the token and the same account connects twice and every balance counts twice.
 */
export async function fetchCoinbaseAccountId(accessToken: string): Promise<{ id: string; display: string }> {
  const body = mockMode() ? COINBASE_V2_USER_FIXTURE : await authedFetch(accessToken, '/v2/user');
  const data = (body as { data?: Record<string, unknown> })?.data ?? {};

  const id = String(data?.id ?? '').trim();
  if (!id) {
    throw new ExchangeAuthError(
      'Coinbase did not say which account this authorization belongs to. Start the connection again.'
    );
  }

  // Email when the grant includes it, otherwise the id. Never a secret: this is
  // the string the connection card shows, masked.
  const display = String(data?.email ?? data?.name ?? id).trim() || id;
  return { id, display };
}

/* ------------------------------------------------------------ lifecycle --- */

/** True when a stored credential set came from OAuth rather than a pasted key. */
export function isCoinbaseOAuthCredentials(credentials: ExchangeCredentials): boolean {
  return Boolean(String(credentials.accessToken ?? '').trim());
}

export function requireCoinbaseAccessToken(credentials: ExchangeCredentials): string {
  const token = String(credentials.accessToken ?? '').trim();
  if (!token) {
    throw new ExchangeAuthError('This Coinbase connection has no stored authorization. Reconnect the account.');
  }
  return token;
}

/**
 * Should this credential set be refreshed before use?
 *
 * Exported and pure so the skew logic is testable without a clock stub.
 */
export function coinbaseTokenNeedsRefresh(credentials: ExchangeCredentials, now = Date.now()): boolean {
  if (!String(credentials.refreshToken ?? '').trim()) return false;

  const expiresAt = Date.parse(String(credentials.expiresAt ?? ''));
  // An unparseable or absent expiry means we do not know, and the safe reading
  // of "we do not know" is "refresh it" — a wasted refresh costs one request,
  // a missed one costs the user a failed sync.
  if (!Number.isFinite(expiresAt)) return true;

  return expiresAt - now <= REFRESH_SKEW_MS;
}

export function coinbaseCredentialsFromTokens(
  tokens: CoinbaseTokenSet,
  accountId: string
): ExchangeCredentials {
  return {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresAt: tokens.expiresAt,
    scope: tokens.scope,
    accountId,
  };
}

/** Step two of the connect: redeem the code and resolve the account id. */
export async function connectCoinbaseOAuth(params: Record<string, string>): Promise<ExchangeCredentials> {
  const code = String(params.code ?? '').trim();
  const codeVerifier = String(params.codeVerifier ?? '').trim();
  if (!code) throw tokenError('no authorization code came back');
  if (!codeVerifier) {
    throw tokenError('the proof key for this authorization was missing');
  }

  if (mockMode()) {
    const tokens: CoinbaseTokenSet = {
      accessToken: 'mock-coinbase-access-token',
      refreshToken: 'mock-coinbase-refresh-token',
      expiresAt: new Date(Date.now() + 3600 * 1000).toISOString(),
      scope: SCOPES,
    };
    const { id } = await fetchCoinbaseAccountId(tokens.accessToken);
    return coinbaseCredentialsFromTokens(tokens, id);
  }

  const tokens = await exchangeCodeForTokens(code, codeVerifier);
  const { id } = await fetchCoinbaseAccountId(tokens.accessToken);
  return coinbaseCredentialsFromTokens(tokens, id);
}

/** Every balance on the account, paginated and normalized. */
export async function coinbaseOAuthBalances(credentials: ExchangeCredentials): Promise<NormalizedBalances> {
  const accounts = mockMode()
    ? (COINBASE_V2_ACCOUNTS_FIXTURE.data as CoinbaseV2Account[])
    : await fetchAllV2Accounts(requireCoinbaseAccessToken(credentials));

  return normalizeCoinbaseV2Accounts(accounts);
}
