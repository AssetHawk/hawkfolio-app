/**
 * Claiming a milestone moment.
 *
 * Two properties matter more than anything else here:
 *
 *   - **Once, ever.** The record is server-side and unique per
 *     `(userId, milestoneType)`, so the animation cannot repeat across devices,
 *     across sessions, or after local storage is cleared.
 *   - **Cheap.** This runs on the dashboard's first paint, so it reads facts that
 *     are already recorded — the latest daily snapshot, the earliest one, a
 *     wallet count — and never re-prices a portfolio to decide whether to play an
 *     animation.
 */

import { getConfig } from 'modelence/server';

import {
  qualifyingMilestones,
  type MilestoneFacts,
  type MilestoneType,
} from '@/shared/milestones';

import {
  dbDefiSnapshots,
  dbFlareSnapshots,
  dbMilestones,
  dbSnapshots,
  dbWallets,
} from './db';
import type { Owner } from './owner';

/** Off by one config flag, checked before any read. */
function enabled(): boolean {
  return getConfig('portfolio.milestoneMoments') === true;
}

/** The DeFi half of the facts: chains with a recorded day, and the biggest one. */
interface DefiFacts {
  largestChainDefiUsd: number | null;
  defiChains: number;
}

/**
 * DeFi facts read from **recorded snapshots only** — never from a chain.
 *
 * This runs on the dashboard's first paint, so an RPC fan-out to four chains to
 * decide whether to play an animation is out of the question. The consequence is
 * that a position opened an hour ago does not count until the day's snapshot
 * lands, and that is the right trade: the milestone arrives a few hours late
 * instead of the whole dashboard arriving seconds late.
 *
 * Two stores, because Flare's history lives apart from every other chain's (see
 * `db.ts`). The two are compared, never summed: the maximum across chains is a
 * number that was true somewhere at some single moment, whereas their total is a
 * figure measured at four different moments and displayed nowhere in the app.
 */
async function readDefiFacts(owner: Owner): Promise<DefiFacts> {
  /* Newest priced day per chain. `$sort` then `$group`/`$first` rather than
     `$max: '$totalUsd'`: the milestone is about the footprint *now*, so a larger
     figure from a month ago must not fire it. */
  const perChain = (await dbDefiSnapshots
    .aggregate([
      { $match: { ...owner.filter } },
      { $sort: { day: -1 } },
      {
        $group: {
          _id: '$chain',
          /* Priced days only for the dollar figure — an unpriced day still proves
             the chain is in use, which is what `_id` alone contributes. */
          latestUsd: { $first: '$totalUsd' },
        },
      },
    ])
    .toArray()) as unknown as { _id: string; latestUsd?: number | null }[];

  const [flare] = await dbFlareSnapshots.fetch(owner.filter, { sort: { day: -1 }, limit: 1 });

  const chains = new Set(perChain.map((row) => row._id));
  if (flare) chains.add('flare');

  const totals = [
    ...perChain.map((row) => row.latestUsd),
    flare?.totalUsd,
  ].filter((n): n is number => typeof n === 'number');

  return {
    /* Null, not 0, when nothing is priced — the difference is "unmeasured" versus
       "measured and empty", and `qualifyingMilestones` treats them the same only
       because both thresholds sit well above zero. */
    largestChainDefiUsd: totals.length > 0 ? Math.max(...totals) : null,
    defiChains: chains.size,
  };
}

async function readFacts(owner: Owner): Promise<MilestoneFacts | null> {
  const [latest] = await dbSnapshots.fetch(owner.filter, { sort: { day: -1 }, limit: 1 });
  /* No history means nothing to celebrate. A brand-new account has no snapshot
     until its first read lands one, so this is the normal first-visit path. */
  if (!latest) {
    return null;
  }

  const [earliest] = await dbSnapshots.fetch(owner.filter, { sort: { day: 1 }, limit: 1 });
  const walletCount = await dbWallets.countDocuments(owner.filter);
  const defi = await readDefiFacts(owner);

  /* Day keys are `YYYY-MM-DD` in UTC, so differencing them as dates is exact —
     no timezone drift, and no dependence on when in the day this is called. */
  const first = Date.parse(`${earliest?.day ?? latest.day}T00:00:00Z`);
  const last = Date.parse(`${latest.day}T00:00:00Z`);
  const trackedDays = Math.max(0, Math.round((last - first) / 86_400_000));

  /* `byClass` is zero-filled across every class the app knows about, so the
     count has to be of *priced* slices. A class present but unpriced sits at
     zero and is indistinguishable from a class not held — which is the honest
     reading either way: the milestone is about a portfolio this app can see,
     and it cannot see an unpriced one. */
  const assetClasses = latest.byClass.filter((slice) => slice.value > 0).length;

  return {
    totalValue: latest.totalValue,
    positions: latest.positions,
    assetClasses,
    hasWallet: walletCount > 0,
    trackedDays,
    ...defi,
  };
}

/**
 * The milestone worth celebrating right now, or null. **Does not claim it.**
 *
 * This used to write the `shown: true` row as it answered, which spent the
 * milestone the instant the server produced a response — whether or not a human
 * ever saw the animation. A backgrounded tab, an interrupted render or a
 * reduced-motion session all burned it silently, and "once ever" meant it could
 * never come back. So the read is now read-only for the milestone that matters,
 * and `confirmMilestone` below is what spends it, called by the client after the
 * animation has actually started playing on a visible page.
 *
 * The less significant milestones satisfied at the same moment *are* recorded
 * here, as `shown: false`. They are never animated, so there is nothing to lose
 * by recording them eagerly, and doing so is what keeps a user who arrives with a
 * $2m portfolio from getting a queue of five celebrations over five page loads.
 */
export async function pendingMilestone(owner: Owner): Promise<MilestoneType | null> {
  if (!enabled()) return null;

  const facts = await readFacts(owner);
  if (!facts) return null;

  const qualifying = qualifyingMilestones(facts);
  if (qualifying.length === 0) return null;

  const fired = await dbMilestones.fetch(
    { ...owner.filter, milestoneType: { $in: qualifying } },
    { limit: qualifying.length }
  );
  const already = new Set(fired.map((row) => row.milestoneType));

  /* `qualifying` is in significance order, so the first unfired entry is the one
     worth the moment. */
  const unfired = qualifying.filter((type) => !already.has(type));
  if (unfired.length === 0) return null;

  const [shown, ...quiet] = unfired;
  const firedAt = new Date();

  for (const type of quiet) {
    await dbMilestones
      .insertOne({ ...owner.stamp, milestoneType: type, firedAt, shown: false })
      .catch(() => undefined);
  }

  return shown;
}

/**
 * Spend a milestone, because it has now been seen.
 *
 * The unique index on `(userId, milestoneType)` is still the "once, ever"
 * guarantee — not the read that preceded this. A second tab that was showing the
 * same pending milestone loses its insert here and writes nothing.
 *
 * That does mean two tabs open at the same moment can both play the animation
 * once. That is a strictly better failure than the one this replaced: the same
 * celebration appearing twice on one screen-full of a user's attention, versus a
 * once-in-a-lifetime moment being consumed by a tab nobody was looking at.
 *
 * Silent on a duplicate rather than throwing: the client is reporting something
 * that already happened, and there is nothing useful it could do with an error.
 */
export async function confirmMilestone(owner: Owner, milestoneType: MilestoneType) {
  await dbMilestones
    .insertOne({ ...owner.stamp, milestoneType, firedAt: new Date(), shown: true })
    .catch(() => undefined);
}
