/**
 * Proton Loan — the lending market on XPR Network — read-only.
 *
 * This is separate from `chains.ts` for the same reason `flare.ts` is: a
 * balance reader answers "what does this account hold", and a lending position
 * is not a holding. It is two facing balances plus a solvency condition, and
 * flattening it into a token quantity destroys the only part that matters. An
 * account can hold nothing, be owed nothing, and still be one bad hour away
 * from liquidation.
 *
 * ## The protocol, in one paragraph
 *
 * Proton Loan is a Compound fork. Depositing an underlying token mints *share*
 * tokens (`XPR` → `LXPR`) whose redemption rate only ever rises; that rise is
 * the supply yield, so a share balance on its own tells you nothing about what
 * it is worth. Borrowing is tracked as a principal plus the market's borrow
 * index at the moment you borrowed, and what you owe today is that principal
 * scaled by how far the index has moved since. Both sides accrue per
 * half-second, which is Antelope's block time.
 *
 * ## Everything here was verified against the live chain
 *
 * The share/borrow/reward arithmetic below is not inferred from Compound's
 * documentation — Proton Loan's is a fork with its own unit conventions, and
 * two of them are surprising:
 *
 * - **Reward indices are denominated in *raw* units on both sides.** Pending
 *   LOAN equals `indexDelta × rawShares`, not `indexDelta × wholeShares`. The
 *   two differ by 10^precision, which for `LXMT` is a factor of a hundred
 *   million. Confirmed by sampling `rewards.cfg` twice ten minutes apart and
 *   checking the measured index drift against
 *   `rewards_per_half_second ÷ rawSupply` for all sixteen markets: every one
 *   matched to five significant figures, and the whole-unit reading matched
 *   none of them.
 * - **The borrower index divides by *current* total borrows**, interest
 *   included — so the numerator has to be the current debt, not the principal.
 *   Verified the same way, and also exact on all sixteen.
 *
 * The cross-check that these are right: applying them to a sample account
 * should imply its supplied markets were last touched within a similar window.
 * Independent markets agreeing on one date is
 * what a correct formula looks like; a wrong scale factor would still have been
 * self-consistent, but the dates would have come out in milliseconds.
 *
 * ## Watch-only, and what that costs
 *
 * Nothing here signs. The one visible consequence is that pending LOAN rewards
 * can be *computed* but not settled — the chain only writes them into
 * `accrued_amount` when the account transacts — so the figure this returns is
 * `accrued_amount` plus the unsettled remainder we work out ourselves.
 */

import type {
  LoanLiquidationTerms,
  ProtonLoanMarket,
  ProtonLoanMarketPosition,
  ProtonLoanPosition,
  XprDefiOverview,
} from '@/shared/portfolio';

import {
  cleanXprAccount,
  xprChainCall,
  xprRowByAccount,
  xprTableRows,
  type WalletAsset,
} from './chains';
import { recordAndReadDefiHistory } from './defiHistory';
import { readXprFarms } from './metalXFarms';
import { readMetalXOrders } from './metalXOrders';
import { collateralDrops } from './loanRisk';
import { readLoanStaking } from './loanStaking';
import { readSnipverse } from './snipverse';
import {
  LOAN_CONTRACT,
  LOAN_SYMBOL,
  loanToXpr,
  measuredUsdPrice,
  readLoanPrice,
} from './metalXPrice';
import { readXprStaking } from './xprStaking';
import { xprFormSplit } from './xprForms';
import { dbWallets } from './db';
import type { Owner } from './owner';
import { fetchCryptoQuotes, cryptoQuoteKey } from './prices';

const LENDING_CONTRACT = 'lending.loan';
const ORACLE_CONTRACT = 'oracles';

/** Antelope produces a block every half second; every rate here is per block. */
const HALF_SECONDS_PER_YEAR = 2 * 60 * 60 * 24 * 365;

/** XPR has four decimals on chain; six is past every real digit. */
function round6(value: number) {
  return Math.round(value * 1e6) / 1e6;
}

/** LOAN, the reward token, carries four decimals. */
const LOAN_UNITS = 10_000;

/**
 * Below this, a position is dust left behind by a rounding remainder rather
 * than something the user chose to hold. one account was seen supplying exactly 1 raw unit of
 * `LDOGE` — a millionth of a DOGE — and a row for it is noise.
 */
const DUST_USD = 0.01;

/* ------------------------------------------------------------ asset parsing --- */

interface Asset {
  amount: number;
  symbol: string;
  precision: number;
}

/** Parses `"1000000.0000 XPR"`. Precision comes from the decimals shown. */
function parseAsset(quantity: unknown): Asset {
  if (typeof quantity !== 'string') return { amount: 0, symbol: '', precision: 0 };
  const [amount, symbol = ''] = quantity.trim().split(/\s+/);
  const parsed = Number(amount);
  return {
    amount: Number.isFinite(parsed) ? parsed : 0,
    symbol,
    precision: (amount.split('.')[1] ?? '').length,
  };
}

