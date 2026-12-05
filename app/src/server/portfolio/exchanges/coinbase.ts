/**
 * Coinbase adapter — reads account balances from the Coinbase App API.
 *
 * ## This file is the legacy half
 *
 * Coinbase is connected with OAuth now (`coinbaseOAuth.ts`), and the API-key
 * form is gone from the UI. Everything below stays because connections made
 * with a pasted CDP key are still stored, still sealed, and still syncing —
 * deleting this code would break them silently on the next read, which is a
 * worse outcome than carrying two credential shapes for a while.
 *
 * The exported `coinbaseAdapter` at the bottom dispatches on the credential:
 * OAuth tokens go to the new module, a private key comes here. Everything in
 * between is untouched, and the notes below still describe why it is the way it
 * is — including the Ed25519 trap, which is the reason a pasted key was such a
 * poor first-run experience and, indirectly, why OAuth won.
 *
 * ## Auth: the trap
 *
 * Coinbase's docs describe two different key systems under the same "CDP"
 * brand, and picking the wrong one produces a key that authenticates fine
 * against the wrong API and 401s against this one:
 *
 * - **CDP platform APIs** (`api.cdp.coinbase.com`, onchain wallets) recommend
 *   **Ed25519 / EdDSA** keys.
 * - **Coinbase App API** (`api.coinbase.com`, a person's own accounts — what
 *   this adapter needs) does **not accept Ed25519 at all**. It requires
 *   **ES256**, i.e. an ECDSA P-256 key, and the signature algorithm is chosen
 *   at key-creation time in the CDP portal and cannot be changed afterwards.
 *
 * So the UI copy in `src/shared/exchanges.ts` tells people to pick ECDSA, and
 * this adapter rejects a non-EC key up front with a message that says which
 * kind to make instead of letting Coinbase answer "unauthorized".
 *
 * ## Auth: the mechanics
 *
 * A bearer JWT, signed ES256, valid 120 seconds, and **bound to one request**:
 * the `uri` claim contains the method and path, so a token minted for
 * `GET /api/v3/brokerage/accounts` cannot be replayed against anything else.
 * That also means a fresh token per request — including per page of a
 * paginated read — which is why `signedFetch` mints inside the loop rather
 * than hoisting it out. Reusing one token across pages is the obvious
 * optimisation and it does not work.
 *
 * No JWT library is used. Node's `crypto.sign` with
 * `dsaEncoding: 'ieee-p1363'` emits the raw r‖s form JOSE requires; the DER
 * form Node produces by default is what a hand-rolled ES256 signer usually
 * gets wrong, and it fails with a signature error that looks like a bad key.
 */

import { createPrivateKey, createSign, randomBytes, type KeyObject } from 'node:crypto';
import { getConfig } from 'modelence/server';

import { coinbaseCredentialsFromPaste } from '../../../shared/exchanges';

import type {
  ExchangeAdapter,
  ExchangeCredentials,
  NormalizedBalances,
  ExchangeBalance,
  SkippedBalance,
} from './types';
import { ExchangeAuthError, ExchangeRateLimitError, ExchangeUnavailableError } from './types';
import { COINBASE_ACCOUNTS_FIXTURE } from './fixtures';
import {
  coinbaseCredentialsFromTokens,
  coinbaseOAuthBalances,
  coinbaseTokenNeedsRefresh,
  connectCoinbaseOAuth,
  isCoinbaseOAuthCredentials,
  refreshTokens,
  revokeCoinbaseToken,
} from './coinbaseOAuth';

const HOST = 'api.coinbase.com';
const ACCOUNTS_PATH = '/api/v3/brokerage/accounts';
const JWT_LIFETIME_SECONDS = 120;
const PAGE_LIMIT = 250;
/** A profile with more accounts than this is not a profile, it's a bug. */
const MAX_PAGES = 20;
const REQUEST_TIMEOUT_MS = 15_000;

/* --------------------------------------------------------------- types --- */

/** The subset of `GET /api/v3/brokerage/accounts` this adapter reads. */
export interface CoinbaseAccount {
  uuid?: string;
  name?: string;
  currency?: string;
  available_balance?: { value?: string; currency?: string } | null;
  hold?: { value?: string; currency?: string } | null;
  type?: string;
  active?: boolean;
  deleted_at?: string | null;
}

export interface CoinbaseAccountsResponse {
  accounts?: CoinbaseAccount[];
  has_next?: boolean;
  cursor?: string;
}

/* --------------------------------------------------------- normalizing --- */

