/**
 * Uphold adapter — reads card balances over OAuth 2.0.
 *
 * ## Why OAuth and not a key
 *
 * Uphold does issue a Personal Access Token, and it would have been a much
 * smaller feature. Its own documentation is the reason we don't use one: a PAT
 * *"provides full access to your user account and bypasses Two Factor
 * Authentication"*, and the scope cannot be narrowed. Storing one would mean
 * this database holds a credential that can move money — the exact thing the
 * exchanges page promises it never does, and a promise Coinbase's view-only key
 * actually keeps.
 *
 * The authorization-code flow costs a redirect and a registered application,
 * and buys a token limited to `cards:read user:read`. Neither scope can
 * transact. That is the whole trade.
 *
 * ## The flow, end to end
 *
 * 1. `authorizeUrl()` builds a link to `wallet.uphold.com/authorize/<clientId>`
 *    carrying a signed `state` (see `oauthState.ts`).
 * 2. Uphold sends the browser back to the app's **registered** redirect URL
 *    with `code` and the same `state`.
 * 3. `connect()` redeems the code at `POST /oauth2/token` using HTTP Basic with
 *    the client id and secret, then immediately calls `/v0/me` to learn which
 *    Uphold account this is.
 *
 * Note what step 3 does *not* send: a `redirect_uri`. Uphold pins the redirect
 * URL to the registered application and rejects attempts to vary it per
 * request, so there is no parameter to pass and no parameter to get wrong.
 *
 * Tokens come back with `expires_in: null` — they do not expire on a clock.
 * They *are* invalidated when the user changes their Uphold password or revokes
 * the application, which surfaces as a 401 and therefore as `needs_reauth`.
 * There is no refresh token to store, so there is nothing to refresh.
 */

import { getConfig } from 'modelence/server';

import type { AssetClass, PriceMode } from '../../../shared/portfolio';

import type {
  ExchangeAdapter,
  ExchangeBalance,
  ExchangeCredentials,
  NormalizedBalances,
  SkippedBalance,
} from './types';
import { ExchangeAuthError, ExchangeRateLimitError, ExchangeUnavailableError } from './types';
import { UPHOLD_ASSETS_FIXTURE, UPHOLD_CARDS_FIXTURE } from './fixtures';

const API = 'https://api.uphold.com';
const AUTHORIZE_BASE = 'https://wallet.uphold.com/authorize';

/**
 * The narrowest scopes that make the feature work, plus one for the next slice.
 *
 * `cards:read` is the balances. `user:read` exists solely to read one stable
 * account identifier at connect time, which is what stops the same Uphold
 * account being connected twice and double-counting every balance on it — a
 * failure mode this portfolio has been bitten by before. Nothing else from the
 * user object is read, and nothing else is stored.
 *
 * `transactions:read` is not read yet. It is requested now because Uphold, like
 * Coinbase, mints a token against a fixed scope list: widening the list later
 * sends every existing user back through the consent screen, and one extra
 * read-only line today is cheaper than that. It cannot create a transaction —
 * that is `transactions:write`, which this app never asks for.
 *
 * Deliberately absent: `accounts:read`. Uphold's accounts are linked banks and
 * cards used as funding sources, not holdings, and this app reads none of them.
 * Requesting a scope we do not use would make the rest of the list less
 * believable.
 */
const SCOPES = 'cards:read user:read transactions:read';

/** Uphold's cap. Asking for more in one Range header is a 416. */
const PAGE_SIZE = 50;
/** 20 pages of cards is 1000 cards; nobody has that, so it's a runaway guard. */
const MAX_PAGES = 20;
const REQUEST_TIMEOUT_MS = 15_000;

/** The path Uphold must be told to redirect to. Registered, not per-request. */
export const UPHOLD_REDIRECT_PATH = '/exchanges/callback/uphold';

/* --------------------------------------------------------------- types --- */

/** The subset of a card object this adapter reads. */
export interface UpholdCard {
  id?: string;
  label?: string;
  currency?: string;
  /** Spendable now. */
  available?: string;
  /** Everything held, including amounts pending settlement. */
  balance?: string;
  /** Uphold's own valuation of the card, usually in the account's currency. */
  normalized?: Array<{ available?: string; balance?: string; currency?: string }> | null;
}

/**
 * Uphold's taxonomy, from `GET /v0/assets`. Worth reading literally: `fiat` and
 * `commodity` are things our price feeds cannot quote, `equity` is a real
 * ticker our stock feed can, and the three token types are all crypto.
 */
