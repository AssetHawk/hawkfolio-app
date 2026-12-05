/**
 * Asset identity across chains — one place that decides what a ledger asset
 * *is*, what it may be called, and whether it may be priced.
 *
 * This exists because the same two functions had been written twice, once in
 * `claims.ts` and once in `costBasis.ts`. That duplication was survivable while
 * Flare was the only chain; adding XRPL would have made it three copies of a
 * rule whose whole purpose is to be applied identically everywhere. Two
 * surfaces disagreeing about whether an asset is priceable is exactly the bug
 * that produces an income total the cost-basis page contradicts.
 *
 * The rule itself, unchanged: **registry membership is the gate, never the
 * symbol.** A token's symbol is a string its issuer chose, so `FXRP` at the
 * canonical Flare address is XRP and `FXRP` at any other address is an
 * airdropped lure — some of which turn up in real wallets. The same
 * applies with more force on XRPL, where a currency code is three bytes anyone
 * may mint and the issuer is the only thing that distinguishes them.
 */

import { ETHEREUM_TOKENS } from './chains';
import { FLARE_TOKENS, NATIVE_FLARE } from './flareTokens';

/**
 * Ethereum's registry in the shape this file asks questions in, keyed by
 * lower-cased address. Derived from the one list `chains.ts` owns — see the note
 * there — so a token cannot be priceable in a balance and unpriceable in the
 * ledger.
 */
const ETHEREUM_BY_ADDRESS: Record<string, { symbol: string; coinId: string }> =
  Object.fromEntries(
    ETHEREUM_TOKENS.map((token) => [
      token.address.toLowerCase(),
      { symbol: token.symbol, coinId: token.coinId },
    ])
  );

/**
 * The chain's own coin, in the `address` slot. Shared by every chain:
 * neither native coin has a contract, and inventing a fake address for them
 * would make `verified` and `feedFor` need a special case each.
 */
export const NATIVE_ASSET = 'native';

/* ------------------------------------------------------------------- XRPL --- */

/**
 * An XRPL issued currency's identity: the currency code exactly as the ledger
 * writes it, a dot, and the issuer's classic address.
 *
 * Two deliberate choices here.
 *
 * **The raw code, not the decoded one.** Codes come in two forms — three ASCII
 * characters, or forty hex characters — and the hex form is not always text at
 * all (see `decodeXrplCurrency`). Decoding first would mean two different
 * issuances could collapse onto one identifier, which is the one thing an
 * identifier may never do.
 *
 * **The issuer verbatim, not lower-cased.** Flare addresses are hex and are
 * stored lower-cased throughout this app; XRPL classic addresses are base58 and
 * case-carrying, so lower-casing one destroys it. Every other XRPL identifier
 * in this file follows the same rule.
 */
export function xrplAssetId(currency: string, issuer: string): string {
  return `${currency}.${issuer}`;
}

/** Split an id produced by `xrplAssetId`. Returns nulls for `native`. */
export function splitXrplAssetId(id: string): { currency: string | null; issuer: string | null } {
  const dot = id.indexOf('.');
  if (dot <= 0) return { currency: null, issuer: null };
  return { currency: id.slice(0, dot), issuer: id.slice(dot + 1) };
}

/**
 * Turn a ledger currency code into text, or return null if it is not text.
 *
 * Three-character codes are already ASCII. Forty-character hex is a byte
 * string, and while most issuers put NUL-padded ASCII there, the encoding does
 * not require it: XLS-30 AMM LP tokens use a leading `0x03` followed by nineteen
 * bytes of a hash, which decodes to binary noise. Returning that noise would
 * push a hostile-looking string into `sanitizeSymbol` and rely on it to catch
 * everything; returning null says plainly that there is no name here.
 */
export function decodeXrplCurrency(code: string): string | null {
  if (!code) return null;
  if (code.length === 3) return code;
  if (!/^[0-9A-Fa-f]{40}$/.test(code)) return null;

  const bytes = (code.match(/../g) ?? []).map((pair) => parseInt(pair, 16));
  // Trailing NUL padding is part of the encoding, not part of the name.
  while (bytes.length && bytes[bytes.length - 1] === 0) bytes.pop();
  if (!bytes.length) return null;
  // Anything outside printable ASCII means this was never meant to be read.
  if (bytes.some((byte) => byte < 0x20 || byte > 0x7e)) return null;
  return String.fromCharCode(...bytes);
}

/**
 * Is this the currency code shape XLS-30 reserves for AMM liquidity tokens?
 *
 * A leading `0x03` byte. This is a *candidate* test only — the ingester
 * confirms it by checking that the issuing account actually carries an `AMMID`
 * field, because the code alone is something any issuer could choose.
 */
export function isLpCurrencyCode(code: string): boolean {
  return /^03[0-9A-Fa-f]{38}$/.test(code);
}

/** A verified XRPL issuance. */
interface XrplTokenSpec {
  symbol: string;
  /** CoinGecko id, resolved to a daily series in `dailyPrices`. */
  coinId: string | null;
  /** Why we believe this issuer is who it claims to be. */
  note: string;
}