/**
 * Fiat we can price without a feed. Everything else fiat gets reported as
 * skipped rather than imported: a EUR balance is real money, but pricing it at
 * 1.00 USD would be a lie, and this app has no FX feed yet.
 */
const PRICEABLE_FIAT = new Set(['USD', 'USDC', 'USDT']);

function parseAmount(raw: unknown): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  if (typeof raw !== 'string') return 0;
  const parsed = Number(raw.trim());
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Coinbase accounts → unified balances.
 *
 * Exported and pure so it can be unit-tested against the fixture without a
 * network, a key, or a database. Every judgement call this adapter makes lives
 * in here rather than in the fetch path, for exactly that reason.
 *
 * Rules, each of which is a decision and not an accident:
 *
 * - **Balance = available + hold.** Coins locked in an open limit order are
 *   still yours. Reporting only `available_balance` makes a portfolio drop by
 *   the size of a pending sell, which looks like a bug and is worse than one.
 * - **Zero balances are dropped, not skipped.** Coinbase auto-creates a wallet
 *   for every listed asset; importing them would bury six real positions under
 *   two hundred empty ones. Nothing is lost, so nothing needs reporting.
 * - **USD becomes an `other`-class row priced at exactly 1.00.** Cash sitting
 *   on an exchange is part of net worth, and silently dropping it understates
 *   the total. It is not `crypto`, so it does not distort the crypto/stock
 *   allocation split.
 * - **Non-USD fiat is skipped and reported.** See `PRICEABLE_FIAT`.
 * - **`assetKey` is the currency code, not the account uuid.** Two accounts in
 *   the same currency (Coinbase does this across retail portfolios) must
 *   collapse into one row, or the same coins appear twice.
 */
