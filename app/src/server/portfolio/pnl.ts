/**
 * Gains and income — the roll-up reader.
 *
 * This module measures nothing. It reads the same basis replay `/basis` reads and
 * the same claim rows `/claims` reads, and groups them: disposals by period and
 * by token, open lots by token, reward income by token. That is the whole design
 * intent — a page that recomputed gains from the ledger would be a second
 * implementation of every judgement in `costBasis.ts` (what a wrap means, when a
 * basis is unknowable, whether a pool deposit is a disposal), and the two would
 * drift. When they drifted, both pages would look authoritative.
 *
 * The one thing it does decide is what a *period* is, and that decision is
 * asymmetric on purpose:
 *
 * - Realised gains are filtered by the disposal's calendar year.
 * - Income is filtered by the receipt's calendar year, by `readClaims` itself.
 * - Open positions are **not** filtered at all. They are as of now, always. A
 *   year-filtered list of open positions would read as a year-end statement of
 *   holdings, which is a different and much stronger claim than anything this app
 *   can make.
 */

import { readBasisReplay, groupLots } from './costBasis';
import { readClaims } from './claims';
import { readLedgerYears } from './ledger';
import type { Owner } from './owner';
import { FMV_METHOD_NOTE } from './dailyPrices';
import type { BasisAssetGroup, BasisDisposal, BasisFlag, BasisMethod } from '@/shared/costBasis';
import type {
  IncomeAsset,
  PnlFilters,
  PnlPage,
  PnlSummary,
  RealizedAsset,
  RealizedPeriod,
} from '@/shared/pnl';

/**
 * Below this a dollar figure is float noise from summing thousands of legs, not
 * a gain. Used only to decide whether a position counts as "at a loss" — the
 * displayed numbers are never rounded to it.
 */
const CENT = 0.005;

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** UTC, because every timestamp in the ledger is UTC and a local year would shift December. */
function utcYear(iso: string): number {
  return new Date(iso).getUTCFullYear();
}

function utcMonth(iso: string): number {
  return new Date(iso).getUTCMonth();
}

interface PeriodBucket extends RealizedPeriod {
  /** Sort key. Lexicographic on `period` would also work; an ordinal is clearer. */
  order: number;
}

/**
 * Disposals bucketed by calendar slice.
 *
 * Months are emitted for every month of the selected year, including empty ones,
 * so the bar chart has a stable twelve-slot axis and a gap in the middle of the
 * year reads as "nothing was sold" rather than as a missing bar. Years are
 * emitted only where something happened — there is no fixed span to fill.
 */
function byPeriod(
  disposals: BasisDisposal[],
  year: number | null
): { rows: RealizedPeriod[]; granularity: 'year' | 'month' } {
  const buckets = new Map<string, PeriodBucket>();

  const blank = (period: string, label: string, order: number): PeriodBucket => ({
    period,
    label,
    order,
    disposals: 0,
    proceedsUsd: 0,
    costUsd: 0,
    gainUsd: 0,
    shortTermUsd: 0,
    longTermUsd: 0,
  });

  if (year !== null) {
    for (let month = 0; month < 12; month++) {
      const period = `${year}-${String(month + 1).padStart(2, '0')}`;
      buckets.set(period, blank(period, `${MONTHS[month]} ${year}`, month));
    }
  }

  for (const row of disposals) {
    const rowYear = utcYear(row.disposedAt);
    const period =
      year === null ? String(rowYear) : `${rowYear}-${String(utcMonth(row.disposedAt) + 1).padStart(2, '0')}`;
    const order = year === null ? rowYear : utcMonth(row.disposedAt);
    const label = year === null ? String(rowYear) : `${MONTHS[utcMonth(row.disposedAt)]} ${rowYear}`;

    const bucket = buckets.get(period) ?? blank(period, label, order);
    bucket.disposals += 1;
    bucket.proceedsUsd += row.proceedsUsd;
    bucket.costUsd += row.costUsd;
    bucket.gainUsd += row.gainUsd;
    if (row.longTerm) bucket.longTermUsd += row.gainUsd;
    else bucket.shortTermUsd += row.gainUsd;
    buckets.set(period, bucket);
  }

  const rows = [...buckets.values()]
    .sort((a, b) => a.order - b.order)
    .map(({ order: _order, ...rest }) => rest);

  return { rows, granularity: year === null ? 'year' : 'month' };
}

/** Disposals bucketed by token, biggest absolute effect on the total first. */
function byAsset(disposals: BasisDisposal[]): RealizedAsset[] {
  const buckets = new Map<string, RealizedAsset & { flagSet: Set<BasisFlag> }>();

  for (const row of disposals) {
    const key = `${row.chain}:${row.address}`;
    const bucket =
      buckets.get(key) ??
      {
        symbol: row.symbol,
        address: row.address,
        chain: row.chain,
        disposals: 0,
        quantity: 0,
        proceedsUsd: 0,
        costUsd: 0,
        gainUsd: 0,
        shortTermUsd: 0,
        longTermUsd: 0,
        flags: [] as BasisFlag[],
        flagSet: new Set<BasisFlag>(),
      };

    bucket.disposals += 1;
    bucket.quantity += row.quantity;
    bucket.proceedsUsd += row.proceedsUsd;
    bucket.costUsd += row.costUsd;
    bucket.gainUsd += row.gainUsd;
    if (row.longTerm) bucket.longTermUsd += row.gainUsd;
    else bucket.shortTermUsd += row.gainUsd;
    for (const flag of row.flags) bucket.flagSet.add(flag);
    buckets.set(key, bucket);
  }

  return [...buckets.values()]
    .map(({ flagSet, ...rest }) => ({ ...rest, flags: [...flagSet] }))
    /*
     * Sorted by the size of the gain regardless of sign, so the largest loss is
     * as prominent as the largest gain. Ranking by the signed figure would bury
     * every loss at the bottom of the list, which is the opposite of useful when
     * the question is usually "what went wrong".
     */
    .sort((a, b) => Math.abs(b.gainUsd) - Math.abs(a.gainUsd) || b.proceedsUsd - a.proceedsUsd);
}

