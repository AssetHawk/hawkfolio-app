/**
 * SNIPS on Snipverse — the `snipcoins` token and the `snipstke` contract.
 *
 * ## There are two staking contracts, and only one of them is real
 *
 * The first version of this file read `snipstake`. That was wrong, and it made
 * a staker's whole position vanish. `snipstake` is the retired v1: it still has
 * an `accounts` table full of stale rows (with *negative* reward balances on 62
 * of 400 sampled accounts, which should have been the tell), but it custodies
 * 254,786 SNIPS in total. The live contract is **`snipstke`** — eight letters,
 * no `a` — and it custodies 36,918,545,869 SNIPS. Nothing here reads v1: a
 * stranded remnant is not a position, and reading both would invite summing
 * them.
 *
 * ## The shape (measured, `proton.eosusa.io`, Aug 2026)
 *
 * - Token: `snipcoins`, symbol `SNIPS`, 4 decimals, supply 100,000,000,000.
 *   A wallet balance is `snipcoins`/`accounts` scoped to the account name.
 * - `snipstke`/`accounts` (scope `snipstke`, key `account`) holds
 *   `{ account, lockedStake, totalStaked, level, lastRestake }`. The amounts are
 *   bare `uint64` in the token's smallest unit — no symbol attached — so they
 *   are divided by 10^4 here rather than parsed as an asset.
 * - `snipstke`/`stakes` is scoped **per account** and, unlike v1's, is current
 *   state rather than an event log: one row per stake, carrying `amount`,
 *   `reward`, `lockedTill`, `lockingPeriod` and `multiplier`.
 * - `snipstke`/`config` is a numbered history; the live row is the highest key.
 *   `snipstke`/`apy` is a schedule of `{ start, end, percent }` whose open row
 *   (`end === 0`) is the rate in force.
 *
 * ## Locked is a slice of staked, not a second pot
 *
 * Each stake row carries its own `lockedTill`. The account row's `lockedStake`
 * looks like the answer and is not: on `frostic` it equals `totalStaked` while
 * several of those stakes unlocked weeks ago. So the locked figure here is
 * computed from the stake rows against the clock, and clamped to the total it
 * is part of. Adding the two would count the same tokens twice.
 *
 * ## Price
 *
 * SNIPS has no CoinGecko listing (searched, none by that ticker). What it has is
 * a single constant-product pool on `proton.swaps` — `SNIPS<>XPR`, amplifier 0,
 * roughly 61.3M XPR deep — which clears the depth guard in `metalXPrice.ts`
 * comfortably. So SNIPS is priced exactly as LOAN is: the pool's reserve ratio,
 * multiplied by Hawkfolio's own XPR quote, with the same size guard refusing to
 * quote an amount large enough to move the pool it is being quoted against.
 *
 * Since slice 95 the holding rows carry **SNIPS quantities at that USD price**
 * rather than an XPR-equivalent quantity. Same two measured factors, combined in
 * the other order, and the portfolio now says what is actually held. See
 * `readSnipverseWalletRows`.
 *
 * ## Two kinds of unclaimed, and only one is readable
 *
 * **Staking rewards** are readable, with a caveat. `stakes.reward` is settled
 * lazily — the contract only recomputes a stake when the account touches it —
 * so on most rows it reads zero not because nothing accrued but because nothing
 * has forced the sum. It is reported with `updatedAt` beside it and never
 * counted in net worth, the same line XPR's other pending rewards keep.
 *
 * **Platform earnings** — what Snipverse pays for posting — are not on chain at
 * all. They are paid by `snipsrewards`, which holds a 29.7M SNIPS float and has
 * **no tables**: its whole ABI is one `withdraw` action. The per-user balance
 * lives in Snipverse's own systems and only touches the chain at withdrawal,
 * where it arrives as an ordinary transfer and is picked up by the liquid
 * balance below. There is nothing honest to show, and the page says so rather
 * than leaving a blank to be misread as zero.
 *
 * ## No double count
 *
 * Staked SNIPS is held by `snipstke`, invisible to `fetchXprBalances`. Liquid
 * SNIPS is in the wallet, but the XPR sweep only ever emits an `XPR` row — every
 * other token it finds goes into `unknownTokens`, the "not imported yet" count.
 * So when this reader emits a liquid row, `wallets.ts` takes one off that count,
 * because the statement it makes about the wallet has stopped being true.
 */

