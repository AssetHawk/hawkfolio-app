/**
 * LOAN staking on XPR Network — `lock.token`, the contract behind sLOAN.
 *
 * Slice 74. The user's brief: *"Read sLOAN / LOAN staking — locked amount,
 * unlock/term, multiplier, accrued LOAN, voting relevance if cheap. Mirror the
 * care used for XPR staking and Flare form splits."*
 *
 * ## Finding the contract
 *
 * Worth writing down, because guessing would not have got here. `yield.farms`
 * lists a farm staking `SLOAN @ locked.token`, so `locked.token` looked like the
 * staking contract — but its ABI is a bare `eosio.token` clone (tables
 * `accounts` and `stat`, actions create/issue/transfer/retire) with no notion of
 * a lock at all. Its `stat` row names the issuer: **`lock.token`**. That is the
 * staking contract, and it has exactly the two tables this needs.
 *
 * ## The shape (measured, `proton.eosusa.io`, Aug 2026)
 *
 * - `programs` — one row. index 0, `LOAN@loan.token` → `SLOAN@locked.token`,
 *   `minDuration 604800` (7 days), `maxDuration 126227808` (4 years),
 *   `minMultiplier 1.0`, `maxMultiplier 4.0`, staking and unstaking enabled.
 * - `stakes` — one row per **tranche**, not per account:
 *   `{ index, programsIndex, account, stakedQuantity: extended_asset,
 *      programQuantity: extended_asset, stakedFrom, stakedTo }`.
 *   Secondary index 2 is the account name, so a per-account read is bounded —
 *   see `xprRowsByAccountIndex`.
 *
 * Tranches are kept separate all the way to the page. Two locks of the same size
 * can carry a 4× and a 1.1× weight and unlock four years apart; a single "staked
 * LOAN" number would hide both facts, and one of them is that money is already
 * withdrawable.
 *
 * ## The multiplier is measured, not modelled
 *
 * `sloan / loan` per tranche, from the two quantities the contract itself stored.
 * The program's stated range is read alongside only so the page can say what the
 * bounds are — nothing here interpolates a multiplier from a duration, because
 * that would be this app's arithmetic presented as the chain's fact.
 *
 * ## Accrued LOAN is deliberately not read here
 *
 * The brief asks for it, and it is already on the page twice over, from the two
 * places that actually hold it: `lending.loan`'s reward indices (supply/borrow
 * rewards, see `protonLoan.ts`) and `yield.farms`' SLOAN farm (staking rewards,
 * see `metalXFarms.ts`). `lock.token` has no reward table of its own — locking
 * mints SLOAN, and SLOAN is what earns, elsewhere. Adding a third accrual figure
 * here would either duplicate the farm's or invent one.
 *
 * ## No double count
 *
 * Locked LOAN is held by `lock.token`, so `fetchXprBalances` cannot see it — the
 * same boundary `readFlareDefiAssets` keeps against the EVM sweep. And the SLOAN
 * minted against it stays **unvalued** in `metalXFarms.ts` (no pool quotes SLOAN,
 * so `decomposePool` returns null): SLOAN is a receipt for the LOAN valued here,
 * and pricing both would count the same tokens twice. If SLOAN ever becomes
 * priceable, this is the comment that has to be revisited.
 */

import { cleanXprAccount, xprRowsByAccountIndex, xprTableRows } from './chains';
import {
  LOAN_CONTRACT,
  LOAN_SYMBOL,
  loanToXpr,
  measuredUsdPrice,
  readLoanPrice,
  type LoanPrice,
} from './metalXPrice';
import { cryptoQuoteKey, fetchCryptoQuotes } from './prices';
import { dbWallets } from './db';
import type { Owner } from './owner';
import type {
  LoanLock,
  LoanStakingOverview,
  LoanStakingPosition,
  LoanStakingProgram,
} from '../../shared/portfolio';
import type { WalletAsset } from './chains';

/** The lock contract. Found via `locked.token`'s issuer, not by guessing. */
export const LOCK_CONTRACT = 'lock.token';

/** Below this a tranche is a rounding remainder rather than a position. */
const DUST_UNITS = 1e-6;

const SECONDS_PER_DAY = 86_400;

/* ----------------------------------------------------------- primitives --- */

/** `'500000.0000 LOAN'` → 500000. Returns null on anything unexpected. */
function parseQuantity(value: unknown): { amount: number; symbol: string } | null {
  if (typeof value !== 'string') return null;
  const [amount, symbol] = value.trim().split(/\s+/);
  const parsed = Number(amount);
  if (!Number.isFinite(parsed) || !symbol) return null;
  return { amount: parsed, symbol };
}

function toNumber(value: unknown): number {
  const parsed = typeof value === 'string' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : 0;
}

/* -------------------------------------------------------------- program --- */

/**
 * The one program on the contract.
 *
 * Not cached. It is a single row, it is read once per page load, and a stale
 * multiplier range is exactly the kind of quietly-wrong detail this page is
 * supposed not to print.
 */