/**
 * Positions worth less than they cost.
 *
 * Only positions with a computed `unrealizedUsd` can qualify. One with no basis
 * has no loss — it has an unknown — and letting it through would put the least
 * understood positions at the top of a list the user is likely to act on. The
 * count of what was left out travels in the summary.
 */
function losers(positions: BasisAssetGroup[]): BasisAssetGroup[] {
  return positions.filter((group) => group.unrealizedUsd !== null && group.unrealizedUsd < -CENT);
}

export async function readPnl(owner: Owner, query: PnlFilters): Promise<PnlPage> {
  /*
   * One basis replay and one claims read, in parallel. The replay is the
   * expensive half and is the same work `/basis` does, so a user moving between
   * the two pages pays it twice — accepted for the same reason `readCostBasis`
   * accepts it: a stored lot table would go stale the moment a row is
   * reclassified on `/history`, and a stale tax number that looks authoritative
   * is worse than a slow one.
   */
  const [replay, claims, years] = await Promise.all([
    readBasisReplay(owner, query.method),
    readClaims(owner, {
      year: query.year,
      mode: null,
      walletId: null,
      search: null,
      /*
       * One row, because only the summary is wanted here — and `readClaims`
       * computes the summary across everything matching the filter before it
       * paginates, so asking for a single row costs nothing in accuracy.
       */
      limit: 1,
      offset: 0,
    }),
    /*
     * Every year with a ledger row, not just years with rewards. `readClaims`
     * offers its own year list but it only spans reward events, so a user who
     * traded in 2022 and first earned a reward in 2023 would find 2022 missing
     * from a picker that governs their realised gains.
     */
    readLedgerYears(owner),
  ]);

  const disposals = replay.disposals.filter(
    (row) => query.year === null || utcYear(row.disposedAt) === query.year
  );

  const period = byPeriod(disposals, query.year);
  const assets = byAsset(disposals);

  const allPositions = groupLots(replay.lots);
  const positions = query.losersOnly ? losers(allPositions) : allPositions;

  /*
   * The unmatched figures come from the replay's own method result rather than
   * being recounted here. They are the disposals with no basis behind them,
   * which by construction are absent from `replay.disposals` — so this module
   * has no way to see them and must not pretend to.
   *
   * The consequence, stated on the page: when a year is selected, these counts
   * still describe all time. A per-year split would need the replay to carry
   * dates for its unmatched disposals, which it does not.
   */
  const active = replay.methods.find((entry) => entry.method === replay.method);

  const income = claims.summary;

  const summary: PnlSummary = {
    realizedUsd: disposals.reduce((sum, row) => sum + row.gainUsd, 0),
    realizedProceedsUsd: disposals.reduce((sum, row) => sum + row.proceedsUsd, 0),
    realizedCostUsd: disposals.reduce((sum, row) => sum + row.costUsd, 0),
    shortTermUsd: disposals.filter((r) => !r.longTerm).reduce((sum, row) => sum + row.gainUsd, 0),
    longTermUsd: disposals.filter((r) => r.longTerm).reduce((sum, row) => sum + row.gainUsd, 0),
    disposalCount: disposals.length,
    unmatchedProceedsUsd: active?.unmatchedProceedsUsd ?? 0,
    unmatchedCount: active?.unmatchedCount ?? 0,

    unrealizedUsd: allPositions.reduce((sum, group) => sum + (group.unrealizedUsd ?? 0), 0),
    openCostUsd: allPositions.reduce((sum, group) => sum + group.costUsd, 0),
    openValueUsd: allPositions.reduce((sum, group) => sum + (group.currentValueUsd ?? 0), 0),
    positionCount: allPositions.length,
    positionsAtLoss: losers(allPositions).length,
    positionsAtGain: allPositions.filter(
      (group) => group.unrealizedUsd !== null && group.unrealizedUsd > CENT
    ).length,
    positionsUnvalued: allPositions.filter((group) => group.unrealizedUsd === null).length,

    incomeUsd: income.totalUsd,
    incomeEvents: income.valuedCount,
    incomeManualUsd: income.manualUsd,
    incomeAutomaticUsd: income.automaticUsd,
    // The three ways a reward can carry no value, which `/claims` reports as
    // disjoint counts. Summed here because the page has room for one number.
    incomeUnvaluedEvents: income.missingAmount + income.missingPrice + income.conversions,
  };

  const incomeByAsset: IncomeAsset[] = income.byAsset.map((entry) => ({
    symbol: entry.symbol,
    amount: entry.amount,
    usd: entry.usd,
    count: entry.count,
    priced: entry.priced,
    unvaluedAmount: entry.unvaluedAmount,
  }));

  return {
    method: replay.method,
    year: query.year,
    granularity: period.granularity,
    realizedByPeriod: period.rows,
    realizedByAsset: assets,
    positions,
    incomeByAsset,
    summary,
    years,
    methods: replay.methods,
    fmvNote: FMV_METHOD_NOTE,
    lastSyncedAt: replay.lastSyncedAt ?? claims.lastSyncedAt,
  };
}

export type { BasisMethod };