export function normalizeCoinbaseAccounts(accounts: CoinbaseAccount[]): NormalizedBalances {
  const byAsset = new Map<string, ExchangeBalance>();
  const skipped = new Map<string, SkippedBalance>();

  for (const account of accounts) {
    const currency = String(account?.currency ?? '').trim().toUpperCase();
    if (!currency) continue;
    if (account?.deleted_at) continue;

    const quantity = parseAmount(account?.available_balance?.value) + parseAmount(account?.hold?.value);
    if (quantity <= 0) continue;

    const isFiat = account?.type === 'ACCOUNT_TYPE_FIAT';

    if (isFiat && !PRICEABLE_FIAT.has(currency)) {
      skipped.set(currency, {
        assetKey: currency,
        reason: `${currency} balance not imported — Hawkfolio has no foreign exchange feed, so it can't be valued in USD.`,
      });
      continue;
    }

    const existing = byAsset.get(currency);
    if (existing) {
      existing.quantity += quantity;
      continue;
    }

    const isCash = isFiat && currency === 'USD';
    byAsset.set(currency, {
      assetKey: currency,
      symbol: currency,
      name: isCash ? 'US dollars' : currency,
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

/* ---------------------------------------------------------------- auth --- */

function mockMode(): boolean {
  return Boolean(getConfig('portfolio.exchangeMockMode'));
}

function requireCredentials(credentials: ExchangeCredentials): { keyName: string; privateKey: string } {
  const rawKey = String(credentials.privateKey ?? '').trim();

  // If the whole key file landed in the key box, unpack it here too — the form
  // does this on paste, but a value that was typed, autofilled, or submitted by
  // something other than the form never went through that path.
  const unpacked = coinbaseCredentialsFromPaste(rawKey);

  // `||` and not `??`: a blank form field arrives as `''`, not as undefined, and
  // `''` is exactly the case where the name has to come out of the pasted file.
  const keyName = (String(credentials.keyName ?? '').trim() || unpacked?.keyName || '').trim();
  const privateKey = (unpacked?.privateKey ?? rawKey).trim();

  if (!keyName) throw new ExchangeAuthError('Missing the Coinbase API key name.');
  if (!privateKey) throw new ExchangeAuthError('Missing the Coinbase private key.');
  return { keyName, privateKey };
}

/** Wrap raw base64 back into PEM armor, 64 characters to a line. */
function armor(label: string, base64: string): string {
  const body = base64.match(/.{1,64}/g)?.join('\n') ?? base64;
  return `-----BEGIN ${label}-----\n${body}\n-----END ${label}-----\n`;
}

/**
 * The Ed25519 message. Written once, used from both places that can detect it,
 * because it is the single most likely reason a connection attempt fails.
 *
 * Coinbase's portal defaults to Ed25519 and its *own* account API rejects
 * Ed25519 — that contradiction is theirs, not ours, and the only fix is a new
 * key, so say exactly that rather than "invalid key".
 */
const ED25519_MESSAGE =
  'This is an Ed25519 key, and Coinbase does not accept those for account access — despite its portal offering them by default. Create a new API key at portal.cdp.coinbase.com, expand Advanced Settings, and set the signature algorithm to ECDSA. The algorithm cannot be changed on an existing key.';

/**
 * Turn whatever the user pasted into PEM text.
 *
 * Coinbase hands the key out in at least four shapes, and only one of them is
 * the tidy PEM block the docs show:
 *
 * 1. A PEM block with real newlines.
 * 2. The same PEM as one line with literal `\n`, because it came out of a JSON
 *    file or an env var.
 * 3. The base64 body with no `-----BEGIN-----` armor at all.
 * 4. A base64 Ed25519 secret, which is also unarmored and looks identical to
 *    (3) at a glance — but can never work.
 *
 * Accepting 1–3 is a papercut fix. Distinguishing 4 is the point: it is the
 * common case, it is Coinbase's own default, and left undiagnosed it surfaces
 * as an unexplained 401 much later.
 *
 * Exported and pure so the shape-detection is unit-tested without a network.
 */
export function normalizeCoinbasePrivateKey(raw: string): string {
  let text = raw.trim();

  // Strip a wrapping quote pair — a copied JSON *value* keeps its quotes.
  if (text.length > 1 && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))) {
    text = text.slice(1, -1).trim();
  }

  // Trim again afterwards: the escaped form Coinbase prints ends in a literal
  // `\n` that the first trim can't see, and a trailing newline that survives
  // here would make the same key fingerprint differently depending on which
  // format it was pasted in.
  if (text.includes('\\n')) text = text.replace(/\\n/g, '\n').trim();
  if (text.includes('-----BEGIN')) return text;

  const compact = text.replace(/\s+/g, '');
  if (!compact) throw new ExchangeAuthError('Missing the Coinbase private key.');

  // `Buffer.from(x, 'base64')` silently discards anything it doesn't like, so
  // an explicit character check is the only way to tell "base64" from "prose".
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(compact)) {
    throw new ExchangeAuthError(
      'That does not look like a private key. Paste the PEM block Coinbase gave you, or the whole JSON key file.'
    );
  }

  const bytes = Buffer.from(compact, 'base64');

  // An Ed25519 CDP secret is the 32-byte seed plus the 32-byte public key. A
  // DER-encoded EC key is ~120 bytes and never lands on either number.
  if (bytes.length === 64 || bytes.length === 32) {
    throw new ExchangeAuthError(ED25519_MESSAGE);
  }

  // Unarmored DER: SEC1 ("EC PRIVATE KEY") and PKCS#8 ("PRIVATE KEY") are
  // distinguishable only by trying, and Coinbase has emitted both.
  for (const label of ['EC PRIVATE KEY', 'PRIVATE KEY']) {
    const candidate = armor(label, compact);
    try {
      createPrivateKey(candidate);
      return candidate;
    } catch {
      // Try the next encoding.
    }
  }

  throw new ExchangeAuthError(
    'That private key could not be read. Copy it again from Coinbase — or paste the whole JSON key file and Hawkfolio will pull the key out of it.'
  );
}

/** Parse the key and prove it is an EC key before signing anything. */
function loadSigningKey(privateKeyInput: string): KeyObject {
  const pem = normalizeCoinbasePrivateKey(privateKeyInput);

  let key: KeyObject;
  try {
    key = createPrivateKey(pem);
  } catch {
    throw new ExchangeAuthError(
      'That private key could not be read. Copy it again from Coinbase — the line breaks in the PEM block matter, or paste the whole JSON key file instead.'
    );
  }

  // An armored Ed25519 key parses fine and fails only at the API, hours later.
  if (key.asymmetricKeyType === 'ed25519' || key.asymmetricKeyType === 'ed448') {
    throw new ExchangeAuthError(ED25519_MESSAGE);
  }

  if (key.asymmetricKeyType !== 'ec') {
    throw new ExchangeAuthError(
      `Coinbase account access needs an ECDSA key, and this is ${key.asymmetricKeyType ?? 'a different kind of key'}. Create a new API key in the CDP portal and choose ECDSA as the signature algorithm.`
    );
  }
  return key;
}

function b64u(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

/**
 * Mint a Coinbase App bearer token for exactly one request.
 *
 * Exported for tests: a JWT is three base64url segments, so the header and
 * claims can be asserted without a network call, and the `uri` binding is the
 * part most worth pinning down.
 */
export function buildCoinbaseJwt(keyName: string, key: KeyObject, method: string, path: string): string {
  const now = Math.floor(Date.now() / 1000);
  const header = {
    alg: 'ES256',
    typ: 'JWT',
    kid: keyName,
    // Coinbase requires a per-token nonce; it's what stops a captured token
    // being replayed inside its 120-second window.
    nonce: randomBytes(16).toString('hex'),
  };
  const payload = {
    iss: 'cdp',
    nbf: now,
    exp: now + JWT_LIFETIME_SECONDS,
    sub: keyName,
    // Method + host + path, no query string. Coinbase compares this against
    // the request it actually received.
    uri: `${method.toUpperCase()} ${HOST}${path}`,
  };

  const signingInput = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(payload))}`;
  const signature = createSign('SHA256')
    .update(signingInput)
    .sign({ key, dsaEncoding: 'ieee-p1363' });

  return `${signingInput}.${b64u(signature)}`;
}

/* --------------------------------------------------------------- fetch --- */

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * One authenticated GET, with backoff.
 *
 * Retries 429 and 5xx up to three times, honouring `Retry-After` when Coinbase
 * sends one and falling back to 1s/2s/4s. Auth failures are never retried —
 * hammering a revoked key is how an account gets flagged.
 *
 * Note the fresh JWT per attempt: a retry after a 4-second wait can outlive the
 * token that failed.
 */
async function signedFetch(
  keyName: string,
  key: KeyObject,
  path: string,
  query: Record<string, string>
): Promise<any> {
  const search = new URLSearchParams(query).toString();
  const url = `https://${HOST}${path}${search ? `?${search}` : ''}`;

  let lastError: Error | null = null;

  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) await sleep(Math.min(1000 * 2 ** (attempt - 1), 8000));

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: {
          // The signed path excludes the query string, matching Coinbase's spec.
          Authorization: `Bearer ${buildCoinbaseJwt(keyName, key, 'GET', path)}`,
          'Content-Type': 'application/json',
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      lastError = new ExchangeUnavailableError(`Could not reach Coinbase: ${(error as Error).message}`);
      continue;
    }

    if (response.status === 401 || response.status === 403) {
      throw new ExchangeAuthError(
        'Coinbase rejected these API keys. Check the key still exists, that its permissions include View, and that any IP allowlist on it permits this server.'
      );
    }

    if (response.status === 429) {
      const retryAfter = Number(response.headers.get('retry-after'));
      lastError = new ExchangeRateLimitError(
        'Coinbase is rate limiting this connection.',
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null
      );
      if (Number.isFinite(retryAfter) && retryAfter > 0) await sleep(Math.min(retryAfter * 1000, 10_000));
      continue;
    }

    if (response.status >= 500) {
      lastError = new ExchangeUnavailableError(`Coinbase returned ${response.status}.`);
      continue;
    }

    if (!response.ok) {
      // 4xx that isn't auth or rate limiting: a malformed request on our side.
      // Retrying an identical request cannot fix it, so stop.
      throw new ExchangeUnavailableError(`Coinbase returned ${response.status}.`);
    }

    try {
      return await response.json();
    } catch {
      throw new ExchangeUnavailableError('Coinbase returned a response that could not be read.');
    }
  }

  throw lastError ?? new ExchangeUnavailableError('Coinbase did not respond.');
}

