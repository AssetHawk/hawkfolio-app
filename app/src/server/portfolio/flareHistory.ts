/**
 * Daily Flare footprint history — the recorder and the series read.
 *
 * Flare state is chain state, and `readFlareStaking` deliberately caches none
 * of it. This file is the one exception, and only because a chart is not a
 * cache: it is a record of what was true on a day, which is information the
 * chain will not give back later. Balances are readable at the current block
 * and the public RPC caps `eth_getLogs` at a 30-block range, so there is no way
 * to reconstruct last Tuesday after the fact. If it wasn't written down then,
 * it is gone.
 *
 * Which is also why there is no back-fill. The series starts the day the
 * recorder first runs, and the UI says so rather than drawing a line from an
 * estimate.
 */

import {
  priceFlareFootprint,
  summariseFlare,
  type FlareFootprint,
  type FlareGrowth,
  type FlareHistory,
  type FlareHistoryPoint,
  type FlareStakingPosition,
} from '@/shared/portfolio';
import { dbFlareSnapshots } from './db';
import type { Owner } from './owner';
import { dayKey } from './snapshot';

/** No history at all — the shape returned before a single day is recorded. */
export const EMPTY_FLARE_HISTORY: FlareHistory = {
  points: [],
  totalDays: 0,
  growth: null,
};

function round(value: number, dp = 6) {
  const factor = 10 ** dp;
  return Math.round(value * factor) / factor;
}

/**
 * Recording is skipped if the last write for this owner was under five minutes
 * ago. The page refetches every 60 seconds, and the difference between two
 * writes a minute apart is invisible in a daily series.
 *
 * Keyed by owner rather than a single global timestamp: one shared throttle
 * would mean the first user to open the page silenced everyone else's history.
 * Bounded so an open signup can't grow it without limit.
 */
const lastRecordedAt = new Map<string, number>();
const RECORD_THROTTLE_MS = 5 * 60 * 1000;
const MAX_TRACKED_OWNERS = 5000;

function shouldRecord(owner: Owner): boolean {
  const now = Date.now();
  const key = owner.toString();
  if (now - (lastRecordedAt.get(key) ?? 0) < RECORD_THROTTLE_MS) return false;

  if (lastRecordedAt.size > MAX_TRACKED_OWNERS) {
    for (const [k, at] of lastRecordedAt) {
      if (now - at > RECORD_THROTTLE_MS) lastRecordedAt.delete(k);
    }
  }
  lastRecordedAt.set(key, now);
  return true;
}

/**
 * Upsert today's point, then hand back the whole series.
 *
 * Awaited rather than fire-and-forget, unlike the net-worth recorder. That one
 * writes for a cron to read later; this one writes the point the caller is
 * about to return, so racing it would mean the page's own "today" was missing
 * from its own history on first load. One indexed upsert next to forty RPC
 * calls is not the slow part.
 */
export async function recordAndReadFlareHistory(
  owner: Owner,
  positions: FlareStakingPosition[],
  flrPriceUsd: number | null,
  xrpPriceUsd: number | null,
  kineticUsd: number
): Promise<FlareHistory> {
  const footprint = summariseFlare(positions);

  if (shouldRecord(owner)) {
    try {
      await recordFlareSnapshot(owner, footprint, flrPriceUsd, xrpPriceUsd, kineticUsd);
    } catch (error) {
      // A failed write must not take the page down with it. The chain data is
      // the product; the chart is a bonus that can miss a day.
      console.error('[flare] failed to record footprint snapshot', error);
    }
  }

  try {
    return await readFlareHistory(owner);
  } catch (error) {
    // Same reasoning as the write, and learned the hard way: an unguarded read
    // here meant one bad collection took out every position on the page, which
    // is a strictly worse outcome than a missing growth panel.
    console.error('[flare] failed to read footprint history', error);
    return EMPTY_FLARE_HISTORY;
  }
}

async function recordFlareSnapshot(
  owner: Owner,
  footprint: FlareFootprint,
  flrPriceUsd: number | null,
  xrpPriceUsd: number | null,
  kineticUsd: number
) {
  const hasSomething =
    footprint.flr > 0 ||
    footprint.poolFlr > 0 ||
    footprint.fxrp > 0 ||
    footprint.rflr > 0 ||
    kineticUsd !== 0;

  if (!hasSomething) {
    // Don't open a series with a zero. An address that has been connected but
    // never funded would otherwise get a flat line at nothing, which reads as a
    // loss rather than as "no data". Once there IS history, a genuine drop to
    // zero is real and gets recorded.
    const existing = await dbFlareSnapshots.countDocuments(owner.filter);
    if (existing === 0) return;
  }

  const takenAt = new Date();
  const totalUsd = priceFlareFootprint(footprint, flrPriceUsd, xrpPriceUsd, kineticUsd);

  await dbFlareSnapshots.upsertOne(
    { ...owner.filter, day: dayKey(takenAt) },
    {
      $set: {
        ...owner.stamp,
        takenAt,
        delegated: round(footprint.byForm.delegated),
        validator: round(footprint.byForm.validator),
        liquid: round(footprint.byForm.liquid),
        wrappedIdle: round(footprint.byForm.wrappedIdle),
        native: round(footprint.byForm.native),
        flr: round(footprint.flr),
        rflr: round(footprint.rflr),
        poolFlr: round(footprint.poolFlr),
        fxrp: round(footprint.fxrp),
        stakingUnclaimed: round(footprint.stakingUnclaimed),
        poolFees: round(footprint.poolFees),
        // Written unconditionally, including as zero: a day with no lending
        // recorded as zero is a fact, and leaving it absent would be read as
        // "not measured" by every later comparison.
        kineticUsd: round(kineticUsd, 2),
        // `$set` with undefined would write a null; omit instead so a priced
        // day is never overwritten by an unpriced one leaving a hole.
        ...(flrPriceUsd === null ? {} : { flrPriceUsd }),
        ...(xrpPriceUsd === null ? {} : { xrpPriceUsd }),
        ...(totalUsd === null ? {} : { totalUsd: round(totalUsd, 2) }),
      },
    }
  );
}

