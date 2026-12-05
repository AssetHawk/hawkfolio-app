/**
 * One owner's DeFi footprint, per chain, plus the conditions worth acting on.
 *
 * Read and summarise, nothing else. Every figure below was produced by a chain
 * reader or a growth computation that already ran: the totals come from each
 * chain's own recorded history — the same series `DefiGrowthPanel` renders — and
 * the growth splits are handed through untouched. Recomputing either here would
 * put a second number on the screen for the same fact, and two numbers for one
 * fact is worse than one.
 *
 * Both halves share a single fan-out (`readDefiOverviews`), because the snapshot
 * and the action items render together and need the same reads. That is also why
 * this is not on `/defi`, whose docblock commits it to making no queries: a
 * directory should not wait on four chains to decorate a menu. The overview is
 * already a page that reads live positions, and this joins that read rather than
 * adding one.
 */

import { deriveFromOverviews, unreadFromOverviews } from './defiActionItems';
import { readDisplayFx } from './displayPrefs';
import { readDefiOverviews } from './defiOverviews';
import type { Owner } from './owner';

import {
  buildDefiSnapshot,
  countAavePositions,
  countFlarePositions,
  countXprPositions,
  countXrpPositions,
  flareGrowthAsDefiGrowth,
  latestTotalUsd,
  type DefiChainFacts,
  type DefiSnapshot,
} from '@/shared/defiSnapshot';

export async function getDefiSnapshot(owner: Owner): Promise<DefiSnapshot> {
  /* The action-item headlines are rendered here, on the server, so the reader's
     display currency has to reach this far — the client receives finished
     strings and cannot convert them afterwards. */
  const [overviews, fx] = await Promise.all([
    readDefiOverviews(owner),
    readDisplayFx(owner),
  ]);
  const actionItems = deriveFromOverviews(overviews, fx);

  const facts: DefiChainFacts[] = [
    {
      chain: 'flare',
      totalUsd: latestTotalUsd(overviews.flare?.history ?? null),
      positionCount: countFlarePositions(overviews.flare),
      /* Flare's series predates the generic recorder, so its growth arrives in
         its own shape and is mapped rather than re-derived. See
         `flareGrowthAsDefiGrowth` for what that mapping refuses to invent. */
      growth: flareGrowthAsDefiGrowth(overviews.flare?.history.growth ?? null),
    },
    {
      chain: 'xpr',
      totalUsd: latestTotalUsd(overviews.xpr?.history ?? null),
      positionCount: countXprPositions(overviews.xpr),
      growth: overviews.xpr?.history.growth ?? null,
    },
    {
      chain: 'xrp',
      totalUsd: latestTotalUsd(overviews.xrp?.history ?? null),
      positionCount: countXrpPositions(overviews.xrp),
      growth: overviews.xrp?.history.growth ?? null,
    },
    {
      chain: 'ethereum',
      totalUsd: latestTotalUsd(overviews.ethereum?.history ?? null),
      positionCount: countAavePositions(overviews.ethereum?.positions ?? []),
      growth: overviews.ethereum?.history.growth ?? null,
    },
  ];

  return buildDefiSnapshot(facts, actionItems, unreadFromOverviews(overviews));
}