/** Walk the cursor until Coinbase says there is no next page. */
async function fetchAllAccounts(keyName: string, key: KeyObject): Promise<CoinbaseAccount[]> {
  const accounts: CoinbaseAccount[] = [];
  let cursor = '';

  for (let page = 0; page < MAX_PAGES; page++) {
    const query: Record<string, string> = { limit: String(PAGE_LIMIT) };
    if (cursor) query.cursor = cursor;

    const body = (await signedFetch(keyName, key, ACCOUNTS_PATH, query)) as CoinbaseAccountsResponse;
    if (Array.isArray(body?.accounts)) accounts.push(...body.accounts);

    // `has_next` with an empty cursor would loop forever on the same page, so
    // both have to hold.
    if (!body?.has_next || !body?.cursor) break;
    cursor = body.cursor;
  }

  return accounts;
}

/* ------------------------------------------------------------- adapter --- */

/**
 * The API-key path. No longer reachable from the connect form — see the header
 * note — but still the implementation behind every connection made before OAuth
 * existed, which keeps syncing until its owner reconnects.
 */
const keyAdapter = {
  /**
   * Store the key as PEM and the name as a bare string, whatever arrived.
   *
   * Doing this once at connect time — rather than repairing on every read —
   * means the fingerprint is computed over the canonical name, so the same key
   * pasted as a PEM and as a JSON file collides with itself the way it should.
   */
  normalizeCredentials(credentials: ExchangeCredentials): ExchangeCredentials {
    const { keyName, privateKey } = requireCredentials(credentials);
    return { keyName, privateKey: normalizeCoinbasePrivateKey(privateKey) };
  },

  async validateCredentials(credentials: ExchangeCredentials) {
    const { keyName, privateKey } = requireCredentials(credentials);
    // Key parsing runs even in mock mode: a paste that isn't a key should fail
    // the same way with the mock on, or mock mode stops testing the flow.
    const key = loadSigningKey(privateKey);

    if (mockMode()) return { accountHint: keyName.split('/').pop() ?? null };

    // One page of one account is the cheapest call that proves both that the
    // signature verifies and that the key carries read permission.
    await signedFetch(keyName, key, ACCOUNTS_PATH, { limit: '1' });
    return { accountHint: keyName.split('/').pop() ?? null };
  },

  async getBalances(credentials: ExchangeCredentials): Promise<NormalizedBalances> {
    const { keyName, privateKey } = requireCredentials(credentials);
    const key = loadSigningKey(privateKey);

    const accounts = mockMode()
      ? (COINBASE_ACCOUNTS_FIXTURE.accounts as CoinbaseAccount[])
      : await fetchAllAccounts(keyName, key);

    return normalizeCoinbaseAccounts(accounts);
  },
};

