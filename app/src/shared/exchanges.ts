/**
 * Shared vocabulary for connected centralized exchange (CEX) accounts.
 *
 * An exchange connection is the same *idea* as a watch-only wallet — a source
 * of truth we read balances from on a schedule — but it differs in one way that
 * shapes everything here: a wallet is a public address, and an exchange
 * connection is a **secret**. So this file also carries the vocabulary the UI
 * needs to tell the user, per exchange, exactly what is being granted and what
 * is being withheld. See `src/server/portfolio/secrets.ts` for how the secret
 * itself is stored, and `src/server/portfolio/exchanges/` for the adapters.
 *
 * ## Both live exchanges are OAuth now
 *
 * Coinbase and Uphold are both connected by redirecting the user to the
 * exchange's own consent screen. Neither collects a key. That matters for a
 * multi-user app in a way it did not for one: a pasted key asks every customer
 * to visit a developer portal, pick a signature algorithm, and hand over a
 * secret whose permissions we cannot verify — a key minted with Trade enabled
 * is indistinguishable from a read-only one once it reaches us. With OAuth the
 * exchange enforces the scope list, shows the user exactly what it covers, and
 * lets them revoke it from their own account page.
 *
 * The `fields` array on a live exchange is therefore empty, and the key-shaped
 * halves of the two adapters exist only to keep connections made before this
 * change syncing.
 *
 * Nothing in this file is secret: it is imported by the client.
 */

export const EXCHANGES = ['coinbase', 'binance', 'kraken', 'uphold'] as const;
export type ExchangeId = (typeof EXCHANGES)[number];

/**
 * How an exchange proves who you are. Recorded per exchange because it changes
 * what the connect form collects and what the adapter has to do per request.
 *
 * - `oauth2` — Coinbase and Uphold. No key to paste: the user is redirected to
 *   the exchange, approves a scope list, and comes back with a code we redeem
 *   for a token. The *connect form* is a button rather than a set of inputs, so
 *   the UI branches on it.
 * - `jwt-es256` — Coinbase's retired key path. No longer offered; the scheme
 *   stays named because connections made before OAuth still hold such a
 *   credential and still sync.
 * - `hmac-sha256` — Binance. Query string signed with a shared secret.
 * - `hmac-sha512` — Kraken. Path + nonce + payload signed with a base64 key.
 */
export type ExchangeAuthScheme = 'jwt-es256' | 'hmac-sha256' | 'hmac-sha512' | 'oauth2';

/** One field the connect form must collect for an exchange. */
export interface ExchangeCredentialField {
  /** Key in the submitted credential object. Never logged, never returned. */
  name: string;
  label: string;
  /**
   * `textarea` for PEM blocks and other multi-line secrets — a single-line
   * input mangles newlines on paste, and a mangled PEM fails with a key-parse
   * error that looks nothing like "your paste lost its line breaks".
   */
  kind: 'text' | 'password' | 'textarea';
  placeholder: string;
  help: string;
  /**
   * True when this field is safe to show back to the user after saving (a key
   * *id*, not a key). Anything false is write-only: it goes in and never comes
   * back out, not to the client, not to the export, not to a log line.
   */
  displayable: boolean;
}

/**
 * One scope the consent screen will ask for, and what it means in a sentence a
 * non-developer can check against what they are about to approve.
 *
 * The pairing is the point. `wallet:accounts:read` on Coinbase's own screen
 * reads as a permission name; next to "see the balance of each of your wallets"
 * it reads as a claim the user can hold us to. Every entry here must be a scope
 * the code actually requests — a list that overstates *or* understates the
 * grant is worse than no list, because it teaches the user not to read it.
 */
export interface ExchangeOAuthScope {
  scope: string;
  means: string;
}

/** Everything the UI needs to explain, set up, and justify an OAuth connection. */
export interface ExchangeOAuthMeta {
  /** Requested scopes, in the order the consent screen shows them. */
  scopes: ExchangeOAuthScope[];
  /**
   * Config keys an operator must fill in before the connect button can work.
   * Named here so the setup panel can print them instead of the page guessing.
   */
  configKeys: string[];
  /** Where the operator registers the app and finds those two values. */
  consoleUrl: string;
  consoleLabel: string;
  /** Where the *user* can revoke the grant at the exchange, after removing it here. */
  revokeUrl: string;
  /**
   * Why this connection cannot move funds, in the user's terms. Shown next to
   * the connect button — the moment trust is either earned or not.
   */
  assurance: string;
}