export function programFromRows(rows: any[]): LoanStakingProgram | null {
  const row = rows.find((r) => parseQuantity(r?.stakedToken)?.symbol !== undefined) ?? rows[0];
  if (!row) return null;
  const minDuration = toNumber(row.minDuration);
  const maxDuration = toNumber(row.maxDuration);
  return {
    minTermDays: minDuration / SECONDS_PER_DAY,
    maxTermDays: maxDuration / SECONDS_PER_DAY,
    minMultiplier: toNumber(row.minMultiplier),
    maxMultiplier: toNumber(row.maxMultiplier),
    // The contract stores these as uint8. A program with staking disabled but
    // real locks in it is a live scenario — the page should be able to say so.
    stakingEnabled: toNumber(row.stakingEnabled) === 1,
    unstakingEnabled: toNumber(row.unstakingEnabled) === 1,
  };
}

/* ---------------------------------------------------------------- locks --- */

/**
 * Turn raw `stakes` rows into tranches. Separated from the fetch so tests can
 * drive it with example rows.
 *
 * `nowSeconds` is a parameter rather than a `Date.now()` call so "unlockable"
 * is testable at a fixed instant, which is the only way to test a boundary.
 */
export function locksFromRows(
  rows: any[],
  price: LoanPrice,
  xprPriceUsd: number | null,
  nowSeconds: number
): LoanLock[] {
  const locks: LoanLock[] = [];

  for (const row of rows) {
    const staked = parseQuantity(row?.stakedQuantity?.quantity);
    const program = parseQuantity(row?.programQuantity?.quantity);
    if (!staked || staked.amount <= DUST_UNITS) continue;

    /*
     * Symbol *and* contract, the same check `metalXPrice` makes on the pool
     * legs and for the same reason: an Antelope symbol is not an identity. A
     * row locking some other `LOAN` from another contract is not this token.
     */
    if (staked.symbol !== LOAN_SYMBOL || row?.stakedQuantity?.contract !== LOAN_CONTRACT) continue;

    const from = toNumber(row.stakedFrom);
    const to = toNumber(row.stakedTo);
    const xprEquivalent = loanToXpr(staked.amount, price);

    locks.push({
      index: toNumber(row.index),
      loan: staked.amount,
      sloan: program?.amount ?? 0,
      // Measured from what the contract stored, never interpolated from the
      // duration. Zero rather than a divide-by-nothing if SLOAN is missing.
      multiplier: program && staked.amount > 0 ? program.amount / staked.amount : 0,
      lockedAt: new Date(from * 1000).toISOString(),
      unlocksAt: new Date(to * 1000).toISOString(),
      termDays: (to - from) / SECONDS_PER_DAY,
      daysRemaining: (to - nowSeconds) / SECONDS_PER_DAY,
      unlockable: to <= nowSeconds,
      xprEquivalent,
      valueUsd:
        xprEquivalent !== null && xprPriceUsd !== null ? xprEquivalent * xprPriceUsd : null,
    });
  }

  // Soonest to unlock first. What is already withdrawable therefore leads, which
  // is the one item on this list that asks the holder to do something.
  locks.sort((a, b) => a.daysRemaining - b.daysRemaining);
  return locks;
}

/* -------------------------------------------------------------- account --- */

async function readAccount(
  wallet: { walletId: string; label: string; address: string },
  price: LoanPrice,
  xprPriceUsd: number | null
): Promise<LoanStakingPosition> {
  const account = cleanXprAccount(wallet.address);
  const base = {
    walletId: wallet.walletId,
    label: wallet.label,
    address: account,
  };

  let rows: any[];
  try {
    rows = await xprRowsByAccountIndex(LOCK_CONTRACT, LOCK_CONTRACT, 'stakes', account, 2);
  } catch (error) {
    // Includes the deliberate refusal from a truncated read. An error here is a
    // position of unknown size, which must not render as a position of zero.
    return {
      ...base,
      locks: [],
      totalLoan: 0,
      totalSloan: 0,
      unlockableLoan: 0,
      valueUsd: null,
      error: (error as Error).message,
    };
  }

  const locks = locksFromRows(rows, price, xprPriceUsd, Math.floor(Date.now() / 1000));

  let totalLoan = 0;
  let totalSloan = 0;
  let unlockableLoan = 0;
  let valueUsd = 0;
  let anyValued = false;
  for (const lock of locks) {
    totalLoan += lock.loan;
    totalSloan += lock.sloan;
    if (lock.unlockable) unlockableLoan += lock.loan;
    if (lock.valueUsd !== null) {
      valueUsd += lock.valueUsd;
      anyValued = true;
    }
  }

  return {
    ...base,
    locks,
    totalLoan,
    totalSloan,
    unlockableLoan,
    // Null rather than 0 when nothing could be priced — a zero would read as
    // "these locks are worth nothing", which is a different claim entirely.
    valueUsd: anyValued ? valueUsd : null,
    error: null,
  };
}

/* ---------------------------------------------------------------- entry --- */

