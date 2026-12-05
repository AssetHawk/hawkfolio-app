/**
 * Prices measured from the Metal X pool that quotes them — LOAN first, and since
 * slice 78 any token Metal X pairs against XPR. The header below is about LOAN
 * because LOAN is why this module exists; see `XprPoolPrice` for the general
 * case, which shares every guard.
 *
 * ## Why this exists, and why it took until now
 *
 * LOAN is the reward token of Metal X Lending (the `lending.loan` contract, and
 * "Proton Loan" in every technical string in this codebase). It has no
 * CoinGecko listing, so slice 31 refused to value it and slice 33 went further
 * and refused to even *emit* pending rewards as a row — `readProtonLoanWalletRows`
 * says so in a paragraph that ends "a confidently wrong five-figure valuation is
 * a much worse outcome than a row that isn't there."
 *
 * That reasoning was right about the alternative on the table at the time, which
 * was a **ticker search**. `LOAN` matches at least half a dozen unrelated tokens
 * across chains, several of them worth thousands of times more than this one, so
 * a match would have been a coin flip dressed as a price.
 *
 * This is a different thing entirely: a **measured on-chain mid** from the pool
 * that actually trades the token. Nothing is searched, nothing is guessed, and
 * the answer is checkable by anyone with a block explorer.
 *
 * ## The pool
 *
 * `proton.swaps` has **exactly one** pool that contains LOAN. A demo-shaped
 * reading of that row looks like this (invented, round reserves):
 *
 *     lt_symbol  8,XPRLOAN
 *     pool1      500,000,000.0000 XPR   @ eosio.token
 *     pool2      2,500,000,000.0000 LOAN @ loan.token
 *     amplifier  0
 *     memo       XPR<>LOAN
 *
 * So there is no choice of venue to get wrong, and no LOAN/XMD pool to prefer —
 * the priority brief asked for "LOAN/XMD or LOAN/XPR pool mid" and the chain
 * only offers the second. `amplifier: 0` means constant product, so the mid
 * price really is the reserve ratio; a stableswap pool's is not, which is why a
 * non-zero amplifier fails closed below rather than being read anyway. (The same
 * amplifier check guards `metalXFarms.ts`'s doubling trick, for the same reason.)
 *
 * ## Both contracts are checked, not just the symbols
 *
 * An Antelope symbol is not an identity — anyone may deploy a contract issuing
 * `LOAN`, and `metalXFarms.ts` already documents a live case of exactly this
 * confusion: the `METAL` on `xtokens` is not `XMT`/Metal DAO, and pricing one as
 * the other would have produced a wrong five-figure number. So both legs are
 * matched on `{symbol, contract}` and a pool that merely *says* LOAN is ignored.
 *
 * ## Two fail-closed guards, both about the cost of moving the number
 *
 * A pool mid is only a price to the extent that trading against it is expensive
 * relative to what is being valued. Two separate things can break that:
 *
 *  - **Shallow pool.** `MIN_XPR_DEPTH` is a floor on the XPR side, in XPR rather
 *    than USD so this module never has to know the USD price to decide whether
 *    it trusts itself. Today's depth clears it by roughly 29×.
 *  - **Position larger than the market.** Valuing 10M LOAN at the mid of a pool
 *    holding 1M is fiction, however deep the pool looks in absolute terms. So
 *    `loanToXpr` refuses any amount above `MAX_POOL_FRACTION` of the LOAN
 *    reserve. A large position — 1,000,000 locked
 *    LOAN, say — is a small fraction of the reserve, so this is headroom, not
 *    a limit anyone will hit soon.
 *
 * Both return `null`, never zero. A zero would be a claim that the tokens are
 * worthless; `null` is the truth, which is that this app cannot price them.
 *
 * ## Denominated in XPR, and the caller converts
 *
 * The output is XPR per LOAN, not USD per LOAN, because that is what the chain
 * actually says. Turning it into dollars needs Hawkfolio's XPR quote, and
 * keeping that one multiplication at the call site means the DeFi page and the
 * wallet sync can each use the price the way their own layer already works —
 * the page in USD, the sync in quantities.
 */

import { XPR_TOKEN_CONTRACT, xprTableRows } from './chains';
import { cryptoQuoteKey, fetchCryptoQuotes } from './prices';

const SWAP_CONTRACT = 'proton.swaps';

/** XPR's own quote, by coin id — never by ticker search. */
const XPR_REF = { symbol: 'XPR', feedId: 'proton' };

/** The genuine LOAN token: 4 decimals, issued by `lending.loan`. */
export const LOAN_CONTRACT = 'loan.token';
export const LOAN_SYMBOL = 'LOAN';

