/**
 * METAL on XPR Network as a holding of its own, priced in US dollars.
 *
 * ## What this token is, and what it is not
 *
 * `METAL` issued by the `xtokens` contract is the XPR Network token Metal X
 * quotes against XPR. It is **not** Metal DAO's `XMT`, which CoinGecko does
 * list and which this codebase deliberately maps elsewhere. The two have
 * nothing to do with each other's price: the pool ratio here implies about
 * 40 XPR per METAL — a little over a dime — nowhere near XMT's quote.
 * `metalXPrice.ts` and `metalXFarms.ts` both carry the same warning, because
 * conflating them once produced a wrong five-figure valuation in this app.
 *
 * That is also why the row this file emits carries **no `coinId`**. A row with
 * a ticker and no feed id is resolved by search, and a search for `METAL`
 * returns the wrong token confidently. Better to price it ourselves or not at
 * all.
 *
 * ## Why it is its own row rather than converted XPR
 *
 * Every other unlisted XPR token in this app — SNIPS, farm LP, pending farm
 * rewards, locked LOAN — is emitted as its *XPR equivalent*, because the sync
 * could only store a feed id and XPR was the only feed available. That
 * constraint is gone: `WalletAsset.unitPrice` lets a reader carry its own
 * measured price, so METAL can be held as METAL, in the quantity the chain
 * says, at a dollar price this file works out.
 *
 * The others are deliberately left alone. Rewriting them would be a change to
 * numbers the user is already watching, and this slice is about METAL.
 *
 * ## How the dollar price is arrived at
 *
 * Two measured factors, no searches and no guesses:
 *
 *  1. **XPR per METAL** — the constant-product mid of the `METAL<>XPR` pool on
 *     `proton.swaps`, with `metalXPrice.ts`'s guards intact. It refuses on a
 *     stableswap curve, a one-sided pool, a pool below `MIN_XPR_DEPTH`, or a
 *     position larger than `MAX_POOL_FRACTION` of the METAL reserve. The size
 *     guard is applied to *the account's whole balance*, then divided back out
 *     to a per-unit price, so the price attached to the row is one the position
 *     could plausibly clear at rather than one that only holds for a single
 *     token.
 *  2. **USD per XPR** — Hawkfolio's own XPR quote, the same number the rest of
 *     the portfolio is priced off.
 *
 * The XPR pool is the deepest of the five METAL pools on `proton.swaps`, and its
 * answer was checked against an independent one before this shipped. Measured 13
 * Aug 2026: `METAL<>XPR` holds 350,662,987.4126 XPR against 8,764,797.899 METAL,
 * a mid of 40.008 XPR per METAL. The unrelated `METAL<>XMD` pool holds
 * 498,826.435737 XMD against 5,018,862.602 METAL — 0.0994 XMD, and XMD is a
 * dollar stablecoin. The two agree to within a fraction of a cent at the XPR
 * quote of the day, which is the corroboration that matters: it rules out the
 * failure mode where the token is real, the pool is deep, and the number is
 * still nonsense.
 *
 * XMD is not used as the denominator despite reading in dollars directly. The
 * XPR pool is 70× deeper, `metalXPrice.ts` already measures and guards it, and
 * routing through XPR means METAL moves with the same quote as every other XPR
 * Network holding rather than drifting against them.
 *
 * A refusal at either step omits the price, never zeroes it: the row still
 * reports the balance, and the value shows as unavailable. That asymmetry is on
 * purpose — the quantity is measured directly from the chain and is true
 * whatever the pool is doing, so dropping the row would delete a real holding
 * to avoid admitting an unknown price.
 */

import { cleanXprAccount, xprChainCall, type WalletAsset } from './chains';
import {
  poolUsdPrice,
  readXprPoolPrices,
  xprPoolPrice,
  type XprPoolPrice,
} from './metalXPrice';
import { cryptoQuoteKey, fetchCryptoQuotes } from './prices';

/** The issuer, and half of the token's identity. See the header. */
export const METAL_CONTRACT = 'xtokens';
export const METAL_SYMBOL = 'METAL';

/** The row's stable key, so a sync updates it instead of duplicating it. */
export const METAL_CHAIN_ASSET = 'metal:liquid';

/** METAL carries 8 decimals, so this is well below one unit's worth of dust. */
const DUST = 1e-8;

const XPR_REF = { symbol: 'XPR', feedId: 'proton' };

/**
 * The account's liquid METAL balance.
 *
 * `get_currency_balance` answers `[]` both for an account holding none and for
 * one that never opened a row on the contract, which are the same thing for our
 * purposes — nothing to report either way.
 */
async function readMetalBalance(account: string): Promise<number> {
  const balances = await xprChainCall('get_currency_balance', {
    code: METAL_CONTRACT,
    account,
    symbol: METAL_SYMBOL,
  });
  const first = Array.isArray(balances) ? balances[0] : null;
  if (typeof first !== 'string') return 0;
  const amount = Number(first.trim().split(/\s+/)[0]);
  return Number.isFinite(amount) ? amount : 0;
}

/**
 * USD per METAL for a holding of `amount`, or a reason there is none.
 *
 * A named wrapper over the shared `poolUsdPrice`, kept because the symbol and
 * contract pair is this module's whole subject and a call site that spells them
 * inline is a call site that can spell them wrong.
 */
export function metalUsdPrice(
  amount: number,
  pool: XprPoolPrice | undefined,
  xprUsd: number | null,
): { usd: number | null; reason: string | null } {
  return poolUsdPrice(METAL_SYMBOL, amount, pool, xprUsd);
}

/**
 * METAL as a wallet-sync row, so it lands in net worth like anything else.
 *
 * Returns empty on failure rather than throwing — a Metal X read that times out
 * must not make an XPR wallet look unreadable when its balances came back.
 */
export async function readMetalWalletRows(address: string): Promise<WalletAsset[]> {
  const account = cleanXprAccount(address);

  let quantity: number;
  let pool: XprPoolPrice | undefined;
  let xprUsd: number | null = null;
  try {
    // The balance is the only read that must succeed. Both price inputs are
    // shared sixty-second caches other readers on this page ask for anyway, and
    // either one failing costs the value, not the holding.
    const [balance, prices, quotes] = await Promise.all([
      readMetalBalance(account),
      readXprPoolPrices(),
      fetchCryptoQuotes([XPR_REF]).catch(() => null),
    ]);
    quantity = balance;
    pool = xprPoolPrice(prices, METAL_SYMBOL, METAL_CONTRACT);
    xprUsd = quotes?.quotes.get(cryptoQuoteKey(XPR_REF))?.price ?? null;
  } catch (error) {
    console.warn('[metalToken] METAL read failed', (error as Error).message);
    return [];
  }

  if (!(quantity > DUST)) return [];

  const { usd, reason } = metalUsdPrice(quantity, pool, xprUsd);
  if (usd === null) {
    // Named, with the amount, because this is the one way METAL can appear in
    // the portfolio without a value — and a holding showing a dash wants an
    // explanation somewhere a maintainer can find it.
    console.warn(`[metalToken] ${quantity} METAL left unvalued: ${reason}`);
  }

  return [
    {
      chainAsset: METAL_CHAIN_ASSET,
      symbol: METAL_SYMBOL,
      name: 'METAL on XPR Network',
      quantity,
      ...(usd === null ? {} : { unitPrice: usd }),
    },
  ];
}

/** True when `readMetalWalletRows` emitted a row. */
export function hasMetalRow(rows: WalletAsset[]): boolean {
  return rows.some((row) => row.chainAsset === METAL_CHAIN_ASSET);
}
