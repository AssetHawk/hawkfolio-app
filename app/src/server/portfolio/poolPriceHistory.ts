/**
 * A price series for a token no exchange lists.
 *
 * SNIPS has one source of truth for what it is worth: the reserve ratio of a
 * Metal X pool, read at the current block. That makes its history the opposite
 * of every other price in this app. `dailyPrices.ts` can ask Yahoo what FLR did
 * in March 2023; nobody can ask an AMM what it held last Tuesday. So this
 * records on read and never back-fills, and the series honestly starts the day
 * the recorder first ran — the same doctrine as `defiHistory.ts`.
 *
 * The rows are global rather than owner-scoped, because a pool ratio is a fact
 * about a market and not about a person. Two consequences worth stating:
 *
 * - **Any signed-in reader advances everyone's series.** That is the point — a
 *   price is shared — but it also means the write must be safe to run from a
 *   request handler, hence the upsert on `(token, day)` and the throttle below.
 * - **Nothing owner-derived may be written here.** The only inputs are the pool
 *   quote and the XPR quote, both public.
 *
 * A refused quote records nothing at all. `metalXPrice.ts` withholds a price
 * when the pool is too thin to mean anything, and a day recorded from a pool
 * that shallow would be a spike in the line rather than a gap — the wrong shape
 * of wrong.
 */

import type { PoolPricePoint } from '@/shared/portfolio';
import { dbPoolPriceDays } from './db';
import { dayKey } from './snapshot';

/** Sub-cent tokens need the decimals; a 6dp round would flatten SNIPS to zero. */
function round(value: number, dp: number) {
  const factor = 10 ** dp;
  return Math.round(value * factor) / factor;
}

/**
 * One write per token per five minutes, process-wide.
 *
 * The XPR page refetches every 60 seconds and several readers can be looking at
 * once; without this, a popular token would take a write per view for a row that
 * is upserted to the same day regardless. The map is keyed by token and is
 * bounded by the number of tokens tracked, so it needs no eviction.
 */
const lastRecordedAt = new Map<string, number>();
const RECORD_THROTTLE_MS = 5 * 60 * 1000;

function shouldRecord(token: string): boolean {
  const now = Date.now();
  if (now - (lastRecordedAt.get(token) ?? 0) < RECORD_THROTTLE_MS) return false;
  lastRecordedAt.set(token, now);
  return true;
}

/** How many days come back. A year of daily points is small enough to send whole. */
const MAX_DAYS = 400;

/**
 * Record today's reading, then hand back the series.
 *
 * `xprPerToken` of null means the quote was refused or unavailable, and nothing
 * is written: see the header. The read still runs, so a day with no quote shows
 * the history it has rather than none.
 *
 * Never throws. A chart is a bonus on top of the balances, and a failed write —
 * or a failed read — must not cost the page the numbers it exists to show.
 */
export async function recordAndReadPoolPrice(
  token: string,
  pool: string,
  xprPerToken: number | null,
  xprPriceUsd: number | null,
): Promise<PoolPricePoint[]> {
  if (xprPerToken !== null && xprPerToken > 0 && shouldRecord(token)) {
    try {
      const takenAt = new Date();
      await dbPoolPriceDays.upsertOne(
        { token, day: dayKey(takenAt) },
        {
          $set: {
            pool,
            takenAt,
            xprPerToken: round(xprPerToken, 12),
            // Omitting would leave the field unset on first write; an explicit
            // null is the honest record of "the pool quoted, the dollar did not".
            usdPerToken: xprPriceUsd === null ? null : round(xprPerToken * xprPriceUsd, 12),
          },
        },
      );
    } catch (error) {
      console.error(`[poolPrice] failed to record ${token}`, error);
    }
  }

  try {
    const rows = await dbPoolPriceDays.fetch({ token }, { sort: { day: 1 }, limit: MAX_DAYS });
    return rows.map((row) => ({
      day: row.day,
      xprPerToken: row.xprPerToken,
      usdPerToken: row.usdPerToken ?? null,
    }));
  } catch (error) {
    console.error(`[poolPrice] failed to read ${token}`, error);
    return [];
  }
}