/**
 * LOAN locks for every connected XPR account.
 *
 * Never throws. This is one section of a page whose other sections render
 * perfectly well without it.
 */
export async function readLoanStaking(owner: Owner): Promise<LoanStakingOverview> {
  const wallets = await dbWallets.fetch({ ...owner.filter, chain: 'xpr' }, { limit: 20 });
  if (wallets.length === 0) {
    return { positions: [], program: null, priced: false, error: null };
  }

  const XPR_REF = { symbol: 'XPR', feedId: 'proton' };

  let program: LoanStakingProgram | null = null;
  let price: LoanPrice;
  let xprPriceUsd: number | null = null;
  try {
    const [programRows, loanPrice, quotes] = await Promise.all([
      xprTableRows(LOCK_CONTRACT, LOCK_CONTRACT, 'programs', 50),
      // Never throws — a missing price costs this section its USD column, not
      // its contents. Locked quantities and unlock dates are the substance.
      readLoanPrice(),
      fetchCryptoQuotes([XPR_REF]).catch(() => null),
    ]);
    program = programFromRows(programRows);
    price = loanPrice;
    xprPriceUsd = quotes?.quotes.get(cryptoQuoteKey(XPR_REF))?.price ?? null;
  } catch (error) {
    return { positions: [], program: null, priced: false, error: (error as Error).message };
  }

  const positions = await Promise.all(
    wallets.map((wallet) =>
      readAccount(
        { walletId: wallet._id.toString(), label: wallet.label, address: wallet.address },
        price,
        xprPriceUsd
      )
    )
  );

  const withLocks = positions.filter((p) => p.locks.length > 0 || p.error);

  return {
    positions: withLocks,
    program,
    priced: price.xprPerLoan !== null && xprPriceUsd !== null,
    error: null,
  };
}

/**
 * Locked LOAN as wallet-sync rows, so it lands in net worth like anything else.
 *
 * One row per account rather than per tranche. The tranches differ in term and
 * multiplier, which matters on the DeFi page, but to the portfolio they are one
 * quantity of one asset in one place — and a `chainAsset` per tranche would
 * churn the holdings collection every time a lock was added or expired.
 *
 * Emitted as **LOAN** since slice 97. Until then it was converted to its XPR
 * equivalent, because a synced row could only be valued through a CoinGecko id
 * and LOAN has none — so 1.16M locked LOAN showed up as some number of XPR,
 * right in dollars and wrong about what was held. A row can now carry its own
 * measured price (`WalletAsset.unitPrice`), so the quantity is the LOAN the
 * contract is holding and the price is the pool mid, guarded against the size of
 * the whole locked position. See `measuredUsdPrice` in `metalXPrice.ts`.
 *
 * A refusal keeps the row and omits the price. The quantity is what the chain
 * says is locked and is true whatever the pool is doing; dropping it would
 * delete a real position to avoid admitting an unknown price.
 *
 * Returns empty on failure rather than throwing — a lock read that times out
 * must not make an XPR wallet look unreadable when its balances came back fine.
 */
export async function readLoanStakingWalletRows(address: string): Promise<WalletAsset[]> {
  const account = cleanXprAccount(address);

  let rows: any[];
  let price: LoanPrice;
  try {
    [rows, price] = await Promise.all([
      xprRowsByAccountIndex(LOCK_CONTRACT, LOCK_CONTRACT, 'stakes', account, 2),
      readLoanPrice(),
    ]);
  } catch (error) {
    console.warn('[loanStaking] lock read failed', (error as Error).message);
    return [];
  }

  // The XPR column is no longer what gets stored, so nothing is converted here.
  // `price` is still passed because `locksFromRows` owns the tranche shape the
  // DeFi page consumes; only the sync row below changed.
  const locks = locksFromRows(rows, price, null, Math.floor(Date.now() / 1000));
  if (locks.length === 0) return [];

  let lockedLoan = 0;
  for (const lock of locks) lockedLoan += lock.loan;
  if (lockedLoan <= DUST_UNITS) return [];

  // Guarded on the whole locked position rather than per tranche: the tranches
  // unlock separately but they are one holding of one token as far as "could
  // this pool absorb it" is concerned.
  const { usd, reason } = await measuredUsdPrice(LOAN_SYMBOL, LOAN_CONTRACT, lockedLoan);
  if (usd === null) {
    // Loud, and it names the amount: this is the one way locked LOAN reaches the
    // portfolio without a value, and a holding showing a dash wants an
    // explanation somewhere a maintainer can find it.
    console.warn(`[loanStaking] ${lockedLoan} locked LOAN left unvalued: ${reason}`);
  }

  return [
    {
      chainAsset: 'loanstake:locked',
      symbol: LOAN_SYMBOL,
      // Reads as a position description, which is how `groupHoldings` treats
      // names of this shape — the asset keeps its own name in the group.
      name: 'LOAN locked for sLOAN on Metal X',
      quantity: lockedLoan,
      ...(usd === null ? {} : { unitPrice: usd }),
    },
  ];
}