import {
  cleanXprAccount,
  xprRowByAccount,
  xprTableRows,
  type WalletAsset,
} from './chains';
import {
  poolUsdPrice,
  readXprPoolPrices,
  tokenToXpr,
  xprPoolPrice,
  type XprPoolPrice,
} from './metalXPrice';
import { cryptoQuoteKey, fetchCryptoQuotes } from './prices';
import { dbWallets } from './db';
import type { Owner } from './owner';
import { recordAndReadPoolPrice } from './poolPriceHistory';
import type {
  SnipverseAccount,
  SnipverseOverview,
  SnipversePrice,
} from '../../shared/portfolio';

/** The SNIPS token contract. */
export const SNIPS_CONTRACT = 'snipcoins';
export const SNIPS_SYMBOL = 'SNIPS';
/**
 * The live staking contract. Not `snipstake` — see the header. The name is one
 * letter away from a retired contract that answers every query with stale data
 * instead of an error, so it is defined once here and never spelled inline.
 */
export const SNIPSTAKE_CONTRACT = 'snipstke';

/** SNIPS has 4 decimals, and `snipstke` stores bare smallest units. */
const SNIPS_PRECISION = 1e4;

/** Below this a holding is a rounding remainder rather than a position. */
const DUST_UNITS = 1e-6;

const MS_PER_DAY = 86_400_000;

const XPR_REF = { symbol: 'XPR', feedId: 'proton' };

/** A stake row can carry more locks than one page needs; this is a ceiling. */
const MAX_STAKE_ROWS = 200;

/* ----------------------------------------------------------- primitives --- */

/** `'12000.0000 SNIPS'` → 12000, but only when the symbol really is SNIPS. */
export function parseSnips(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const [amount, symbol] = value.trim().split(/\s+/);
  const parsed = Number(amount);
  if (!Number.isFinite(parsed) || symbol !== SNIPS_SYMBOL) return null;
  return parsed;
}

function toNumber(value: unknown): number {
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : 0;
}

/**
 * A bare `uint64` from `snipstke` as SNIPS.
 *
 * Arrives as a string once it exceeds 2^32 and as a number below that, which is
 * why nothing here compares the raw field. Negatives are impossible in an
 * unsigned field and are floored rather than trusted.
 */
function snipsUnits(value: unknown): number {
  return Math.max(toNumber(value), 0) / SNIPS_PRECISION;
}

/* ---------------------------------------------------------------- config --- */

export interface SnipverseConfig {
  aprPct: number | null;
  minStakeDays: number | null;
  maxMultiplier: number | null;
  suspended: boolean;
}

/**
 * The live staking parameters.
 *
 * `config` is a numbered history — eleven rows and counting, each a snapshot of
 * the whole configuration at the time it was set — so the live one is simply the
 * highest key. That is a property of how the contract writes the table, not a
 * hard-coded row id.
 *
 * The lock terms come from `lockingPeriods`, where the zero-multiplier entry is
 * the "no lock" option rather than a term; `minStakeDays` is the shortest term
 * that actually earns a multiplier.
 */
export function configFromRows(rows: any[], apyRows: any[] = []): SnipverseConfig | null {
  if (rows.length === 0) return null;

  const row = rows.reduce((best, r) => (toNumber(r?.key) >= toNumber(best?.key) ? r : best));
  const config = row?.config ?? {};

  const earning = (Array.isArray(config.lockingPeriods) ? config.lockingPeriods : [])
    .map((p: any) => ({ days: toNumber(p?.duration) / MS_PER_DAY, mult: toNumber(p?.multiplier) }))
    .filter((p: { days: number; mult: number }) => p.days > 0 && p.mult > 0);

  // The open-ended row is the rate in force; a schedule with no open row has
  // expired, and an expired rate is not a current one.
  const live = apyRows.find((r) => toNumber(r?.end) === 0);
  const apy = toNumber(live?.percent);

  return {
    aprPct: apy > 0 ? apy : null,
    minStakeDays: earning.length
      ? Math.min(...earning.map((p: { days: number }) => p.days))
      : null,
    maxMultiplier: earning.length
      ? Math.max(...earning.map((p: { mult: number }) => p.mult))
      : null,
    suspended: Boolean(toNumber(config.isPaused)),
  };
}

/* --------------------------------------------------------------- staking --- */

export interface SnipsStake {
  staked: number;
  locked: number;
  nextUnlockAt: string | null;
  unlockedSince: string | null;
  stakeCount: number;
  rewards: number;
  updatedAt: string | null;
  level: number | null;
}