/**
 * Minimum XPR on the pool's XPR side before the mid is treated as a price.
 *
 * In XPR, not dollars, so this decision never depends on another price feed
 * being up. Roughly $12k at the XPR prices seen while writing this, against a
 * live depth of 579.7M XPR — so the guard exists for a future in which the pool
 * is drained, not to second-guess today's reading.
 */
const MIN_XPR_DEPTH = 20_000_000;

/**
 * The largest slice of the LOAN reserve a single position may be and still be
 * valued at the mid. Above this the mid stops describing what the position
 * could be sold for, so it stops being usable as a price for it.
 */
const MAX_POOL_FRACTION = 0.02;

/* ------------------------------------------------ any token, one XPR pool --- */

/**
 * The same measurement, for any token Metal X pairs against XPR — slice 78.
 *
 * LOAN was the token that forced this module to exist, but nothing above is
 * specific to it: a constant-product pool's reserve ratio is a quote for
 * whichever token is on the other side of the XPR leg. Generalising it was not
 * a tidy-up, it was necessary. The farm rewards this now values are paid in
 * **METAL** on `xtokens` and **LOAN** on `loan.token`, and the larger of the two
 * on the account that prompted the feature is METAL — a LOAN-only reader would
 * have shipped a valuation that valued the smaller half.
 *
 * The guards are unchanged and apply per token, so a token quoted only by a
 * shallow pool is refused on its own depth rather than on LOAN's. `STRX` is the
 * live example: 4.2M XPR of depth against a 20M floor, so it is refused while
 * `METAL` (359.8M) and `LOAN` (578.0M) clear it comfortably.
 *
 * Keyed by symbol **and** contract, because a symbol is not an identity here —
 * the `METAL` on `xtokens` is not Metal DAO's `XMT`, and this codebase has
 * already documented one live case of that confusion producing a wrong
 * five-figure number.
 */
export interface XprPoolPrice {
  symbol: string;
  contract: string;
  /** XPR per token, or null when a guard below refused to quote. */
  xprPerToken: number | null;
  /** The token side of the pool. `tokenToXpr` sizes amounts against this. */
  tokenReserve: number;
  /** The XPR side, i.e. the depth `MIN_XPR_DEPTH` is checked against. */
  xprReserve: number;
  /** Pool label from the pool's own memo, e.g. `METAL<>XPR`. */
  pool: string;
  /** Why there is no price, in words, or null when there is one. */
  reason: string | null;
}

export interface XprPoolPrices {
  /** Keyed by `xprPoolKey(symbol, contract)`. */
  prices: Map<string, XprPoolPrice>;
  /** Set when the pool table could not be read at all — distinct from a refusal. */
  error: string | null;
}

/** Identity is symbol *and* issuer. See the note above about METAL and XMT. */
export function xprPoolKey(symbol: string, contract: string): string {
  return `${symbol}@${contract}`;
}

export function xprPoolPrice(
  prices: XprPoolPrices,
  symbol: string,
  contract: string
): XprPoolPrice | undefined {
  return prices.prices.get(xprPoolKey(symbol, contract));
}

const STABLESWAP = 'That pool runs a stableswap curve, so its reserve ratio is not its price.';
const ONE_SIDED = 'The pool is empty on one side.';
const TOO_SHALLOW = 'Too little liquidity in the pool to read a price from it.';

/**
 * Every token `proton.swaps` quotes against XPR, priced or refused.
 *
 * Refusals are kept in the map rather than dropped, with their reserves intact,
 * so a caller can say *why* a token has no price instead of reporting the same
 * blank for "no pool exists" and "the pool is too thin to believe".
 */
export function poolPricesFromRows(rows: any[]): Map<string, XprPoolPrice> {
  const prices = new Map<string, XprPoolPrice>();

  for (const row of rows) {
    const one = parseAsset(row?.pool1?.quantity);
    const two = parseAsset(row?.pool2?.quantity);
    if (!one || !two) continue;

    const sides = [
      { asset: one, contract: String(row?.pool1?.contract ?? '') },
      { asset: two, contract: String(row?.pool2?.contract ?? '') },
    ];

    // Both legs matched on contract as well as symbol — a pool that merely says
    // XPR is a wrapper until its issuer says otherwise.
    const xpr = sides.find(
      (s) => s.asset.symbol === 'XPR' && s.contract === XPR_TOKEN_CONTRACT
    );
    if (!xpr) continue;
    const token = sides.find((s) => s !== xpr);
    if (!token || !token.asset.symbol) continue;

    const pool = String(row?.memo ?? '').trim() || `${token.asset.symbol}<>XPR`;
    const base = {
      symbol: token.asset.symbol,
      contract: token.contract,
      tokenReserve: token.asset.amount,
      xprReserve: xpr.asset.amount,
      pool,
    };

    let priced: XprPoolPrice;
    if (Number(row?.amplifier ?? 0) !== 0) {
      // A stableswap curve's marginal price is not its reserve ratio, so reading
      // one as the other would be wrong by however far the pool is from balanced.
      priced = { ...base, xprPerToken: null, reason: STABLESWAP };
    } else if (!(token.asset.amount > 0) || !(xpr.asset.amount > 0)) {
      priced = { ...base, xprPerToken: null, reason: ONE_SIDED };
    } else if (xpr.asset.amount < MIN_XPR_DEPTH) {
      priced = { ...base, xprPerToken: null, reason: TOO_SHALLOW };
    } else {
      priced = {
        ...base,
        xprPerToken: xpr.asset.amount / token.asset.amount,
        reason: null,
      };
    }

    // A token with two XPR pools keeps the better one: a real quote beats a
    // refusal, and between two quotes the deeper pool is the one a trade would
    // actually clear against.
    const key = xprPoolKey(priced.symbol, priced.contract);
    const existing = prices.get(key);
    if (existing && !isBetterPrice(priced, existing)) continue;
    prices.set(key, priced);
  }

  return prices;
}