export type UpholdAssetType =
  | 'commodity'
  | 'cryptocurrency'
  | 'equity'
  | 'fiat'
  | 'stablecoin'
  | 'utility_token';

export interface UpholdAsset {
  code?: string;
  name?: string;
  type?: string;
}

/* --------------------------------------------------------- normalizing --- */

function parseAmount(raw: unknown): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  if (typeof raw !== 'string') return 0;
  const parsed = Number(raw.trim());
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Uphold's USD valuation of a card, when it published one. */
function normalizedUsd(card: UpholdCard): number | null {
  for (const entry of card.normalized ?? []) {
    if (String(entry?.currency ?? '').toUpperCase() !== 'USD') continue;
    const value = parseAmount(entry?.balance ?? entry?.available);
    if (value > 0) return value;
  }
  return null;
}

interface Classification {
  assetClass: AssetClass;
  priceMode: PriceMode;
}

/**
 * How a currency code should be priced and filed.
 *
 * Split out and exported because it is the judgement call in this adapter and
 * the one most likely to be wrong later, when Uphold adds an asset type.
 *
 * - **Crypto (including stablecoins and utility tokens) prices live.** Uphold
 *   publishes its own rate for every card, and using it would have been easier
 *   — but then BTC held on Uphold and BTC held in a wallet would carry
 *   different unit prices, and the overview groups them into one row. Two
 *   prices for one asset reads as a bug, so the shared feed wins.
 * - **Equities price live too**, through the same Nasdaq feed manual stock
 *   entries use. This is the reason the adapter bothers to fetch Uphold's asset
 *   list at all: `TSLA` and a crypto ticker are indistinguishable as strings,
 *   and guessing wrong means pricing a share off a coin feed.
 * - **Fiat and precious metals are pinned to Uphold's rate.** There is no FX or
 *   spot-metal feed in this app, so the alternatives were to drop the balance
 *   (Coinbase's rule, because Coinbase gives us nothing better) or to use the
 *   custodian's own number. Uphold hands us a USD valuation with the balance,
 *   and a value that refreshes on sync beats an omission that never refreshes
 *   at all. Filed under `other` so it can't distort the crypto/stock split.
 * - **USD is cash at exactly a dollar**, never looked up as a ticker.
 */
export function classifyUpholdAsset(code: string, type: UpholdAssetType | undefined): Classification {
  if (code === 'USD') return { assetClass: 'other', priceMode: 'manual' };

  switch (type) {
    case 'cryptocurrency':
    case 'stablecoin':
    case 'utility_token':
      return { assetClass: 'crypto', priceMode: 'live' };
    case 'equity':
      return { assetClass: 'stock', priceMode: 'live' };
    case 'fiat':
    case 'commodity':
      return { assetClass: 'other', priceMode: 'manual' };
    default:
      /*
       * An asset Uphold lists that we have no type for — a new listing, or the
       * asset fetch failed. Pricing it from Uphold's own number is the safe
       * answer: it is certainly right for the balance, whereas guessing
       * `crypto` and looking the symbol up could match an unrelated coin with
       * the same ticker and report a number that is confidently wrong.
       */
      return { assetClass: 'other', priceMode: 'manual' };
  }
}

/**
 * Uphold cards → unified balances.
 *
 * Pure and exported so every rule above is unit-tested against a fixture with
 * no network, no token and no database.
 *
 * Rules that are decisions rather than accidents:
 *
 * - **`balance`, not `available`.** `available` excludes amounts still settling;
 *   those are the user's money and dropping them makes a portfolio dip after a
 *   deposit for no visible reason. Same call as counting Coinbase's `hold`.
 * - **Zero-balance cards are dropped silently.** Uphold keeps a card around
 *   after it empties, and an account can accumulate dozens. Nothing is lost, so
 *   nothing needs reporting.
 * - **Cards collapse by currency.** Uphold explicitly allows several cards in
 *   the same currency; keying on the card id instead would show BTC three times
 *   and invite the user to think they hold three positions.
 * - **A manual-priced card with no USD valuation is skipped, not zeroed.** That
 *   is the one case where we genuinely cannot say what something is worth.
 */