/** An account with no row has never staked — a real answer, not a failure. */
const NO_STAKE: SnipsStake = {
  staked: 0,
  locked: 0,
  nextUnlockAt: null,
  unlockedSince: null,
  stakeCount: 0,
  rewards: 0,
  updatedAt: null,
  level: null,
};

/**
 * One account's stake, from its account row and its own `stakes` scope.
 *
 * Split from the fetch so tests can drive it with fixture rows in the on-chain shape. `now` is
 * a parameter because "locked" is a statement about the clock, and a test that
 * cannot fix the clock can only assert on rows that never unlock.
 */
export function stakeFromRows(
  account: any,
  stakes: any[],
  now = Date.now(),
): SnipsStake {
  const rows = Array.isArray(stakes) ? stakes : [];
  if (!account && rows.length === 0) return NO_STAKE;

  // `totalStaked` is the contract's own sum and wins where both exist; the row
  // sum is the fallback for the window where an account row has not been
  // written yet, so a real stake never renders as zero.
  const rowTotal = rows.reduce((sum, r) => sum + snipsUnits(r?.amount), 0);
  const staked = account ? snipsUnits(account.totalStaked) : rowTotal;

  let locked = 0;
  let nextUnlock = Infinity;
  let freedSince = Infinity;
  let rewards = 0;
  let updated = 0;
  for (const row of rows) {
    const until = toNumber(row?.lockedTill);
    if (until > now) {
      locked += snipsUnits(row?.amount);
      nextUnlock = Math.min(nextUnlock, until);
    } else if (until > 0 && snipsUnits(row?.amount) > DUST_UNITS) {
      // A term that has ended. A stake that was never locked has no onset, so
      // it is excluded rather than dated from the epoch.
      freedSince = Math.min(freedSince, until);
    }
    rewards += snipsUnits(row?.reward);
    updated = Math.max(updated, toNumber(row?.lastUpdate));
  }

  const level = account ? Math.trunc(toNumber(account.level)) : 0;

  return {
    staked: staked > DUST_UNITS ? staked : 0,
    // Clamped to the stake it is a part of: a lock over more tokens than are
    // staked is not a thing that can be true, so the smaller is the fact.
    locked: Math.min(locked, Math.max(staked, 0)),
    nextUnlockAt: Number.isFinite(nextUnlock) ? new Date(nextUnlock).toISOString() : null,
    unlockedSince: Number.isFinite(freedSince) ? new Date(freedSince).toISOString() : null,
    stakeCount: rows.length,
    rewards,
    updatedAt: updated > 0 ? new Date(updated).toISOString() : null,
    level: level > 0 ? level : null,
  };
}

/* ------------------------------------------------------------ chain reads --- */

/** Liquid SNIPS in one wallet. Throws — the caller decides what a failure means. */
async function readLiquid(account: string): Promise<number> {
  const rows = await xprTableRows(SNIPS_CONTRACT, account, 'accounts', 10);
  for (const row of rows) {
    const amount = parseSnips(row?.balance);
    if (amount !== null) return amount;
  }
  return 0;
}

async function readStake(account: string): Promise<SnipsStake> {
  const [row, stakes] = await Promise.all([
    xprRowByAccount(SNIPSTAKE_CONTRACT, SNIPSTAKE_CONTRACT, 'accounts', account, 'account'),
    xprTableRows(SNIPSTAKE_CONTRACT, account, 'stakes', MAX_STAKE_ROWS),
  ]);
  return stakeFromRows(row, stakes);
}

/** Both halves of one account's SNIPS, as one read. */
export async function readSnipsHoldings(
  account: string,
): Promise<{ liquid: number; stake: SnipsStake }> {
  const [liquid, stake] = await Promise.all([readLiquid(account), readStake(account)]);
  return { liquid, stake };
}

/* ----------------------------------------------------------------- price --- */

function priceFrom(pool: XprPoolPrice | undefined, xprPriceUsd: number | null): SnipversePrice {
  if (!pool) {
    return {
      xprPerSnips: null,
      usdPerSnips: null,
      pool: `${SNIPS_SYMBOL}<>XPR`,
      reason: 'No Metal X pool quotes SNIPS against XPR right now.',
    };
  }
  return {
    xprPerSnips: pool.xprPerToken,
    usdPerSnips:
      pool.xprPerToken !== null && xprPriceUsd !== null ? pool.xprPerToken * xprPriceUsd : null,
    pool: pool.pool,
    reason: pool.reason,
  };
}