export async function readFlareHistory(owner: Owner): Promise<FlareHistory> {
  // No range selector yet, and a year of daily points is 365 documents — small
  // enough to send whole. A range argument becomes worth it when someone has
  // more history than a chart can usefully show.
  const rows = await dbFlareSnapshots.fetch(owner.filter, { sort: { day: 1 }, limit: 400 });

  const points: FlareHistoryPoint[] = rows.map((row) => ({
    day: row.day,
    takenAt: row.takenAt.toISOString(),
    byForm: {
      delegated: row.delegated,
      validator: row.validator,
      liquid: row.liquid,
      wrappedIdle: row.wrappedIdle,
      native: row.native,
    },
    flr: row.flr,
    rflr: row.rflr,
    poolFlr: row.poolFlr,
    fxrp: row.fxrp,
    stakingUnclaimed: row.stakingUnclaimed,
    poolFees: row.poolFees,
    kineticUsd: row.kineticUsd ?? 0,
    flrPriceUsd: row.flrPriceUsd ?? null,
    xrpPriceUsd: row.xrpPriceUsd ?? null,
    totalUsd: row.totalUsd ?? null,
  }));

  return {
    points,
    totalDays: points.length,
    growth: computeGrowth(points),
  };
}

/**
 * First point against latest, with the change split by cause.
 *
 * Uses the earliest recorded day rather than a fixed window: with a series this
 * young, "since you started tracking" is the only span that is guaranteed to
 * exist, and it is the honest one to show.
 */
function computeGrowth(points: FlareHistoryPoint[]): FlareGrowth | null {
  const first = points.at(0);
  const last = points.at(-1);
  if (!first || !last || points.length < 2) return null;

  const spanDays = Math.max(
    1,
    Math.round(
      (Date.parse(`${last.day}T00:00:00Z`) - Date.parse(`${first.day}T00:00:00Z`)) / 86_400_000
    )
  );

  // Every FLR held, in any form: controlled, locked as collateral, or sitting
  // in an RNat account. The same quantity the summary and the ring show, so no
  // two sections of this page can disagree about the total. Both were already
  // recorded as their own columns, so rows written before the summary started
  // counting them still decompose correctly.
  const flr0 = first.flr + first.poolFlr + first.rflr;
  const flr1 = last.flr + last.poolFlr + last.rflr;

  const flrDelta = round(flr1 - flr0);
  const fxrpDelta = round(last.fxrp - first.fxrp);

  const priced =
    first.totalUsd !== null &&
    last.totalUsd !== null &&
    first.flrPriceUsd !== null &&
    last.flrPriceUsd !== null;

  if (!priced) {
    return {
      spanDays,
      from: first.day,
      to: last.day,
      flrDelta,
      fxrpDelta,
      quantityUsd: null,
      priceUsd: null,
      totalUsd: null,
      totalPct: null,
    };
  }

  // q₁p₁ − q₀p₀ ≡ (q₁−q₀)p₁ + q₀(p₁−p₀), per asset. Exact, so the two parts
  // always add back to the total — no residual to explain away.
  const p0 = first.flrPriceUsd ?? 0;
  const p1 = last.flrPriceUsd ?? 0;
  const fx0 = first.xrpPriceUsd ?? 0;
  const fx1 = last.xrpPriceUsd ?? 0;

  // Lending is a third asset held at a dollar a dollar, so its whole change is
  // a quantity change and its price term is identically zero. The identity
  // still closes exactly, which is the property this split is built on.
  const quantityUsd =
    (flr1 - flr0) * p1 + (last.fxrp - first.fxrp) * fx1 + (last.kineticUsd - first.kineticUsd);
  const priceUsd = flr0 * (p1 - p0) + first.fxrp * (fx1 - fx0);

  // Rounded first, then summed. Deriving the total from the two parts rather
  // than from the stored `totalUsd` keeps the three figures on screen adding up
  // exactly: the stored total is 2dp while quantities are 6dp, so the two routes
  // disagree by up to a cent, and a breakdown whose parts don't sum to its total
  // is worse than no breakdown.
  const quantityRounded = round(quantityUsd, 2);
  const priceRounded = round(priceUsd, 2);
  const totalRounded = round(quantityRounded + priceRounded, 2);

  // Percentage against the starting value, which is the base the change was
  // measured from — not against the stored total, for the same reason.
  const baseUsd = flr0 * p0 + first.fxrp * fx0 + first.kineticUsd;

  return {
    spanDays,
    from: first.day,
    to: last.day,
    flrDelta,
    fxrpDelta,
    quantityUsd: quantityRounded,
    priceUsd: priceRounded,
    totalUsd: totalRounded,
    totalPct: baseUsd > 0 ? round((totalRounded / baseUsd) * 100, 2) : null,
  };
}