export function normalizeUpholdCards(
  cards: UpholdCard[],
  assetTypes: Map<string, UpholdAssetType>,
  assetNames: Map<string, string> = new Map()
): NormalizedBalances {
  const byAsset = new Map<string, ExchangeBalance & { usd: number | null }>();
  const skipped = new Map<string, SkippedBalance>();

  for (const card of cards) {
    const code = String(card?.currency ?? '').trim().toUpperCase();
    if (!code) continue;

    const quantity = parseAmount(card?.balance ?? card?.available);
    if (quantity <= 0) continue;

    const { assetClass, priceMode } = classifyUpholdAsset(code, assetTypes.get(code));
    const usd = code === 'USD' ? quantity : normalizedUsd(card);

    if (priceMode === 'manual' && usd === null) {
      skipped.set(code, {
        assetKey: code,
        reason: `${code} balance not imported — Uphold did not return a US dollar value for it, and Hawkfolio has no price feed that covers it.`,
      });
      continue;
    }

    const existing = byAsset.get(code);
    if (existing) {
      existing.quantity += quantity;
      // Values add before the unit price is derived, so two cards in the same
      // currency yield one blended rate rather than whichever came last.
      if (usd !== null) existing.usd = (existing.usd ?? 0) + usd;
      continue;
    }

    byAsset.set(code, {
      assetKey: code,
      symbol: code,
      name: code === 'USD' ? 'US dollars' : (assetNames.get(code) ?? code),
      quantity,
      assetClass,
      priceMode,
      unitPrice: null,
      usd,
    });
  }

  const balances: ExchangeBalance[] = [...byAsset.values()].map(({ usd, ...balance }) => ({
    ...balance,
    // Derived last, from the summed quantity and the summed value.
    unitPrice:
      balance.priceMode === 'manual' && usd !== null && balance.quantity > 0
        ? usd / balance.quantity
        : null,
  }));

  return {
    balances: balances.sort((a, b) => a.symbol.localeCompare(b.symbol)),
    skipped: [...skipped.values()],
  };
}

/* ------------------------------------------------------- the asset list --- */

interface AssetCatalogue {
  /** `code` → what kind of thing it is. Drives pricing. */
  types: Map<string, UpholdAssetType>;
  /** `code` → "Basic Attention Token". Decoration, but free with the fetch. */
  names: Map<string, string>;
}

let assetCache: (AssetCatalogue & { at: number }) | null = null;

/** Uphold adds assets, it does not reclassify them. A day is plenty. */
const ASSET_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * The type of every asset Uphold lists, cached process-wide.
 *
 * Unauthenticated and identical for everyone, so it is cached globally rather
 * than per connection — one fetch a day serves every user's sync.
 *
 * Failure is deliberately not fatal. An empty map means every non-USD card
 * falls to the `default` branch of `classifyUpholdAsset` and gets Uphold's own
 * valuation, which is a worse portfolio (no live crypto prices) but a correct
 * one. Refusing to sync because a decoration lookup failed would be the wrong
 * trade.
 */
async function loadAssetCatalogue(): Promise<AssetCatalogue> {
  if (assetCache && Date.now() - assetCache.at < ASSET_TTL_MS) return assetCache;

  const types = new Map<string, UpholdAssetType>();
  const names = new Map<string, string>();

  try {
    const assets = mockMode()
      ? (UPHOLD_ASSETS_FIXTURE as UpholdAsset[])
      : await fetchPaged<UpholdAsset>('/v0/assets', null);

    for (const asset of assets) {
      const code = String(asset?.code ?? '').trim().toUpperCase();
      if (!code) continue;
      if (asset?.type) types.set(code, asset.type as UpholdAssetType);
      if (asset?.name) names.set(code, String(asset.name));
    }
  } catch (error) {
    console.warn('[uphold] asset list unavailable:', (error as Error).message);
    // Nothing is cached on failure, so the next sync retries. A stale
    // catalogue, if we have one, still beats an empty one.
    return assetCache ?? { types, names };
  }

  assetCache = { types, names, at: Date.now() };
  return assetCache;
}

/* ---------------------------------------------------------------- http --- */

function mockMode(): boolean {
  return Boolean(getConfig('portfolio.exchangeMockMode'));
}

function clientId(): string {
  return String(getConfig('portfolio.upholdClientId') ?? '').trim();
}

function clientSecret(): string {
  return String(getConfig('portfolio.upholdClientSecret') ?? '').trim();
}

/** True when the app is registered with Uphold and the flow can start at all. */
export function isUpholdConfigured(): boolean {
  return Boolean(clientId() && clientSecret());
}

/**
 * The redirect URL that has to be typed into the Uphold application form.
 *
 * Derived from the site URL rather than hardcoded, because the sandbox and the
 * production domain differ and an Uphold application accepts only URLs it was
 * registered with. Shown in the UI so the value being registered is the value
 * the server will actually be reached at, character for character.
 */
export function upholdRedirectUri(): string {
  const base = String(getConfig('_system.site.url') ?? '').replace(/\/+$/, '');
  return `${base}${UPHOLD_REDIRECT_PATH}`;
}