/**
 * The XPR equivalent of one account's SNIPS, guarded as a whole.
 *
 * The size guard is applied to liquid **plus** staked before either is converted,
 * because the pool cannot absorb a position piecemeal any more than it can
 * absorb it at once. Splitting first would let a holding twice the safe size
 * through as two halves that each look fine.
 */
export function snipsToXpr(
  liquid: number,
  staked: number,
  pool: XprPoolPrice | undefined,
): number | null {
  const total = liquid + staked;
  if (!(total > DUST_UNITS)) return 0;
  return tokenToXpr(total, pool);
}

/* ----------------------------------------------------------------- entry --- */

async function readAccount(
  wallet: { walletId: string; label: string; address: string },
  pool: XprPoolPrice | undefined,
  xprPriceUsd: number | null,
): Promise<SnipverseAccount> {
  const account = cleanXprAccount(wallet.address);
  const base = { walletId: wallet.walletId, label: wallet.label, account };

  let liquid: number;
  let stake: SnipsStake;
  try {
    ({ liquid, stake } = await readSnipsHoldings(account));
  } catch (error) {
    // A holding of unknown size must not render as a holding of zero.
    return {
      ...base,
      liquid: 0,
      ...NO_STAKE,
      xprEquivalent: null,
      valueUsd: null,
      error: (error as Error).message,
    };
  }

  const xprEquivalent = snipsToXpr(liquid, stake.staked, pool);

  return {
    ...base,
    liquid,
    ...stake,
    xprEquivalent,
    valueUsd:
      xprEquivalent !== null && xprPriceUsd !== null ? xprEquivalent * xprPriceUsd : null,
    error: null,
  };
}

/**
 * SNIPS for every connected XPR account.
 *
 * Never throws. This is one section of a page whose other sections render
 * perfectly well without it.
 */
export async function readSnipverse(owner: Owner): Promise<SnipverseOverview> {
  const empty = (error: string | null): SnipverseOverview => ({
    accounts: [],
    aprPct: null,
    minStakeDays: null,
    maxMultiplier: null,
    suspended: false,
    price: priceFrom(undefined, null),
    priceHistory: [],
    countedInNetWorth: true,
    error,
  });

  const wallets = await dbWallets.fetch({ ...owner.filter, chain: 'xpr' }, { limit: 20 });
  if (wallets.length === 0) return empty(null);

  let config: SnipverseConfig | null = null;
  let pool: XprPoolPrice | undefined;
  let xprPriceUsd: number | null = null;
  try {
    const [configRows, apyRows, prices, quotes] = await Promise.all([
      xprTableRows(SNIPSTAKE_CONTRACT, SNIPSTAKE_CONTRACT, 'config', 50),
      xprTableRows(SNIPSTAKE_CONTRACT, SNIPSTAKE_CONTRACT, 'apy', 50),
      // Never throws — a missing price costs this section its USD column, not
      // its contents. The quantities are the substance.
      readXprPoolPrices(),
      fetchCryptoQuotes([XPR_REF]).catch(() => null),
    ]);
    config = configFromRows(configRows, apyRows);
    pool = xprPoolPrice(prices, SNIPS_SYMBOL, SNIPS_CONTRACT);
    xprPriceUsd = quotes?.quotes.get(cryptoQuoteKey(XPR_REF))?.price ?? null;
  } catch (error) {
    return empty((error as Error).message);
  }

  const price = priceFrom(pool, xprPriceUsd);

  const [accounts, priceHistory] = await Promise.all([
    Promise.all(
      wallets.map((wallet) =>
        readAccount(
          { walletId: wallet._id.toString(), label: wallet.label, address: wallet.address },
          pool,
          xprPriceUsd,
        ),
      ),
    ),
    /* Recorded here rather than in a cron because a pool ratio can only be read
       at the current block: whatever is not written down while it is true is
       gone. The rows are global — a price is a fact about the market, not about
       this owner — so any reader advances the one series. */
    recordAndReadPoolPrice(SNIPS_SYMBOL, price.pool, price.xprPerSnips, xprPriceUsd),
  ]);

  return {
    // An account with no SNIPS at all is not a Snipverse user, and a row of
    // zeroes says less than no row: the section simply does not mention them.
    accounts: accounts.filter(
      (a) => a.error || a.liquid > DUST_UNITS || a.staked > DUST_UNITS || a.rewards > DUST_UNITS,
    ),
    aprPct: config?.aprPct ?? null,
    minStakeDays: config?.minStakeDays ?? null,
    maxMultiplier: config?.maxMultiplier ?? null,
    suspended: config?.suspended ?? false,
    price,
    priceHistory,
    countedInNetWorth: true,
    error: null,
  };
}