export interface ExchangeMeta {
  label: string;
  authScheme: ExchangeAuthScheme;
  /** False until an adapter exists. The picker shows these, disabled. */
  live: boolean;
  /**
   * Optional: turn one pasted blob into several credential fields.
   *
   * Exchanges hand out a downloadable key *file*, and the natural thing to do
   * with a file is paste the whole thing. Rejecting that as "not a private key"
   * is a papercut with an obvious fix, so the form offers each exchange a
   * chance to unpack its own file format. Pure, so both the client form and the
   * server's parser can use the same implementation.
   */
  credentialsFromPaste?: (text: string) => Record<string, string> | null;
  /** What a sync of this exchange does and does not import. Shown verbatim. */
  coverage: string;
  /**
   * The exact permission set to grant, in the exchange's own words. This is the
   * single most important string in the file: the difference between a
   * read-only key and a key with `transfer` is the difference between a
   * portfolio tracker and a way to lose everything.
   */
  readOnlyGuidance: string;
  /**
   * A setting that must be chosen *while creating the key* and cannot be
   * changed afterwards. Separate from `readOnlyGuidance` because it's a
   * different kind of warning — that one is about safety, this one is about the
   * key working at all — and because getting it wrong means going back and
   * making a second key.
   */
  setupNote?: string;
  /** Where to create the key. Shown as a link next to the form. */
  keyUrl: string;
  fields: ExchangeCredentialField[];
  /** Present exactly when `authScheme === 'oauth2'`. */
  oauth?: ExchangeOAuthMeta;
}

/**
 * Unpack the JSON key file Coinbase's portal downloads.
 *
 * **Legacy.** No form collects a Coinbase key any more, so this is no longer
 * reachable from `EXCHANGE_META`. It stays exported because the server's
 * credential parser still accepts a pasted key for connections made before
 * OAuth, and because deleting it would make repairing one of those connections
 * impossible.
 *
 * The file looks like `{ "name": "organizations/…/apiKeys/…", "privateKey":
 * "-----BEGIN EC PRIVATE KEY-----\n…" }` — note that the PEM inside it is a
 * single line with literal backslash-n, because it's a JSON string. Pasting
 * that whole file into the key box is the obvious thing to do, and it carries
 * *both* fields, so it can fill the form rather than fail it.
 *
 * Returns null for anything that isn't such a file, including a bare PEM —
 * callers fall through to treating the paste as a plain key.
 */