function isBetterPrice(candidate: XprPoolPrice, incumbent: XprPoolPrice): boolean {
  const quoted = candidate.xprPerToken !== null;
  if (quoted !== (incumbent.xprPerToken !== null)) return quoted;
  return candidate.xprReserve > incumbent.xprReserve;
}

/**
 * A token amount as its XPR equivalent, or null when it cannot honestly be one.
 *
 * The generic twin of `loanToXpr`, sharing its guards exactly — see that
 * function for why the size check matters as much as the depth one.
 */
export function tokenToXpr(amount: number, price: XprPoolPrice | undefined | null): number | null {
  if (!price) return null;
  return convert(amount, price.xprPerToken, price.tokenReserve);
}

/** The largest amount `tokenToXpr` will price. Exported for the UI's note. */
export function maxPriceableAmount(price: XprPoolPrice): number {
  return price.tokenReserve * MAX_POOL_FRACTION;
}

/**
 * **USD per unit** of a pool-quoted token, for a holding of `amount` — or the
 * reason there is none.
 *
 * The last step this module was missing. Everything above answers in XPR, which
 * was all a caller could use while an unlisted token had to be *stored* as
 * converted XPR. Now that a holding row can carry its own price
 * (`WalletAsset.unitPrice`), the tokens themselves can be held under their own
 * ticker, and this is the single place that turns a pool mid into the dollar
 * figure that makes that possible.
 *
 * `amount` is the whole position, not one unit, because the size guard is about
 * the position: valuing 10M tokens at the mid of a pool holding 1M is fiction
 * however deep the pool looks. The guarded total is then divided back out, so
 * the per-unit price returned is one the position could plausibly clear at
 * rather than one that only holds for a single token.
 *
 * Every failure returns `null` with words, never zero — a zero would claim the
 * tokens are worthless, where the truth is that this app cannot price them.
 */
export function poolUsdPrice(
  symbol: string,
  amount: number,
  pool: XprPoolPrice | undefined | null,
  xprUsd: number | null,
): { usd: number | null; reason: string | null } {
  if (!pool) return { usd: null, reason: `no XPR pool quotes ${symbol}` };
  if (!(amount > 0)) return { usd: null, reason: 'nothing held' };

  const xpr = tokenToXpr(amount, pool);
  if (xpr === null) {
    return {
      usd: null,
      reason:
        pool.reason ??
        `larger than the ${maxPriceableAmount(pool)} ${symbol} this pool can quote`,
    };
  }
  if (xprUsd === null) return { usd: null, reason: 'no XPR price to convert against' };

  return { usd: (xpr / amount) * xprUsd, reason: null };
}

/**
 * The same answer as `poolUsdPrice`, having fetched both inputs itself.
 *
 * Three readers now end at this exact pair of reads — the pool table and
 * Hawkfolio's XPR quote — and each one spelling it out was three chances to
 * fetch the wrong pool for a symbol or to forget the `.catch`. Both reads are
 * shared sixty-second caches, so calling this once per token per sync costs
 * nothing beyond the first.
 *
 * The quote failing is not an error here: it costs the price and leaves the
 * holding, which is the whole point of returning a reason instead of throwing.
 */
export async function measuredUsdPrice(
  symbol: string,
  contract: string,
  amount: number,
): Promise<{ usd: number | null; reason: string | null }> {
  const [prices, quotes] = await Promise.all([
    readXprPoolPrices(),
    fetchCryptoQuotes([XPR_REF]).catch(() => null),
  ]);
  const xprUsd = quotes?.quotes.get(cryptoQuoteKey(XPR_REF))?.price ?? null;
  return poolUsdPrice(symbol, amount, xprPoolPrice(prices, symbol, contract), xprUsd);
}

