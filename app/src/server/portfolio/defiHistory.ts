/**
 * Daily DeFi footprint history — the generic recorder and series read.
 *
 * Same reasoning as `flareHistory.ts`: a chart is not a cache. Chain state is
 * readable at the current block only, so last Tuesday cannot be reconstructed
 * after the fact. If it wasn't written down then, it is gone — hence no
 * back-fill, and a series that starts the day the recorder first ran.
 *
 * What is different here is the shape. `flareHistory` gives every tracked
 * quantity its own column, which works on a chain with a fixed asset set and
 * does not survive contact with one where the asset set is discovered at read
 * time — an Aave account can be in any reserve on the market. So this recorder
 * stores a list of `{symbol, quantity, priceUsd}` and leaves the arithmetic to
 * `computeDefiGrowth`, which is asset-agnostic.
 *
 * Flare still runs on its own store. Converging the two means migrating days
 * already recorded, and the chain cannot reproduce those days to check a
 * migration against — so a bad one would be both destructive and undetectable.
 */

import {
  EMPTY_DEFI_HISTORY,
  type DefiHistory,
  type DefiHistoryPoint,
  type DefiSnapshotAsset,
  type WalletChain,
} from '@/shared/portfolio';
import { computeDefiGrowth } from './defiGrowth';
import { dbDefiSnapshots } from './db';
import type { Owner } from './owner';
import { dayKey } from './snapshot';

function round(value: number, dp = 6) {
  const factor = 10 ** dp;
  return Math.round(value * factor) / factor;
}

/**
 * Recording is skipped if the last write for this owner and chain was under five
 * minutes ago. The pages refetch every 60 seconds, and the difference between
 * two writes a minute apart is invisible in a daily series.
 *
 * Keyed by owner *and* chain: one key per owner would mean opening the XPR page
 * silenced the Ethereum recorder for five minutes, so whichever page you looked
 * at second would quietly stop having history. Bounded so an open signup can't
 * grow the map without limit.
 */
const lastRecordedAt = new Map<string, number>();
const RECORD_THROTTLE_MS = 5 * 60 * 1000;
const MAX_TRACKED_KEYS = 5000;

function shouldRecord(owner: Owner, chain: WalletChain): boolean {
  const now = Date.now();
  const key = `${owner.toString()}:${chain}`;
  if (now - (lastRecordedAt.get(key) ?? 0) < RECORD_THROTTLE_MS) return false;

  if (lastRecordedAt.size > MAX_TRACKED_KEYS) {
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
 * `assets` of `null` means the caller could not measure the position completely
 * — a partial breakdown must never enter the series, because a day that is
 * missing half a position is indistinguishable later from a day the position
 * halved. The read still runs, so an incomplete read shows the history it has
 * rather than none.
 *
 * Awaited rather than fire-and-forget: this writes the point the caller is about
 * to return, so racing it would leave the page's own "today" missing from its
 * own history on first load.
 */
export async function recordAndReadDefiHistory(
  owner: Owner,
  chain: WalletChain,
  assets: DefiSnapshotAsset[] | null
): Promise<DefiHistory> {
  if (assets !== null && shouldRecord(owner, chain)) {
    try {
      await recordDefiSnapshot(owner, chain, assets);
    } catch (error) {
      // A failed write must not take the page down with it. The chain data is
      // the product; the chart is a bonus that can miss a day.
      console.error(`[${chain}] failed to record defi snapshot`, error);
    }
  }

  try {
    return await readDefiHistory(owner, chain);
  } catch (error) {
    console.error(`[${chain}] failed to read defi history`, error);
    return EMPTY_DEFI_HISTORY;
  }
}

async function recordDefiSnapshot(owner: Owner, chain: WalletChain, assets: DefiSnapshotAsset[]) {
  const rounded = assets.map((asset) => ({
    symbol: asset.symbol,
    quantity: round(asset.quantity),
    priceUsd: asset.priceUsd === null ? null : round(asset.priceUsd, 8),
    // Omitted rather than written as false, so a row says "not a conversion"
    // and a row written before the flag existed say "unknown" identically —
    // which is what they are, and `accrual.ts` resolves both the same way.
    ...(asset.derived ? { derived: true } : {}),
  }));

  const hasSomething = rounded.some((asset) => asset.quantity !== 0);

  if (!hasSomething) {
    // Don't open a series with a zero. An address that has been connected but
    // never used in DeFi would otherwise get a flat line at nothing, which reads
    // as a loss rather than as "no data". Once there IS history, a genuine drop
    // to zero is real and gets recorded.
    const existing = await dbDefiSnapshots.countDocuments({ ...owner.filter, chain });
    if (existing === 0) return;
  }

  // Only a fully priced day gets a total. A sum over the assets that happened to
  // have a feed is a smaller number wearing the label of the whole position.
  const totalUsd = rounded.every((asset) => asset.priceUsd !== null)
    ? round(
        rounded.reduce((sum, asset) => sum + asset.quantity * (asset.priceUsd ?? 0), 0),
        2
      )
    : null;

  const takenAt = new Date();

  await dbDefiSnapshots.upsertOne(
    { ...owner.filter, chain, day: dayKey(takenAt) },
    {
      $set: {
        ...owner.stamp,
        chain,
        takenAt,
        assets: rounded,
        // `$set` with undefined would write a null; omit instead so a priced day
        // is never overwritten by an unpriced one leaving a hole.
        ...(totalUsd === null ? {} : { totalUsd }),
      },
    }
  );
}

export async function readDefiHistory(owner: Owner, chain: WalletChain): Promise<DefiHistory> {
  // No range selector yet, and a year of daily points is 365 documents — small
  // enough to send whole.
  const rows = await dbDefiSnapshots.fetch(
    { ...owner.filter, chain },
    { sort: { day: 1 }, limit: 400 }
  );

  const points: DefiHistoryPoint[] = rows.map((row) => ({
    day: row.day,
    takenAt: row.takenAt.toISOString(),
    assets: row.assets.map((asset) => ({
      symbol: asset.symbol,
      quantity: asset.quantity,
      priceUsd: asset.priceUsd ?? null,
      derived: asset.derived ?? false,
    })),
    totalUsd: row.totalUsd ?? null,
  }));

  return {
    points,
    totalDays: points.length,
    growth: computeDefiGrowth(points),
  };
}
