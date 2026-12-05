/**
 * Gains and income — shared vocabulary.
 *
 * `/basis` answers "what do I hold and what did it cost". This is the other
 * half: what the closed positions actually came to, what the open ones are
 * worth against what they cost, and what arrived as income. Nothing here is a
 * new measurement — every figure is a roll-up of the same replay `/basis` shows
 * and the same claim rows `/claims` shows, which is deliberate. A page that
 * recomputed its own gains would eventually disagree with the page it summarises,
 * and the user would have no way to tell which was right.
 *
 * Four rules shape the shapes below.
 *
 * **Realised and unrealised are never added together.** They are not the same
 * kind of number. A realised gain is a fact about the past, fixed once the
 * accounting method is chosen. An unrealised gain is a mark against today's
 * close and will be different tomorrow. A single "total P&L" tile would blend a
 * settled figure with a moving one and invite the reader to treat both as
 * settled, so no such field exists.
 *
 * **Income is its own column, not part of the gain.** A reward's value at
 * receipt is income, and that same value becomes the basis of the tokens
 * received. If they are later sold, the gain is measured from that basis — so
 * income and realised gain do not overlap, but they answer different questions
 * and land on different lines of a return. They are reported side by side and
 * never summed.
 *
 * **The period filter reaches realised gains and income. It never reaches open
 * positions.** A disposal happened on a date; a reward arrived on a date. But an
 * open position is only ever "as of now" — "my unrealised gain in 2024" is not a
 * quantity that exists. Same reasoning that keeps the lots file out of the
 * export's year filter.
 *
 * **A position with an unknown basis is not at a loss.** It is unknown. The
 * "currently at a loss" view therefore covers only positions where both the
 * basis and today's price are known, and states how many it had to leave out —
 * otherwise the most alarming positions would be the ones quietly missing.
 */

import type { BasisAssetGroup, BasisFlag, BasisMethod, BasisMethodResult } from './costBasis';

/**
 * Realised gains for one slice of the calendar.
 *
 * `period` is `YYYY` when looking across all time and `YYYY-MM` when a single
 * year is selected, so zooming into a year changes the resolution rather than
 * the shape. The label is built server-side because the bucket key's meaning
 * lives with the code that made it.
 */
export interface RealizedPeriod {
  /** `2024` or `2024-03`. */
  period: string;
  label: string;
  disposals: number;
  proceedsUsd: number;
  costUsd: number;
  gainUsd: number;
  /**
   * The gain split by holding period. Reported because the two are taxed
   * differently in most places, and a net figure hides a $5,000 long-term gain
   * sitting inside a $5,000 short-term loss.
   */
  shortTermUsd: number;
  longTermUsd: number;
}

/** Realised gains for one token, across the selected period. */
export interface RealizedAsset {
  symbol: string;
  address: string;
  chain: string;
  disposals: number;
  /** Tokens disposed of. Summed across lots, so it is a real quantity. */
  quantity: number;
  proceedsUsd: number;
  costUsd: number;
  gainUsd: number;
  shortTermUsd: number;
  longTermUsd: number;
  /**
   * Every distinct flag carried by the disposals behind this row. A gain that
   * rests on an assumed sale or a contested treatment says so on its own line,
   * rather than in a footnote about the page as a whole.
   */
  flags: BasisFlag[];
}

/**
 * Income for one token in the selected period.
 *
 * Structurally identical to `/claims`' own asset roll-up, and populated from it
 * rather than recomputed — including its partial-pricing verdict, where a claim
 * delivering one priced and one unpriced token contributes to neither total.
 * That rule already cost one bug when two code paths decided it independently.
 */
export interface IncomeAsset {
  symbol: string;
  amount: number;
  usd: number;
  count: number;
  priced: boolean;
  /** The part of `amount` with no dollar value behind it, and so absent from `usd`. */
  unvaluedAmount: number;
}

export interface PnlSummary {
  /* --- closed positions, over the selected period --- */
  realizedUsd: number;
  realizedProceedsUsd: number;
  realizedCostUsd: number;
  shortTermUsd: number;
  longTermUsd: number;
  disposalCount: number;
  /**
   * Proceeds from disposals whose lots had no basis, so no gain could be
   * computed for them. Stated separately, never folded in: a gain figure that
   * silently covers only part of what was sold is exactly the number someone
   * would file a return on.
   */
  unmatchedProceedsUsd: number;
  unmatchedCount: number;

  /* --- open positions, always as of now --- */
  unrealizedUsd: number;
  openCostUsd: number;
  openValueUsd: number;
  positionCount: number;
  positionsAtLoss: number;
  positionsAtGain: number;
  /** Positions with no unrealised figure at all — missing basis or missing price. */
  positionsUnvalued: number;

  /* --- income, over the selected period --- */
  incomeUsd: number;
  incomeEvents: number;
  incomeManualUsd: number;
  incomeAutomaticUsd: number;
  /** Reward events in the period that carry no dollar value. */
  incomeUnvaluedEvents: number;
}

export interface PnlFilters {
  /** Calendar year, UTC. Null means all time. */
  year: number | null;
  method: BasisMethod;
  /** Show only open positions currently worth less than they cost. */
  losersOnly: boolean;
}

export interface PnlPage {
  method: BasisMethod;
  year: number | null;
  /** Resolution of `realizedByPeriod` — months inside a year, years otherwise. */
  granularity: 'year' | 'month';
  realizedByPeriod: RealizedPeriod[];
  realizedByAsset: RealizedAsset[];
  /**
   * Open positions rolled up per token — the same shape `/basis` groups its
   * lots into, reused rather than re-derived so the two pages cannot drift.
   */
  positions: BasisAssetGroup[];
  incomeByAsset: IncomeAsset[];
  summary: PnlSummary;
  /** Years with at least one ledger row, newest first. Drives the picker. */
  years: number[];
  /** Every method side by side, so the realised figure's dependence on one is visible. */
  methods: BasisMethodResult[];
  /** Verbatim `FMV_METHOD_NOTE` — the client cannot state a dollar figure without it. */
  fmvNote: string;
  lastSyncedAt: string | null;
}