/**
 * SNIPS as wallet-sync rows, so it lands in net worth like anything else.
 *
 * Two rows, not one: liquid and staked SNIPS are the same token in materially
 * different places — one is spendable today, the other is inside a contract
 * behind a lock term — and the holdings list is the view where that distinction
 * is worth a line of its own.
 *
 * **Emitted as SNIPS, priced in dollars.** Until slice 95 these were emitted as
 * their *XPR equivalent*, because `syncWallet` could only write a CoinGecko feed
 * id and SNIPS has none — so 34M SNIPS appeared in the portfolio as some number
 * of XPR, correct in dollars and wrong about what was held. A row can now carry
 * its own measured price (`WalletAsset.unitPrice`), so the quantity is the
 * token's own and the price is the pool mid in USD. Same two measured factors as
 * before, combined in the other order.
 *
 * The size guard still applies to liquid **plus** staked, for the reason
 * `snipsToXpr` gives: the pool cannot absorb a position piecemeal any more than
 * at once, and pricing each half alone would let a holding twice the safe size
 * through as two halves that each look fine. The guarded unit price is then
 * shared by both rows.
 *
 * **An unpriceable position keeps its rows.** It used to return nothing at all,
 * on the grounds that an XPR-denominated *quantity* with no price had no honest
 * shape — the number itself was the conversion. That no longer applies: the
 * quantity is now SNIPS read off the chain, true whatever the pool is doing, so
 * withholding it would delete a real holding to avoid admitting an unknown
 * price. The value shows as unavailable and the log names the amount.
 *
 * Rewards are not here. See the header.
 *
 * Returns empty on failure rather than throwing — a Snipverse read that times
 * out must not make an XPR wallet look unreadable when its balances came back.
 */
export async function readSnipverseWalletRows(address: string): Promise<WalletAsset[]> {
  const account = cleanXprAccount(address);

  let liquid: number;
  let stake: SnipsStake;
  let pool: XprPoolPrice | undefined;
  let xprUsd: number | null = null;
  try {
    // Only the holdings read must succeed. Both price inputs are shared
    // sixty-second caches that other readers on this sync ask for anyway, and
    // either one failing costs the value, not the position.
    const [holdings, prices, quotes] = await Promise.all([
      readSnipsHoldings(account),
      readXprPoolPrices(),
      fetchCryptoQuotes([XPR_REF]).catch(() => null),
    ]);
    ({ liquid, stake } = holdings);
    pool = xprPoolPrice(prices, SNIPS_SYMBOL, SNIPS_CONTRACT);
    xprUsd = quotes?.quotes.get(cryptoQuoteKey(XPR_REF))?.price ?? null;
  } catch (error) {
    console.warn('[snipverse] SNIPS read failed', (error as Error).message);
    return [];
  }

  const total = liquid + stake.staked;
  if (!(total > DUST_UNITS)) return [];

  const { usd, reason } = poolUsdPrice(SNIPS_SYMBOL, total, pool, xprUsd);
  if (usd === null) {
    // Loud, and it names the amount: a holding showing a dash where it showed a
    // dollar figure last sync wants an explanation a maintainer can find.
    console.warn(`[snipverse] ${total} SNIPS left unvalued: ${reason}`);
  }

  const rows: WalletAsset[] = [];
  const push = (chainAsset: string, name: string, amount: number) => {
    if (!(amount > DUST_UNITS)) return;
    rows.push({
      chainAsset,
      symbol: SNIPS_SYMBOL,
      name,
      quantity: amount,
      ...(usd === null ? {} : { unitPrice: usd }),
    });
  };

  push('snipverse:liquid', 'SNIPS held on Snipverse', liquid);
  push('snipverse:staked', 'SNIPS staked on Snipverse', stake.staked);

  return rows;
}

/** True when `readSnipverseWalletRows` emitted the liquid half. */
export function hasLiquidSnipsRow(rows: WalletAsset[]): boolean {
  return rows.some((row) => row.chainAsset === 'snipverse:liquid');
}