/**
 * XRPL issuances we are willing to name and count.
 *
 * Short on purpose. This account's history touches 250 distinct issued
 * currencies, nearly all of them unsolicited airdrops, and every one we add
 * here is a promise that the issuer is who the symbol says. An unlisted token
 * still appears in the history — it just shows the issuer instead of a trusted
 * name, and never reaches a dollar total.
 *
 * Each entry was confirmed by reading the issuing account's own `Domain` field
 * off the validated ledger. Note what that does and does not prove: `Domain` is
 * settable by the account holder, so it is worthless as an authenticator on its
 * own. It is used here only in the direction where it does work — checking that
 * the address *we are about to hardcode* is the one the real issuer publishes.
 * The registry key is the address; the domain was the sanity check.
 */
export const XRPL_TOKENS: Record<string, XrplTokenSpec> = {
  // Ripple USD. Issuer publishes Domain `https://ripple.com/`.
  // No `coinId`: there is no free daily series for RLUSD, and assuming a dollar
  // because the name contains "USD" is the kind of guess this file exists to
  // avoid. Named and countable in quantity, never in dollars.
  '524C555344000000000000000000000000000000.rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De': {
    symbol: 'RLUSD',
    coinId: null,
    note: 'Ripple USD',
  },
};

/* --------------------------------------------------------- normalisation --- */

/**
 * Put an asset identifier into the one form the registries are keyed by.
 *
 * This function is the reason it is safe to look an address up. Flare
 * identifiers are hex, which two different callers will spell with two
 * different cases, so they are lower-cased everywhere. XRPL identifiers embed a
 * base58 issuer address, where case *is* information — lower-casing
 * `…rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De` produces an address that no longer
 * exists, and the effect is not an error but a silent one: the asset stops
 * matching `XRPL_TOKENS`, loses its name, loses its verified standing, and
 * quietly drops out of every dollar total while still appearing in the history.
 *
 * The lower-casing used to be written inline at each call site, which is how
 * that bug would have arrived. It lives here now, next to the rule it enforces.
 */
export function normalizeAssetId(chain: string, address: unknown): string {
  const raw = String(address ?? '');
  if (!raw) return '';
  if (chain === 'xrp') return raw;
  return raw.toLowerCase();
}

/* ---------------------------------------------------------------- pricing --- */

/**
 * Which daily price series applies to an asset, or null for "never valued".
 *
 * Callers must gate this on the asset's `verified` flag as well. An unverified
 * asset has no business reaching a feed even if its address happens to collide
 * with something we know, and keeping that check at the call site keeps the
 * reason visible in the code that builds a total.
 */
export function feedFor(chain: string, rawAddress: string): string | null {
  /*
   * Normalised here rather than trusted from the caller. A miss in this lookup
   * is not an error, it is a token silently losing its price and dropping out
   * of every dollar total, so the one input that decides it should not depend
   * on each call site having remembered the rule above.
   */
  const address = normalizeAssetId(chain, rawAddress);
  if (chain === 'ethereum') {
    if (address === NATIVE_ASSET) return 'ethereum';
    return ETHEREUM_BY_ADDRESS[address]?.coinId ?? null;
  }
  if (chain === 'flare') {
    if (address === NATIVE_FLARE) return 'flare-networks';
    return FLARE_TOKENS[address]?.coinId ?? null;
  }
  if (chain === 'xrp') {
    if (address === NATIVE_ASSET) return 'ripple';
    return XRPL_TOKENS[address]?.coinId ?? null;
  }
  return null;
}

/** Is this asset one the registry vouches for, whatever its symbol claims? */
export function isRegistryAsset(chain: string, address: string): boolean {
  if (address === NATIVE_ASSET) {
    return chain === 'ethereum' || chain === 'flare' || chain === 'xrp';
  }
  if (chain === 'ethereum') return Boolean(ETHEREUM_BY_ADDRESS[address]);
  if (chain === 'flare') return Boolean(FLARE_TOKENS[address]);
  if (chain === 'xrp') return Boolean(XRPL_TOKENS[address]);
  return false;
}

/**
 * A display name, in descending order of trust: the registry, then whatever the
 * ingester was willing to keep after `sanitizeSymbol`, then a shortened form of
 * the identifier itself.
 */
export function symbolFor(chain: string, address: string, fallback: string | null): string {
  if (chain === 'ethereum') {
    if (address === NATIVE_ASSET) return 'ETH';
    const spec = ETHEREUM_BY_ADDRESS[address];
    if (spec) return spec.symbol;
  }
  if (chain === 'flare') {
    if (address === NATIVE_FLARE) return 'FLR';
    const spec = FLARE_TOKENS[address];
    if (spec) return spec.symbol;
  }
  if (chain === 'xrp') {
    if (address === NATIVE_ASSET) return 'XRP';
    const spec = XRPL_TOKENS[address];
    if (spec) return spec.symbol;
  }
  return fallback ?? shortAsset(chain, address);
}

/**
 * Shorten an identifier for display when there is no name to show.
 *
 * Chain-aware because the two identifier shapes fail differently: chopping the
 * middle out of hex leaves something a user can still match against an
 * explorer, while doing the same to `524C555344….rMxCKbE…` would hide both the
 * currency and the issuer and leave a string that identifies nothing.
 */
export function shortAsset(chain: string, address: string): string {
  if (chain === 'xrp' && address !== NATIVE_ASSET) {
    const { currency, issuer } = splitXrplAssetId(address);
    if (currency && issuer) {
      const name = decodeXrplCurrency(currency) ?? `${currency.slice(0, 6)}…`;
      return `${name} (${issuer.slice(0, 5)}…${issuer.slice(-4)})`;
    }
  }
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}