/**
 * Where to send the browser.
 *
 * No `redirect_uri`: Uphold binds it to the registered application on purpose,
 * and says so — "this property cannot be dynamically reconfigured during
 * authorization requests for security reasons".
 */
export function upholdAuthorizeUrl(state: string): string {
  const id = clientId();
  if (!id) {
    throw new Error(
      'Uphold is not set up on this server yet. Add the Uphold client id and secret in the Modelence dashboard configuration.'
    );
  }
  const query = new URLSearchParams({ scope: SCOPES, state });
  return `${AUTHORIZE_BASE}/${encodeURIComponent(id)}?${query.toString()}`;
}

function authError(): ExchangeAuthError {
  return new ExchangeAuthError(
    'Uphold rejected this connection. That normally means the authorization was revoked in Uphold, or the account password changed — both expire the token. Remove the connection and connect again.'
  );
}

/**
 * One request against Uphold, with backoff on 429 and 5xx.
 *
 * `token` may be null for the unauthenticated asset list. Auth failures are
 * never retried: a revoked token stays revoked, and retrying looks like an
 * attack from Uphold's side.
 */
async function upholdFetch(
  path: string,
  token: string | null,
  headers: Record<string, string> = {}
): Promise<Response> {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, Math.min(1000 * 2 ** (attempt - 1), 8000)));

    let response: Response;
    try {
      response = await fetch(`${API}${path}`, {
        headers: {
          ...headers,
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      lastError = new ExchangeUnavailableError(`Could not reach Uphold: ${(error as Error).message}`);
      continue;
    }

    if (response.status === 401 || response.status === 403) throw authError();

    if (response.status === 429) {
      const retryAfter = Number(response.headers.get('retry-after'));
      lastError = new ExchangeRateLimitError(
        'Uphold is rate limiting this connection.',
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null
      );
      if (Number.isFinite(retryAfter) && retryAfter > 0) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(retryAfter * 1000, 10_000)));
      }
      continue;
    }

    if (response.status >= 500) {
      lastError = new ExchangeUnavailableError(`Uphold returned ${response.status}.`);
      continue;
    }

    if (!response.ok) throw new ExchangeUnavailableError(`Uphold returned ${response.status}.`);

    return response;
  }

  throw lastError ?? new ExchangeUnavailableError('Uphold did not respond.');
}

/**
 * Walk a paginated collection using Uphold's `Range`/`Content-Range` headers.
 *
 * The loop stops on the header rather than on a short page: Uphold reports
 * `items 0-49/137`, and trusting the total is the only way to know a full page
 * was the last one.
 */
async function fetchPaged<T>(path: string, token: string | null): Promise<T[]> {
  const items: T[] = [];

  for (let page = 0; page < MAX_PAGES; page++) {
    const start = page * PAGE_SIZE;
    const response = await upholdFetch(path, token, { Range: `items=${start}-${start + PAGE_SIZE - 1}` });

    let batch: T[];
    try {
      batch = (await response.json()) as T[];
    } catch {
      throw new ExchangeUnavailableError('Uphold returned a response that could not be read.');
    }
    if (!Array.isArray(batch)) throw new ExchangeUnavailableError('Uphold returned an unexpected response.');

    items.push(...batch);

    // `items 0-49/137` — anything else (including a missing header, which is
    // what an unpaginated endpoint sends) means this was the whole collection.
    const total = Number(response.headers.get('content-range')?.split('/')[1]);
    if (!Number.isFinite(total) || items.length >= total || batch.length === 0) break;
  }

  return items;
}

/* ------------------------------------------------------ the credential --- */

function requireToken(credentials: ExchangeCredentials): string {
  const token = String(credentials.accessToken ?? '').trim();
  if (!token) throw new ExchangeAuthError('This Uphold connection has no access token. Connect it again.');
  return token;
}

/**
 * Redeem an authorization code, then find out whose account it is.
 *
 * The client secret goes in an HTTP Basic header rather than the body, which is
 * what Uphold asks for and keeps it out of any middlebox that logs form data.
 */