/**
 * The registered Coinbase adapter: one exchange, two credential shapes.
 *
 * The dispatch is on the credential itself rather than on a stored flag,
 * because the credential is the thing that determines which API can be called
 * with it — a flag could disagree with reality, this cannot. An OAuth set has
 * an `accessToken`; a key set has a `privateKey`.
 *
 * This is a transition state, not an architecture. When the last key-based
 * connection is gone, `keyAdapter` and everything above it goes with it.
 */
export const coinbaseAdapter: ExchangeAdapter = {
  id: 'coinbase',

  normalizeCredentials(credentials) {
    // OAuth credentials are minted by us, not typed by anyone, so there is no
    // shape to canonicalize and nothing to reject.
    if (isCoinbaseOAuthCredentials(credentials)) return credentials;
    return keyAdapter.normalizeCredentials(credentials);
  },

  async validateCredentials(credentials) {
    if (!isCoinbaseOAuthCredentials(credentials)) {
      return keyAdapter.validateCredentials(credentials);
    }
    /*
     * `connect` already called `/v2/user` to resolve the account id, so the
     * grant is proven to work by the time this runs. Re-reading it would spend a
     * request to learn something we know, and `accountId` is the same hint.
     */
    return { accountHint: String(credentials.accountId ?? '') || null };
  },

  getBalances(credentials) {
    return isCoinbaseOAuthCredentials(credentials)
      ? coinbaseOAuthBalances(credentials)
      : keyAdapter.getBalances(credentials);
  },

  connect(params) {
    return connectCoinbaseOAuth(params);
  },

  /**
   * Renew the hour-long access token.
   *
   * Silent on a key-based connection: a CDP key does not expire, so there is
   * nothing to renew and `null` is the honest answer rather than an error.
   */
  async refreshCredentials(credentials, { force }) {
    if (!isCoinbaseOAuthCredentials(credentials)) return null;
    if (!force && !coinbaseTokenNeedsRefresh(credentials)) return null;

    const refreshToken = String(credentials.refreshToken ?? '').trim();
    if (!refreshToken) return null;

    const tokens = await refreshTokens(refreshToken);
    return coinbaseCredentialsFromTokens(tokens, String(credentials.accountId ?? ''));
  },

  /**
   * Ask Coinbase to revoke the grant.
   *
   * Only meaningful for OAuth. Coinbase publishes no revocation endpoint for CDP
   * API keys, so a key-based disconnect deletes our copy and the UI tells the
   * user to delete the key in the portal as well.
   */
  async disconnect(credentials) {
    if (!isCoinbaseOAuthCredentials(credentials)) return;
    await revokeCoinbaseToken(String(credentials.accessToken));
  },
};