export function coinbaseCredentialsFromPaste(text: string): Record<string, string> | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{')) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;

  const record = parsed as Record<string, unknown>;
  const pick = (...keys: string[]): string | null => {
    for (const key of keys) {
      const value = record[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return null;
  };

  // Coinbase has shipped this file under several key spellings over the years,
  // and the CDP and Coinbase App downloads don't agree with each other.
  const privateKey = pick('privateKey', 'private_key', 'apiSecret', 'api_secret', 'secret');
  const keyName = pick('name', 'id', 'keyName', 'apiKeyName', 'apiKey', 'api_key');
  if (!privateKey) return null;

  return keyName ? { keyName, privateKey } : { privateKey };
}

export const EXCHANGE_META: Record<ExchangeId, ExchangeMeta> = {
  coinbase: {
    label: 'Coinbase',
    authScheme: 'oauth2',
    live: true,
    coverage:
      'Reads the balance of every wallet on your Coinbase account. Balances held only in fiat other than US dollars are reported but not valued, because Hawkfolio has no exchange-rate feed. Transaction history is not imported yet.',
    readOnlyGuidance:
      'Coinbase asks you to approve a short list of read permissions, and Hawkfolio requests no others. None of them can buy, sell, send or transfer — those are separate permissions this app never asks for, so even a stolen token could not move a cent. Remove the connection here to delete and revoke the token, and check Coinbase\'s own connected-applications page if you want to confirm it is gone.',
    keyUrl: 'https://accounts.coinbase.com/profile/api',
    // Empty on purpose: OAuth collects nothing here.
    fields: [],
    oauth: {
      scopes: [
        { scope: 'wallet:accounts:read', means: 'See the balance of each of your wallets.' },
        {
          scope: 'wallet:user:read',
          means: 'See which Coinbase account this is, so the same account cannot be connected twice and counted twice.',
        },
        {
          scope: 'wallet:transactions:read',
          means: 'Read past transactions. Not used yet — requested now so importing history later will not need your approval again.',
        },
      ],
      configKeys: ['portfolio.coinbaseClientId', 'portfolio.coinbaseClientSecret'],
      consoleUrl: 'https://portal.cdp.coinbase.com/',
      consoleLabel: 'Coinbase Developer Platform',
      revokeUrl: 'https://accounts.coinbase.com/profile/api',
      assurance:
        'Read-only. Coinbase enforces the permission list on its side, so this connection cannot place a trade, make a withdrawal or move funds between accounts.',
    },
  },
  binance: {
    label: 'Binance',
    authScheme: 'hmac-sha256',
    live: false,
    coverage: 'Not connected yet.',
    readOnlyGuidance: 'Enable only "Enable Reading". Leave spot trading and withdrawals off.',
    keyUrl: 'https://www.binance.com/en/my/settings/api-management',
    fields: [],
  },
  kraken: {
    label: 'Kraken',
    authScheme: 'hmac-sha512',
    live: false,
    coverage: 'Not connected yet.',
    readOnlyGuidance: 'Grant "Query Funds" only. Leave every trade and withdraw permission off.',
    keyUrl: 'https://www.kraken.com/u/security/api',
    fields: [],
  },
  uphold: {
    label: 'Uphold',
    authScheme: 'oauth2',
    live: true,
    coverage:
      'Reads the balance of every card on your Uphold account. Cards holding fiat or precious metals are valued at Uphold\'s own rate, so those figures refresh on sync rather than continuously. Transactions and Uphold Vault are not imported.',
    readOnlyGuidance:
      'Uphold will ask you to approve a short list of read permissions, and Hawkfolio requests no others. None of them can move money — there is no way for this connection to transact. Removing the connection here deletes the token and asks Uphold to revoke it; Uphold publishes no revocation endpoint for app authorizations, so also revoke it under Settings → Security → Applications to be certain.',
    keyUrl: 'https://uphold.com/en/dashboard/settings/security/applications',
    // Empty on purpose: OAuth collects nothing here. The page renders a connect
    // button for `authScheme === 'oauth2'` instead of a credential form.
    fields: [],
    oauth: {
      scopes: [
        { scope: 'cards:read', means: 'See the balance of each of your Uphold cards.' },
        {
          scope: 'user:read',
          means: 'See which Uphold account this is, so the same account cannot be connected twice and counted twice.',
        },
        {
          scope: 'transactions:read',
          means: 'Read past transactions. Not used yet — requested now so importing history later will not need your approval again.',
        },
      ],
      configKeys: ['portfolio.upholdClientId', 'portfolio.upholdClientSecret'],
      consoleUrl: 'https://uphold.com/en/dashboard/settings/api',
      consoleLabel: 'Uphold developer settings',
      revokeUrl: 'https://uphold.com/en/dashboard/settings/security/applications',
      assurance:
        'Read-only. Uphold enforces the permission list on its side, so this connection cannot trade, withdraw, or send from any of your cards.',
    },
  },
};

/**
 * Per-exchange OAuth *setup* state — about this deployment, not about any one
 * user's data. `ready` is false when the operator has not filled in the client
 * id and secret, which is why the connect button explains itself instead of
 * sending someone to a broken authorization page. `redirectUri` is computed
 * from the site URL so the value the exchange's app registration needs is
 * correct in sandbox and production without anyone retyping it.
 */
export interface ExchangeOAuthSetup {
  ready: boolean;
  redirectUri: string;
}

/**
 * True when connecting means "send the user to the exchange", not "collect a
 * key". Read by the page to pick which control to draw, and by the server to
 * refuse a credential POST against an OAuth exchange.
 */
export function isOAuthExchange(exchange: ExchangeId): boolean {
  return EXCHANGE_META[exchange].authScheme === 'oauth2';
}

/**
 * Health of a connection, as the user needs to understand it.
 *
 * `error` and `needs_reauth` are split deliberately. An `error` is ours or the
 * exchange's — a timeout, a 500, a rate limit — and the right advice is "try
 * again". `needs_reauth` means the exchange rejected the credential, and the
 * only fix is a new key. Collapsing them into one status makes the app tell
 * people to retry something that will never work.
 */
export const EXCHANGE_STATUSES = ['connected', 'error', 'needs_reauth'] as const;
export type ExchangeConnectionStatus = (typeof EXCHANGE_STATUSES)[number];

export interface ExchangeSummary {
  id: string;
  exchange: ExchangeId;
  label: string;
  /**
   * The non-secret half of the credential (a key id), for telling two
   * connections to the same exchange apart. Truncated server-side.
   */
  keyHint: string | null;
  status: ExchangeConnectionStatus;
  /**
   * How this connection authenticates. Not load-bearing for authentication —
   * the adapter decides that by inspecting the credential itself, which cannot
   * disagree with reality the way a stored flag can. This exists only so the UI
   * can offer a key-based connection the chance to move to OAuth without
   * unsealing anything to find out.
   */
  credentialKind: 'oauth' | 'api-key';
  createdAt: string;
  lastSyncedAt: string | null;
  /** Why the last sync failed, if it did. Surfaced, never swallowed. */
  lastSyncError: string | null;
  /** Holdings this connection currently contributes. */
  positions: number;
  /** Priced value of those holdings; null when none could be priced. */
  value: number | null;
  /**
   * Balances the account holds that we deliberately did not import — non-USD
   * fiat, and assets with no price feed. Reported rather than imported, same as
   * wallets: an unpriceable row is noise, but a silent omission is a lie.
   */
  skippedAssets: number;
}

export interface ExchangeSyncResult {
  positions: number;
  skippedAssets: number;
}