/** Parses an Antelope `symbol` string — `"4,XPR"` → precision 4, code XPR. */
function parseSymbol(sym: unknown): { code: string; precision: number } {
  const [precision, code = ''] = String(sym ?? '').split(',');
  return { code, precision: Number(precision) || 0 };
}

/**
 * int64 fields arrive as numbers when small and as **strings** when large —
 * one account held a 12-digit share count as a string and a 7-digit count as a
 * number, in the same array. Reading one and not the other is a silent zero.
 */
function toNumber(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Antelope `time_point` strings are UTC but carry no zone marker. */
function parseChainTime(value: unknown): number {
  const parsed = Date.parse(`${String(value ?? '')}Z`);
  return Number.isFinite(parsed) ? parsed : Date.now();
}

function halfSecondsSince(value: unknown, now: number): number {
  return Math.max(0, (now - parseChainTime(value)) / 500);
}

/* ------------------------------------------------------------- rate models --- */

interface RateModel {
  base: number;
  slope: number;
  jumpSlope: number;
  kink: number;
}

function readRateModel(raw: any): RateModel {
  return {
    base: Number(raw?.base_rate_half_second ?? 0),
    slope: Number(raw?.slope_half_second ?? 0),
    jumpSlope: Number(raw?.jump_slope_half_second ?? 0),
    kink: Number(raw?.kink ?? 0),
  };
}

/**
 * The jump-rate curve: gentle up to the kink, steep past it. The steepness is
 * the mechanism that makes the last lender able to withdraw — it prices scarce
 * liquidity rather than rationing it.
 */
function borrowRatePerHalfSecond(model: RateModel, utilization: number): number {
  if (utilization <= model.kink) return model.base + utilization * model.slope;
  return model.base + model.kink * model.slope + (utilization - model.kink) * model.jumpSlope;
}

/**
 * Per-block rate to an annual percentage, compounded.
 *
 * Compounded rather than multiplied because the index really is applied
 * repeatedly through the year — at these rates the two differ by very little,
 * but quoting the smaller of two available truths is not a service.
 */
function toApyPct(ratePerHalfSecond: number): number {
  if (!(ratePerHalfSecond > 0)) return 0;
  return (Math.expm1(HALF_SECONDS_PER_YEAR * Math.log1p(ratePerHalfSecond))) * 100;
}

/* -------------------------------------------------------------- protocol --- */

/** A market with everything needed to value one account's slice of it. */
interface MarketState extends ProtonLoanMarket {
  underlyingPrecision: number;
  sharePrecision: number;
  /** Borrow index accrued forward to `now`, not as last written on chain. */
  borrowIndexNow: number;
  /** Total borrows likewise, in whole underlying units. */
  totalBorrows: number;
  totalSharesRaw: number;
  /** Reward index per raw share unit, accrued forward to `now`. */
  supplyRewardIndexNow: number;
  /** Reward index per raw unit of debt, accrued forward to `now`. */
  borrowRewardIndexNow: number;
}

interface Protocol {
  markets: Map<string, MarketState>;
  /** Keyed by share symbol — the key `rewards` and `shares` rows use. */
  byShareSymbol: Map<string, MarketState>;
  /**
   * Close factor and liquidation incentive from `globals.cfg`. Null when the row
   * is missing or malformed — the page then says nothing about the terms rather
   * than reciting the values some other Compound fork happens to use.
   */
  terms: LoanLiquidationTerms | null;
}

interface CacheEntry {
  at: number;
  value: Promise<Protocol>;
}

let protocolCache: CacheEntry | null = null;

/**
 * Protocol-wide state: markets, oracle prices, liquidity and reward rates.
 *
 * Cached for a minute and shared across every account on the page. It is the
 * same eight requests regardless of who is asking, and interest that accrues
 * per half second does not become interesting inside sixty of them.
 */
function loadProtocol(): Promise<Protocol> {
  const now = Date.now();
  if (protocolCache && now - protocolCache.at < 60_000) return protocolCache.value;

  const value = readProtocol().catch((error) => {
    // A failed load must not be cached, or one bad minute becomes a bad hour.
    protocolCache = null;
    throw error;
  });
  protocolCache = { at: now, value };
  return value;
}

async function readProtocol(): Promise<Protocol> {
  const [marketRows, shareRows, enabledRows, oracleRows, rewardRows, configRows] =
    await Promise.all([
      xprTableRows(LENDING_CONTRACT, LENDING_CONTRACT, 'markets'),
      xprTableRows(LENDING_CONTRACT, LENDING_CONTRACT, 'marketshares'),
      xprTableRows(LENDING_CONTRACT, LENDING_CONTRACT, 'markets.enbl'),
      xprTableRows(ORACLE_CONTRACT, ORACLE_CONTRACT, 'data'),
      xprTableRows(LENDING_CONTRACT, LENDING_CONTRACT, 'rewards.cfg'),
      // Singleton: `close_factor` and `liquidation_incentive`, measured 0.1 and
      // 0.1 — the numbers that describe what a liquidation actually does. They
      // are settings, not constants, so they are read rather than hardcoded.
      xprTableRows(LENDING_CONTRACT, LENDING_CONTRACT, 'globals.cfg'),
    ]);

  const closeFactor = Number(configRows[0]?.close_factor);
  const incentive = Number(configRows[0]?.liquidation_incentive);
  const terms: LoanLiquidationTerms | null =
    Number.isFinite(closeFactor) && closeFactor > 0 && Number.isFinite(incentive) && incentive > 0
      ? { closeFactorPct: closeFactor * 100, incentivePct: incentive * 100 }
      : null;

  // Cash is the underlying the contract is actually sitting on. Asking per
  // market would be sixteen requests; `get_currency_balance` with no symbol
  // returns every balance a contract issues, so three cover all of them.
  const tokenContracts = [
    ...new Set(marketRows.map((row) => String(row?.underlying_symbol?.contract ?? ''))),
  ].filter(Boolean);
  const cashLists = await Promise.all(
    tokenContracts.map((contract) =>
      xprChainCall('get_currency_balance', { code: contract, account: LENDING_CONTRACT })
    )
  );
  const cash = new Map<string, number>();
  cashLists.forEach((list, index) => {
    for (const entry of Array.isArray(list) ? list : []) {
      const asset = parseAsset(entry);
      cash.set(`${tokenContracts[index]}:${asset.symbol}`, asset.amount);
    }
  });

  const prices = new Map<number, number>();
  for (const row of oracleRows) {
    const value = Number(row?.aggregate?.d_double);
    if (Number.isFinite(value) && value > 0) prices.set(toNumber(row?.feed_index), value);
  }

  const sharesBySymbol = new Map<string, Asset>();
  for (const row of shareRows) {
    const asset = parseAsset(row?.asset?.quantity);
    sharesBySymbol.set(asset.symbol, asset);
  }

  const enabledBySymbol = new Map<string, any>();
  for (const row of enabledRows) {
    enabledBySymbol.set(parseSymbol(row?.underlying_symbol?.sym).code, row);
  }

  const rewardsBySymbol = new Map<string, any>();
  for (const row of rewardRows) rewardsBySymbol.set(String(row?.market_symbol ?? ''), row);

  const now = Date.now();
  const markets = new Map<string, MarketState>();
  const byShareSymbol = new Map<string, MarketState>();

  for (const row of marketRows) {
    const underlying = parseSymbol(row?.underlying_symbol?.sym);
    const share = parseSymbol(row?.share_symbol?.sym);
    if (!underlying.code || !share.code) continue;

    const model = readRateModel(row?.variable_interest_model);
    const reserves = parseAsset(row?.total_reserves?.quantity).amount;
    const stableBorrows = parseAsset(row?.total_stable_borrows?.quantity).amount;
    const liquid = cash.get(`${row?.underlying_symbol?.contract}:${underlying.code}`) ?? 0;

    // Accrue the market forward from its last on-chain update. Anyone may call
    // `update`, so busy markets are seconds old and quiet ones can be hours —
    // using the stored index unchanged would quietly under-report a debt on
    // exactly the markets nobody is watching.
    const storedBorrows = parseAsset(row?.total_variable_borrows?.quantity).amount;
    const supplyBase = liquid + storedBorrows + stableBorrows - reserves;
    const utilizationAtAccrual =
      supplyBase > 0 ? (storedBorrows + stableBorrows) / supplyBase : 0;
    const rate = borrowRatePerHalfSecond(model, utilizationAtAccrual);
    const elapsed = halfSecondsSince(row?.variable_accrual_time, now);
    const growth = 1 + rate * elapsed;

    const borrowIndexNow = Number(row?.borrow_index ?? 1) * growth;
    const totalBorrows = storedBorrows * growth;
    const reserveFactor = Number(row?.reserve_factor ?? 0);
    // The interest just accrued is split: the reserve's cut never belongs to
    // suppliers, so it must not appear in the redeemable pot below.
    const accruedReserves = reserves + (totalBorrows - storedBorrows) * reserveFactor;

    const shares = sharesBySymbol.get(share.code);
    const totalShares = shares?.amount ?? 0;
    const redeemable = liquid + totalBorrows + stableBorrows - accruedReserves;
    // A market with no shares has no rate to quote; 1:1 is the protocol's own
    // starting point for an empty market.
    const exchangeRate = totalShares > 0 ? redeemable / totalShares : 1;
    const utilization = redeemable > 0 ? (totalBorrows + stableBorrows) / redeemable : 0;

    const currentRate = borrowRatePerHalfSecond(model, utilization);
    const borrowApyPct = toApyPct(currentRate);
    const supplyApyPct = toApyPct(currentRate * utilization * (1 - reserveFactor));

    const price = prices.get(toNumber(row?.oracle_feed_index)) ?? null;
    const enabled = enabledBySymbol.get(underlying.code);

    // Reward indices, accrued forward the same way. Denominators are raw units
    // on both sides — see the file header for how that was established.
    const rewardCfg = rewardsBySymbol.get(share.code);
    const totalSharesRaw = totalShares * 10 ** share.precision;
    const totalBorrowsRaw = totalBorrows * 10 ** underlying.precision;
    const supplyRewardIndexNow =
      Number(rewardCfg?.supply_index ?? 0) +
      (totalSharesRaw > 0
        ? (toNumber(rewardCfg?.supplier_rewards_per_half_second) / totalSharesRaw) *
          halfSecondsSince(rewardCfg?.supply_time, now)
        : 0);
    const borrowRewardIndexNow =
      Number(rewardCfg?.borrow_index ?? 0) +
      (totalBorrowsRaw > 0
        ? (toNumber(rewardCfg?.borrower_rewards_per_half_second) / totalBorrowsRaw) *
          halfSecondsSince(rewardCfg?.borrow_time, now)
        : 0);

    const state: MarketState = {
      symbol: underlying.code,
      shareSymbol: share.code,
      exchangeRate,
      priceUsd: price,
      collateralFactor: Number(row?.collateral_factor ?? 0),
      utilization,
      supplyApyPct,
      borrowApyPct,
      totalSuppliedUsd: price === null ? null : redeemable * price,
      totalBorrowedUsd: price === null ? null : (totalBorrows + stableBorrows) * price,
      mintEnabled: Boolean(enabled?.mint_enabled),
      borrowEnabled: Boolean(enabled?.borrow_enabled),
      underlyingPrecision: underlying.precision,
      sharePrecision: share.precision,
      borrowIndexNow,
      totalBorrows,
      totalSharesRaw,
      supplyRewardIndexNow,
      borrowRewardIndexNow,
    };

    markets.set(underlying.code, state);
    byShareSymbol.set(share.code, state);
  }

  return { markets, byShareSymbol, terms };
}

/* -------------------------------------------------------------- position --- */

async function readAccountPosition(
  wallet: { walletId: string; label: string; address: string },
  protocol: Protocol
): Promise<ProtonLoanPosition> {
  const account = cleanXprAccount(wallet.address);
  const empty: ProtonLoanPosition = {
    ...wallet,
    account,
    markets: [],
    suppliedUsd: 0,
    borrowedUsd: 0,
    netUsd: 0,
    borrowLimitUsd: 0,
    healthFactor: null,
    borrowUsedPct: null,
    collateralDrops: [],
    rewardsLoan: 0,
    error: null,
  };

  let shareRow: any;
  let borrowRow: any;
  let rewardRow: any;
  try {
    [shareRow, borrowRow, rewardRow] = await Promise.all([
      xprRowByAccount(LENDING_CONTRACT, LENDING_CONTRACT, 'shares', account),
      xprRowByAccount(LENDING_CONTRACT, LENDING_CONTRACT, 'borrows', account),
      xprRowByAccount(LENDING_CONTRACT, LENDING_CONTRACT, 'rewards', account),
    ]);
  } catch (error) {
    return { ...empty, error: (error as Error).message };
  }

  const now = Date.now();

  // Supplied, keyed by underlying symbol. Entering a market writes a zero row,
  // so presence here does not imply a balance — the zeroes fall out at the dust
  // filter rather than being special-cased.
  const supplied = new Map<string, { amount: number; sharesRaw: number }>();
  for (const entry of Array.isArray(shareRow?.tokens) ? shareRow.tokens : []) {
    const market = protocol.byShareSymbol.get(parseSymbol(entry?.key?.sym).code);
    if (!market) continue;
    const sharesRaw = toNumber(entry?.value);
    supplied.set(market.symbol, {
      amount: (sharesRaw / 10 ** market.sharePrecision) * market.exchangeRate,
      sharesRaw,
    });
  }

  const borrowed = new Map<string, { amount: number; raw: number }>();
  for (const entry of Array.isArray(borrowRow?.tokens) ? borrowRow.tokens : []) {
    const market = protocol.markets.get(parseSymbol(entry?.key?.sym).code);
    if (!market) continue;
    const snapshot = entry?.value ?? {};
    const scale = 10 ** market.underlyingPrecision;

    // Variable debt is stored as a principal frozen against the index at the
    // moment of borrowing. The ratio of indices *is* the interest — there is no
    // separate interest field to add, and treating the principal as the balance
    // would under-report every loan older than a day.
    const userIndex = Number(snapshot.variable_interest_index ?? 0);
    const variable =
      userIndex > 0
        ? (toNumber(snapshot.variable_principal) / scale) * (market.borrowIndexNow / userIndex)
        : toNumber(snapshot.variable_principal) / scale;

    // Stable-rate loans are switched off on every market today, but the field
    // exists and a zero here would be a silent hole if that ever changes.
    const stablePrincipal = toNumber(snapshot.stable_principal) / scale;
    const stable =
      stablePrincipal *
      (1 +
        Number(snapshot.stable_rate ?? 0) * halfSecondsSince(snapshot.last_stable_update, now));

    const amount = variable + stable;
    borrowed.set(market.symbol, { amount, raw: amount * scale });
  }

  // LOAN accrued since the account last transacted, on both sides, plus what
  // the chain has already settled into `accrued_amount`.
  let rewardsRaw = 0;
  for (const entry of Array.isArray(rewardRow?.markets) ? rewardRow.markets : []) {
    const market = protocol.byShareSymbol.get(String(entry?.key ?? ''));
    if (!market) continue;
    const snapshot = entry?.value ?? {};
    rewardsRaw += toNumber(snapshot.accrued_amount);

    const sharesRaw = supplied.get(market.symbol)?.sharesRaw ?? 0;
    const supplyDelta = market.supplyRewardIndexNow - Number(snapshot.supplier_index ?? 0);
    if (supplyDelta > 0) rewardsRaw += supplyDelta * sharesRaw;

    const debtRaw = borrowed.get(market.symbol)?.raw ?? 0;
    const borrowDelta = market.borrowRewardIndexNow - Number(snapshot.borrower_index ?? 0);
    if (borrowDelta > 0) rewardsRaw += borrowDelta * debtRaw;
  }

  const rows: ProtonLoanMarketPosition[] = [];
  let suppliedUsd = 0;
  let borrowedUsd = 0;
  let borrowLimitUsd = 0;

  for (const symbol of new Set([...supplied.keys(), ...borrowed.keys()])) {
    const market = protocol.markets.get(symbol);
    if (!market) continue;
    const supply = supplied.get(symbol)?.amount ?? 0;
    const debt = borrowed.get(symbol)?.amount ?? 0;
    const price = market.priceUsd;
    const supplyUsd = price === null ? null : supply * price;
    const debtUsd = price === null ? null : debt * price;

    // Unpriced markets are shown but cannot contribute to a solvency figure. A
    // health factor computed from a subset of the collateral is worse than no
    // health factor, so the omission is surfaced in the UI instead.
    if (supplyUsd !== null) {
      suppliedUsd += supplyUsd;
      borrowLimitUsd += supplyUsd * market.collateralFactor;
    }
    if (debtUsd !== null) borrowedUsd += debtUsd;

    const material = Math.max(supplyUsd ?? 0, debtUsd ?? 0) >= DUST_USD;
    if (!material) continue;

    rows.push({
      symbol,
      shareSymbol: market.shareSymbol,
      supplied: supply,
      borrowed: debt,
      suppliedUsd: supplyUsd,
      borrowedUsd: debtUsd,
      priceUsd: price,
      collateralFactor: market.collateralFactor,
      supplyApyPct: market.supplyApyPct,
      borrowApyPct: market.borrowApyPct,
    });
  }

  rows.sort(
    (a, b) =>
      Math.max(b.suppliedUsd ?? 0, b.borrowedUsd ?? 0) -
      Math.max(a.suppliedUsd ?? 0, a.borrowedUsd ?? 0)
  );

  return {
    ...empty,
    markets: rows,
    suppliedUsd,
    borrowedUsd,
    netUsd: suppliedUsd - borrowedUsd,
    borrowLimitUsd,
    healthFactor: borrowedUsd > 0 ? borrowLimitUsd / borrowedUsd : null,
    borrowUsedPct: borrowLimitUsd > 0 ? (borrowedUsd / borrowLimitUsd) * 100 : null,
    // Derived from the same `rows`/totals printed beside it, so the sentence on
    // the page and the number above it can never disagree.
    collateralDrops: collateralDrops(rows, borrowLimitUsd, borrowedUsd),
    rewardsLoan: rewardsRaw / LOAN_UNITS,
  };
}

/**
 * One account's position, without needing a wallet record for it.
 *
 * The wallet-shaped entry point below is the one the app calls; this is the
 * plain form — useful for checking the arithmetic against a known account, and
 * the seam any future "look up any XPR account" feature would use.
 */
export async function readProtonLoanAccount(account: string): Promise<ProtonLoanPosition> {
  const name = cleanXprAccount(account);
  return readAccountPosition(
    { walletId: '', label: name, address: name },
    await loadProtocol()
  );
}

/* ------------------------------------------------------- net worth rows --- */

/**
 * CoinGecko id for each market's underlying, so a Proton Loan position can be
 * priced by the *same* feed as the rest of the dashboard.
 *
 * Every token here except XPR and XMD is an `xtokens` bridge wrapper, and a
 * wrapper is priced at what it wraps — the precedent is `flare.ts`, which
 * already prices FXRP with `ripple`. This is not a guess: the map was checked
 * against Proton Loan's own oracle, which prices XMT at $0.2088 against
 * CoinGecko's `metal` at $0.2085, XBTC at $63,353 against bitcoin, and so on
 * for every market an account actually holds. Two independent price sources
 * agreeing to three significant figures is the confirmation.
 *
 * XUST and XLUNA are deliberately absent. They wrap the collapsed Terra tokens,
 * several plausible CoinGecko ids exist for each, and those ids differ by orders
 * of magnitude — so a wrong guess would not fail, it would quietly mis-state a
 * balance. A market with no id here is skipped and logged instead. Nothing is
 * ever priced by ticker search: `LOAN` alone would match half a dozen unrelated
 * tokens.
 */
export const UNDERLYING_COIN_IDS: Record<string, string> = {
  XPR: 'proton',
  XMD: 'metal-dollar',
  XMT: 'metal',
  XBTC: 'bitcoin',
  XETH: 'ethereum',
  XLTC: 'litecoin',
  XADA: 'cardano',
  XSOL: 'solana',
  XXLM: 'stellar',
  XXRP: 'ripple',
  XDOGE: 'dogecoin',
  XHBAR: 'hedera-hashgraph',
  XUSDC: 'usd-coin',
  XUSDT: 'tether',
};

/** A debt, in the shape the wallet sync stores. Mirrors `WalletAsset`. */
export interface WalletDebt {
  /** Reconcile key within the wallet. */
  chainAsset: string;
  symbol: string;
  name: string;
  /**
   * Optional, unlike on `WalletAsset`, and the asymmetry is deliberate. An
   * unpriceable *asset* can be left out — the loss is that someone looks poorer
   * than they are, which they will see and query. An unpriceable *debt* cannot
   * be left out, because omitting it makes them look richer, silently. So a debt
   * with no feed is still stored, with a real quantity and no dollar value.
   */
  coinId?: string;
  protocol: string;
  quantity: number;
}

/**
 * Below this a row is a rounding remainder, not a position. Matched to the
 * unit scale rather than to USD because this runs inside a sync that has no
 * prices — one account held exactly 1 raw unit of LDOGE, a millionth of a coin.
 */
const DUST_UNITS = 1e-6;

/**
 * A Proton Loan position, as rows the portfolio can actually add up.
 *
 * **Both sides or neither.** Deposits and debts are returned together and the
 * caller must persist them together, because half of this is worse than none of
 * it: an account that supplied 100k XPR and borrowed 30k XUSDC would, if only
 * the debt landed, show a net worth 130k lower than the truth. The collateral
 * has to arrive with the loan it backs.
 *
 * **No double counting with the XPR balance sweep.** Supplied tokens are held
 * by `lending.loan`, not by the account, so `fetchXprBalances` cannot see them
 * — the same boundary `readFlareDefiAssets` keeps against the EVM sweep. The
 * one token both could plausibly claim is XPR, and a supplied XPR balance is
 * genuinely absent from `get_currency_balance`.
 *
 * Deposits are valued at what the shares **redeem** for, not at the share
 * count: `LXPR` trades above XPR and the gap is the accrued supply yield.
 *
 * Returns empty on failure rather than throwing. This runs inside wallet sync,
 * and a lending read that times out must not make an XPR wallet look
 * unreadable when its plain balances came back fine.
 */
export async function readProtonLoanWalletRows(
  account: string
): Promise<{ assets: WalletAsset[]; debts: WalletDebt[] }> {
  let position: ProtonLoanPosition;
  try {
    position = await readProtonLoanAccount(account);
  } catch (error) {
    console.warn('[protonLoan] position read failed', (error as Error).message);
    return { assets: [], debts: [] };
  }
  if (position.error) {
    console.warn('[protonLoan] position read failed', position.error);
    return { assets: [], debts: [] };
  }

  const assets: WalletAsset[] = [];
  const debts: WalletDebt[] = [];

  for (const market of position.markets) {
    const coinId = UNDERLYING_COIN_IDS[market.symbol];
    if (!coinId) {
      // Loud, because this is the one way a balance can go missing here — and
      // it only happens if Proton Loan lists a market this map hasn't been
      // taught yet.
      console.warn(`[protonLoan] no price feed mapped for ${market.symbol} — position omitted`);
      continue;
    }

    if (market.supplied > DUST_UNITS) {
      assets.push({
        chainAsset: `protonloan:${market.symbol}`,
        symbol: market.symbol,
        // Says where it is, not what it is — `groupHoldings` reads names of
        // this shape as position descriptions and keeps the asset's own name.
        name: `${market.symbol} supplied to Proton Loan`,
        coinId,
        quantity: market.supplied,
      });
    }

    if (market.borrowed > DUST_UNITS) {
      debts.push({
        chainAsset: `protonloan:${market.symbol}`,
        symbol: market.symbol,
        name: `${market.symbol} borrowed from Proton Loan`,
        coinId,
        protocol: 'Proton Loan',
        quantity: market.borrowed,
      });
    }
  }

  /*
   * Pending LOAN rewards, as of slice 73 — and the reasoning that used to sit
   * here is worth keeping, because it is what changed and what didn't.
   *
   * Slices 31 and 33 refused to emit this row at all. LOAN has no CoinGecko
   * listing, and the only price on offer then would have come from a ticker
   * search matching half a dozen unrelated tokens — "a confidently wrong
   * five-figure valuation is a much worse outcome than a row that isn't there."
   * That is still true, and nothing here searches a ticker.
   *
   * What changed is that the price is now **measured**: `proton.swaps` has
   * exactly one pool containing LOAN, it runs a constant-product curve, and its
   * reserve ratio is a real quote anyone can check. See `metalXPrice.ts` for the
   * pool, the two contract checks, and the two depth guards.
   *
   * Emitted as **LOAN** since slice 97. Between 73 and then it was converted to
   * its XPR equivalent, because a synced row could only be valued through a
   * CoinGecko id and LOAN has none — so pending LOAN reached the portfolio as
   * some number of XPR, right in dollars and wrong about what was owed. A row can
   * now carry its own measured price (`WalletAsset.unitPrice`), so the quantity is
   * LOAN and the price is the pool mid. Same change as locked LOAN in
   * `loanStaking.ts`, and the two are guarded on their own sizes — they are
   * separately claimable, and together they are still a rounding error against a
   * 3.59B LOAN reserve.
   *
   * No double count with anything. Pending rewards are held by nobody: they are
   * an accrual the chain has not yet written into a balance, so no sweep and no
   * other reader can see them. And when the price guard refuses the row now
   * *stays*, unvalued: the pending quantity is read off the contract and is true
   * whatever the pool is doing, where the XPR figure it used to carry had no
   * meaning at all without a price.
   */
  if (position.rewardsLoan > DUST_UNITS) {
    const { usd, reason } = await measuredUsdPrice(
      LOAN_SYMBOL,
      LOAN_CONTRACT,
      position.rewardsLoan
    );
    if (usd === null) {
      console.warn(`[protonLoan] ${position.rewardsLoan} pending LOAN left unvalued: ${reason}`);
    }
    assets.push({
      chainAsset: 'protonloan:rewards',
      symbol: LOAN_SYMBOL,
      // Reads as a position description, which is how `groupHoldings` treats
      // names of this shape — the asset keeps its own name in the group.
      name: 'LOAN rewards from Metal X Lending',
      quantity: position.rewardsLoan,
      ...(usd === null ? {} : { unitPrice: usd }),
    });
  }

  return { assets, debts };
}

/* ----------------------------------------------------------------- entry --- */

/**
 * Every XPR account this owner has connected, and what it is doing on Proton
 * Loan.
 *
 * Read fresh on every call, like the Flare page: a health factor served from a
 * cache is a health factor from before the price moved, which is precisely the
 * moment it stops being decoration.
 */
export async function readXprDefi(owner: Owner): Promise<XprDefiOverview> {
  const wallets = await dbWallets.fetch({ ...owner.filter, chain: 'xpr' }, { limit: 20 });

  /*
   * Staking and farms run alongside rather than after. Each reads a different
   * contract (`eosio`, `yield.farms`) for a different purpose, and none needs
   * another's answer — so a slow lending read should not also delay them.
   * Neither reader throws; their failures arrive as data.
   */
  const [protocol, quotes, staking, farms, loanStaking, snipverse, orders, loan] = await Promise.all([
    loadProtocol(),
    fetchCryptoQuotes([{ symbol: 'XPR', feedId: 'proton' }]),
    readXprStaking(owner),
    readXprFarms(owner),
    // `lock.token`, a fourth contract with a fourth purpose. Never throws.
    readLoanStaking(owner),
    // `snipcoins` and `snipstke`, a fifth. Never throws either.
    readSnipverse(owner),
    /*
     * `dex`, a sixth. The wallets are already in hand, so this reader takes them
     * rather than fetching them again — and it reads the markets table and the
     * price feed once for all of them. Never throws; a failure arrives as
     * `error` on the account it belongs to.
     */
    readMetalXOrders(
      wallets.map((wallet) => ({
        walletId: wallet._id.toString(),
        label: wallet.label,
        address: wallet.address,
      }))
    ),
    // Never throws — a missing LOAN price costs the rewards column its dollars,
    // not the page its contents.
    readLoanPrice(),
  ]);
  const quote = quotes.quotes.get(cryptoQuoteKey({ symbol: 'XPR', feedId: 'proton' }));
  const xprPriceUsd = quote?.price ?? null;

  /*
   * LOAN in dollars is the pool ratio times Hawkfolio's *own* XPR quote, not the
   * lending oracle's — deliberately, and it is the one figure on this page that
   * does not come from the oracle. The reason is that this number is also inside
   * the dashboard's net worth (the sync converts rewards to XPR at the same
   * ratio), so it has to agree with the dashboard rather than with the oracle.
   */
  const usdPerLoan =
    loan.xprPerLoan !== null && xprPriceUsd !== null ? loan.xprPerLoan * xprPriceUsd : null;

  const positions = await Promise.all(
    wallets.map((wallet) =>
      readAccountPosition(
        {
          walletId: wallet._id.toString(),
          label: wallet.label,
          address: wallet.address,
        },
        protocol
      )
    )
  );

  /*
   * The form split, from the readers already resolved above — no extra requests,
   * and no second opinion about any number on this page. Pending LOAN is summed
   * across accounts and converted once, because the pool depth guard applies to
   * the amount actually being valued, not to each slice of it.
   */
  const pendingRewardLoan = positions.reduce(
    (total, position) => total + (position.error ? 0 : position.rewardsLoan),
    0
  );
  const forms = xprFormSplit({
    staking,
    loanPositions: positions,
    farms,
    loanStaking,
    snipverse,
    pendingRewardLoan,
    pendingRewardXpr: pendingRewardLoan > 0 ? loanToXpr(pendingRewardLoan, loan) : 0,
    xprPriceUsd,
  });

  /*
   * Today's point, recorded before the page is returned so its own "today" is in
   * its own history on first load. Two assets rather than one:
   *
   *  - XPR the owner directly holds, net of what is borrowed. `borrowedXpr` sits
   *    *inside* `liquid` because it is spendable, and it is owed back — recording
   *    the gross figure would report taking out a loan as growth.
   *  - XPR the readers *converted* into, from farm LP and from LOAN. Those move
   *    with a second price, so a shift in the conversion ratio is not "more
   *    tokens"; keeping it in its own row means the growth split says which of
   *    the two happened instead of attributing one to the other.
   *
   * Null when the split is incomplete, which is exactly when `totalXpr` is
   * withheld: a day missing one form would later be indistinguishable from a day
   * that form was closed.
   */
  const history = await recordAndReadDefiHistory(
    owner,
    'xpr',
    forms.totalXpr === null
      ? null
      : [
          {
            symbol: 'XPR',
            quantity: round6(
              forms.forms.reduce((sum, form) => sum + (form.derived ? 0 : form.xpr), 0) -
                forms.borrowedXpr
            ),
            priceUsd: xprPriceUsd,
          },
          {
            symbol: 'Converted XPR',
            quantity: round6(
              forms.forms.reduce((sum, form) => sum + (form.derived ? form.xpr : 0), 0)
            ),
            priceUsd: xprPriceUsd,
            /*
             * Flagged, because this row is the only one in the app whose
             * quantity moves without a token moving: `DERIVED_FORMS` are
             * converted into XPR through a measured pool ratio, so a swing in
             * that ratio changes the figure by thousands overnight. The value
             * series wants it — the position genuinely is worth that. The
             * accrual forecast must not have it, or it would publish ratio
             * drift as yield. See `computeAccrualForecast`.
             */
            derived: true,
          },
        ]
  );

  const markets = [...protocol.markets.values()]
    .map(
      ({
        symbol,
        shareSymbol,
        exchangeRate,
        priceUsd,
        collateralFactor,
        utilization,
        supplyApyPct,
        borrowApyPct,
        totalSuppliedUsd,
        totalBorrowedUsd,
        mintEnabled,
        borrowEnabled,
      }): ProtonLoanMarket => ({
        symbol,
        shareSymbol,
        exchangeRate,
        priceUsd,
        collateralFactor,
        utilization,
        supplyApyPct,
        borrowApyPct,
        totalSuppliedUsd,
        totalBorrowedUsd,
        mintEnabled,
        borrowEnabled,
      })
    )
    .sort((a, b) => (b.totalSuppliedUsd ?? 0) - (a.totalSuppliedUsd ?? 0));

  return {
    positions,
    forms,
    staking,
    farms,
    loanStaking,
    snipverse,
    orders,
    liquidationTerms: protocol.terms,
    markets,
    xprPriceUsd,
    xprChange24hPct: quote?.change24hPct ?? null,
    priceSource: "Proton Loan's own on-chain oracle",
    countedInNetWorth: true,
    loanTokenPriced: usdPerLoan !== null,
    history,
    loanPrice: {
      xprPerLoan: loan.xprPerLoan,
      usdPerLoan,
      pool: loan.pool,
      loanReserve: loan.loanReserve,
      // A pool that read fine but an XPR quote that didn't is still a reason
      // there is no dollar figure, and the page should be able to say so.
      reason:
        loan.reason ??
        (usdPerLoan === null ? 'No XPR quote available to convert the pool price.' : null),
    },
    readAt: new Date().toISOString(),
  };
}