/* ------------------------------------------------------------------ LOAN --- */

export interface LoanPrice {
  /** XPR per LOAN, or null when a guard below refused to quote. */
  xprPerLoan: number | null;
  /** LOAN in the pool. `loanToXpr` sizes positions against this. */
  loanReserve: number;
  /** XPR in the pool, i.e. the depth `MIN_XPR_DEPTH` is checked against. */
  xprReserve: number;
  /** Pool label for the UI — `XPR<>LOAN`. */
  pool: string;
  /** Why there is no price, in words, or null when there is one. */
  reason: string | null;
}

const NO_PRICE = (reason: string): LoanPrice => ({
  xprPerLoan: null,
  loanReserve: 0,
  xprReserve: 0,
  pool: 'XPR<>LOAN',
  reason,
});

/** `"2500000000.0000 LOAN"` → amount and symbol. */
function parseAsset(value: unknown): { amount: number; symbol: string } | null {
  if (typeof value !== 'string') return null;
  const [amount, symbol] = value.trim().split(/\s+/);
  const parsed = Number(amount);
  if (!symbol || !Number.isFinite(parsed)) return null;
  return { amount: parsed, symbol };
}

interface RowCache {
  at: number;
  rows: Promise<any[]>;
}

let cache: RowCache | null = null;

/**
 * The `pools` table, cached for a minute and shared by every caller in it.
 *
 * Same reasoning `loadProtocol` uses: it is one request whoever is asking, and
 * pools this size do not re-price meaningfully inside sixty seconds. A *failure*
 * is never cached — one bad minute must not become a bad hour. Caching the rows
 * rather than the derived price is what lets the LOAN quote and the whole-table
 * quote below cost one request between them instead of two.
 */
function readPoolRows(): Promise<any[]> {
  const now = Date.now();
  if (cache && now - cache.at < 60_000) return cache.rows;

  const rows = xprTableRows(SWAP_CONTRACT, SWAP_CONTRACT, 'pools', 200).catch((error) => {
    cache = null;
    throw error;
  });
  cache = { at: now, rows };
  return rows;
}

/** Every token Metal X quotes against XPR. Never throws — failure arrives as data. */
export async function readXprPoolPrices(): Promise<XprPoolPrices> {
  try {
    return { prices: poolPricesFromRows(await readPoolRows()), error: null };
  } catch (error) {
    return { prices: new Map(), error: (error as Error).message };
  }
}

/** LOAN's price in XPR, from the pool. Never throws. */
export async function readLoanPrice(): Promise<LoanPrice> {
  try {
    return priceFromPoolRows(await readPoolRows());
  } catch (error) {
    return NO_PRICE(`Could not read the XPR<>LOAN pool: ${(error as Error).message}`);
  }
}

/**
 * LOAN's quote, in the shape the lending, locking and form-split readers already
 * consume. Separated from the fetch so it can be driven by fixtures kept
 * in the same on-chain row shape.
 *
 * Since slice 78 this is a lookup into `poolPricesFromRows` rather than its own
 * scan — the guards and their wording are unchanged, and the LOAN-specific part
 * that remains is exactly the part that should be: matching `loan.token` so an
 * impostor `LOAN` from another contract is never the answer.
 */
export function priceFromPoolRows(rows: any[]): LoanPrice {
  const price = poolPricesFromRows(rows).get(xprPoolKey(LOAN_SYMBOL, LOAN_CONTRACT));
  if (!price) return NO_PRICE('No Metal X pool quotes LOAN.');

  return {
    xprPerLoan: price.xprPerToken,
    loanReserve: price.tokenReserve,
    xprReserve: price.xprReserve,
    pool: price.pool,
    reason: price.reason,
  };
}

/**
 * A LOAN amount as its XPR equivalent, or null when it cannot honestly be one.
 *
 * The second guard is the interesting one: an amount that is a large fraction of
 * the pool cannot be sold near the mid, so the mid is not its price. Refusing is
 * the same instinct as `decomposePool` returning `xprEquivalent: null` for a
 * pool it cannot decompose — the row still shows, with its quantity, unvalued.
 */
export function loanToXpr(loan: number, price: LoanPrice): number | null {
  return convert(loan, price.xprPerLoan, price.loanReserve);
}

/** The one conversion, shared so LOAN and every other token refuse identically. */
function convert(amount: number, xprPerToken: number | null, reserve: number): number | null {
  if (xprPerToken === null) return null;
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (amount > reserve * MAX_POOL_FRACTION) return null;
  return amount * xprPerToken;
}

/** The largest LOAN amount `loanToXpr` will price. Exported for the UI's note. */
export function maxPriceableLoan(price: LoanPrice): number {
  return price.loanReserve * MAX_POOL_FRACTION;
}
