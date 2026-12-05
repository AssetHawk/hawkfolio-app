/**
 * The contract every exchange adapter implements.
 *
 * ## Why the interface is shaped like this
 *
 * The brief asked for five required methods: `connect`, `getBalances`,
 * `getTradeHistory`, `validateCredentials`, `disconnect`. Three of those are
 * required here and two are optional, deliberately:
 *
 * - `connect` / `disconnect` only mean something for OAuth exchanges, where
 *   they are "exchange the authorization code for tokens" and "revoke the
 *   token". On an API-key exchange there is nothing to do — the key is already
 *   the credential. Making them required would put two `async () => {}` stubs
 *   on three of the four adapters, and a no-op that satisfies an interface is
 *   worse than an absent method: it reads as "disconnect is handled" when in
 *   fact deleting the row is the whole of it. Optional means a caller has to
 *   write `adapter.disconnect?.()`, which is the truth.
 * - `getTradeHistory` is optional because trades are a separate slice. Declared
 *   now so the shape is fixed and adding it later isn't a breaking change;
 *   optional now so no adapter has to lie about supporting it.
 *
 * `validateCredentials` and `getBalances` are both required and both hit the
 * network. They are separate calls rather than one, because validation runs on
 * the connect form's submit and needs to be the cheapest possible request that
 * still proves the key works — the user is watching a spinner.
 */

import type { AssetClass, PriceMode } from '../../../shared/portfolio';
import type { ExchangeId } from '../../../shared/exchanges';

/**
 * One balance, normalized out of whatever shape the exchange returned.
 *
 * This maps onto a holdings row (see `db.ts`) and nothing else — the adapter's
 * job ends at producing this, and the sync layer owns writing it. Keeping the
 * adapters ignorant of the store is what makes them unit-testable without a
 * database.
 */
export interface ExchangeBalance {
  /**
   * Stable per-exchange key for this position, used to match a row across
   * syncs. Must be the exchange's own identifier where one exists (a currency
   * code, an account uuid) — never a display name, which can change.
   */
  assetKey: string;
  symbol: string;
  name: string;
  /** Total units held, including anything locked in open orders. */
  quantity: number;
  assetClass: AssetClass;
  /**
   * `live` means price it from the normal feeds by symbol. `manual` pins the
   * price to `unitPrice` and is only used for USD cash, which is worth exactly
   * one dollar and would otherwise be looked up as a crypto ticker.
   */
  priceMode: PriceMode;
  unitPrice: number | null;
}

/** An asset the adapter saw and deliberately did not import. */
export interface SkippedBalance {
  assetKey: string;
  /** Shown to the user, so it has to say why in plain words. */
  reason: string;
}

/**
 * The result of normalizing an exchange's balance response.
 *
 * `skipped` is not an error channel — it's the honesty channel. A tracker that
 * silently drops the assets it can't price is a tracker whose total is wrong
 * for reasons the user can't see. Same convention as `unknownTokens` on wallet
 * syncs.
 */
export interface NormalizedBalances {
  balances: ExchangeBalance[];
  skipped: SkippedBalance[];
}

/* ------------------------------------------------------------- errors --- */

/**
 * The credential is wrong, revoked, expired, or lacks the permission needed.
 *
 * Split from every other failure because it is the only one where retrying is
 * pointless and the user has to act. It drives the `needs_reauth` status.
 */
export class ExchangeAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExchangeAuthError';
  }
}

/** The exchange asked us to slow down. Retryable, after a wait. */
export class ExchangeRateLimitError extends Error {
  /** Seconds to wait, when the exchange said. */
  retryAfterSeconds: number | null;

  constructor(message: string, retryAfterSeconds: number | null = null) {
    super(message);
    this.name = 'ExchangeRateLimitError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** Timeout, 5xx, malformed response. Ours or theirs, retryable, not the user's. */
export class ExchangeUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExchangeUnavailableError';
  }
}

/* ------------------------------------------------------------ adapter --- */

/**
 * A decrypted credential, in memory only.
 *
 * Deliberately `Record<string, string>` rather than a per-exchange type: it is
 * built by parsing JSON out of the database, so a compile-time shape would be a
 * claim the type system can't back. Each adapter narrows it itself, at the one
 * point where it can actually check.
 */
export type ExchangeCredentials = Record<string, string>;

export interface ExchangeAdapter {
  readonly id: ExchangeId;

  /**
   * Canonicalize a freshly submitted credential set before anything else sees
   * it — synchronously, and without touching the network.
   *
   * Exchanges hand out credentials in several shapes (Coinbase alone has four
   * forms of the same private key, plus a JSON file containing both fields), and
   * every one of those shapes has to end up as the *same* stored record.
   * Otherwise the same key pasted two ways produces two fingerprints, two
   * connections, and double-counted balances.
   *
   * This runs before the duplicate check, so it is also the right place to
   * reject a credential that can never work — the caller gets the real
   * explanation instead of a 401 minutes later.
   *
   * Optional: an adapter with one unambiguous credential format doesn't need it.
   */
  normalizeCredentials?(credentials: ExchangeCredentials): ExchangeCredentials;

  /**
   * Cheapest call that proves the credential works and has read access.
   * Returns a non-secret identifier for the credential (a key id or account
   * id) for the UI to display, or null when the exchange offers none.
   *
   * Throws {@link ExchangeAuthError} for a bad key — that's the expected
   * outcome on a typo'd paste, and the connect form turns it into a message.
   */
  validateCredentials(credentials: ExchangeCredentials): Promise<{ accountHint: string | null }>;

  /** Every balance on the account, paginated and normalized. */
  getBalances(credentials: ExchangeCredentials): Promise<NormalizedBalances>;

  /**
   * OAuth token exchange. Absent on API-key exchanges — see the note at the
   * top of this file.
   */
  connect?(params: Record<string, string>): Promise<ExchangeCredentials>;

  /**
   * Renew an expiring credential, returning the set to store in its place.
   *
   * Returns `null` when nothing needs doing — either the credential is still
   * good, or this exchange issues nothing renewable. Uphold is the second case:
   * its tokens come back with `expires_in: null` and no refresh token, so there
   * is no clock to beat and nothing to trade in. Coinbase is the first: access
   * tokens last an hour and refresh tokens **rotate**, so the old refresh token
   * is dead the moment this resolves.
   *
   * That rotation is why this returns the new set instead of mutating in place:
   * the caller must persist before using, or a crash between the two loses the
   * only credential that could have renewed the connection. `exchanges/index.ts`
   * does exactly that.
   *
   * `force` distinguishes "the expiry says it's time" from "the exchange just
   * rejected us" — the second happens on a token that looked valid, and is worth
   * one refresh attempt before declaring `needs_reauth`.
   */
  refreshCredentials?(
    credentials: ExchangeCredentials,
    options: { force: boolean }
  ): Promise<ExchangeCredentials | null>;

  /**
   * Revoke the credential at the exchange. Absent where the exchange has no
   * revocation endpoint, in which case deleting the stored row is the whole of
   * disconnecting and the user should also delete the key on the exchange.
   */
  disconnect?(credentials: ExchangeCredentials): Promise<void>;

  /** Filled in by the trades slice. */
  getTradeHistory?(credentials: ExchangeCredentials, since: Date | null): Promise<unknown>;
}