async function exchangeCodeForToken(code: string): Promise<string> {
  const id = clientId();
  const secret = clientSecret();
  if (!id || !secret) {
    throw new Error(
      'Uphold is not set up on this server yet. Add the Uphold client id and secret in the Modelence dashboard configuration.'
    );
  }

  let response: Response;
  try {
    response = await fetch(`${API}/oauth2/token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ code, grant_type: 'authorization_code' }).toString(),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new ExchangeUnavailableError(`Could not reach Uphold: ${(error as Error).message}`);
  }

  if (response.status === 401 || response.status === 400) {
    /*
     * Both statuses land here because the two causes are indistinguishable from
     * the response and the user can act on neither: either the code was already
     * used or older than five minutes (their problem, and retrying fixes it),
     * or the client credentials are wrong (our problem). Say both.
     */
    throw new ExchangeAuthError(
      'Uphold would not complete the connection. The authorization link is single-use and expires after five minutes, so try connecting again — if it keeps failing, the Uphold client id or secret configured on this server is wrong.'
    );
  }
  if (!response.ok) throw new ExchangeUnavailableError(`Uphold returned ${response.status} exchanging the code.`);

  let body: { access_token?: string };
  try {
    body = (await response.json()) as { access_token?: string };
  } catch {
    throw new ExchangeUnavailableError('Uphold returned a token response that could not be read.');
  }

  const token = String(body?.access_token ?? '').trim();
  if (!token) throw new ExchangeUnavailableError('Uphold returned no access token.');
  return token;
}

/**
 * The one identifier we keep from `/v0/me`.
 *
 * Preference order is deliberate: an opaque id is stable and reveals nothing, a
 * username is stable and reveals little, and an email address is the last
 * resort because it is the most personal of the three. Whichever is found, it
 * is the *only* field taken from a response that also carries a home address
 * and a date of birth.
 */
function accountIdFrom(me: Record<string, unknown>): { id: string; display: string } {
  const pick = (key: string): string => String(me?.[key] ?? '').trim();
  const id = pick('id') || pick('username') || pick('email');
  const display = pick('username') || pick('email') || id;
  return { id, display };
}

/* ------------------------------------------------------------- adapter --- */

export const upholdAdapter: ExchangeAdapter = {
  id: 'uphold',

  /**
   * Exchange the code for a token and stamp the account id onto the credential.
   *
   * The account id is resolved *here*, at connect time, rather than during
   * validation, because the connection layer fingerprints the credential before
   * it validates it — and the fingerprint is what stops the same Uphold account
   * being connected twice and counted twice.
   */
  async connect(params) {
    const code = String(params.code ?? '').trim();
    if (!code) throw new ExchangeAuthError('Uphold did not return an authorization code.');

    if (mockMode()) {
      return { accessToken: `mock-${code.slice(0, 8)}`, accountId: 'mock-uphold-account', accountName: 'mock user' };
    }

    const accessToken = await exchangeCodeForToken(code);

    const response = await upholdFetch('/v0/me', accessToken);
    let me: Record<string, unknown>;
    try {
      me = (await response.json()) as Record<string, unknown>;
    } catch {
      throw new ExchangeUnavailableError('Uphold returned an account response that could not be read.');
    }

    const { id, display } = accountIdFrom(me);
    if (!id) {
      throw new ExchangeUnavailableError(
        'Uphold did not identify the account this authorization belongs to, so Hawkfolio cannot tell it apart from another Uphold connection.'
      );
    }

    return { accessToken, accountId: id, accountName: display };
  },

  async validateCredentials(credentials) {
    const token = requireToken(credentials);
    const accountName = String(credentials.accountName ?? credentials.accountId ?? '').trim() || null;

    if (mockMode()) return { accountHint: accountName };

    // One card is the cheapest request that proves the token is live *and*
    // carries `cards:read` — `/v0/me` would prove neither, since `user:read`
    // could have been granted without it.
    await upholdFetch('/v0/me/cards', token, { Range: 'items=0-0' });
    return { accountHint: accountName };
  },

  async getBalances(credentials) {
    const token = requireToken(credentials);

    const cards = mockMode()
      ? (UPHOLD_CARDS_FIXTURE as UpholdCard[])
      : await fetchPaged<UpholdCard>('/v0/me/cards', token);

    const { types, names } = await loadAssetCatalogue();
    return normalizeUpholdCards(cards, types, names);
  },

  /**
   * Best-effort revocation.
   *
   * Uphold documents `DELETE /v0/me/tokens/:token` for personal access tokens
   * and says nothing about OAuth grants, so this may well 404 — which is why
   * the caller treats a failure as a warning and deletes our copy regardless.
   * The user-facing copy tells people to revoke in Uphold's own settings too,
   * rather than promising something only Uphold can guarantee.
   */
  async disconnect(credentials) {
    const token = String(credentials.accessToken ?? '').trim();
    if (!token || mockMode()) return;

    await fetch(`${API}/v0/me/tokens/${encodeURIComponent(token)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  },
};
