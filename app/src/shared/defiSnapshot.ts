/**
 * The DeFi footprint, one card per chain.
 *
 * A summary layer over readers that already did the work. Nothing here reads a
 * chain, prices an asset or computes a growth split: `computeDefiGrowth` and
 * `computeGrowth` produced those, and this module's only jobs are counting
 * positions, picking the latest recorded total, and deciding which chains are
 * worth a card at all.
 *
 * Three judgements are worth stating out loud, because each one had an easier
 * and worse alternative:
 *
 * - **`totalUsd` is the latest *recorded* day, not a fresh sum.** Every chain
 *   page records its footprint as it reads it, so the newest point is minutes
 *   old at most, and it is the same figure the growth split is measured against.
 *   Summing live positions here instead would put a number on the overview that
 *   disagrees with the chain page's own history by a rounding of prices, which is
 *   the kind of small disagreement that costs a reader their trust in both.
 * - **Null totals stay null.** A chain whose day was recorded without a price
 *   shows an em dash, exactly as `DefiGrowthPanel` does. A zero would say "you
 *   have nothing here", which is a different and false statement.
 * - **A chain with no positions gets no card.** Not an empty card, not a zero —
 *   nothing. An XPR-only portfolio is not missing three chains; it has one.
 */

import type { DefiActionChain, DefiActionItem, UnreadChain } from '@/shared/defiActionItems';
import type {
  AaveWalletPosition,
  DefiGrowth,
  DefiHistory,
  FlareGrowth,
  FlareHistory,
  FlareStakingOverview,
  XprDefiOverview,
  XrpDefiOverview,
} from '@/shared/portfolio';

export interface DefiChainSnapshot {
  chain: DefiActionChain;
  label: string;
  /** Latest recorded footprint in USD. Null when that day had no price. */
  totalUsd: number | null;
  /** Positions the chain's own page lists for this owner. Never a dollar count. */
  positionCount: number;
  /** Null until a second day is recorded — there is nothing to compare against. */
  growth: DefiGrowth | null;
  actionItemCount: number;
  href: string;
}

export interface DefiSnapshot {
  /** Only chains carrying something. Largest footprint first. */
  chains: DefiChainSnapshot[];
  actionItems: DefiActionItem[];
  /**
   * Chains whose conditions are not fully represented in `actionItems`.
   *
   * Carried all the way to the panel rather than resolved here, because the
   * only honest thing to do with it is say it out loud. An empty `actionItems`
   * with a non-empty `unread` is *not* a clear board, and the panel must render
   * even when `chains` is empty for exactly that case — a total read failure
   * leaves no cards and no items, which is the moment the reader most needs to
   * be told something rather than nothing.
   */
  unread: UnreadChain[];
}

/** Name and destination per chain. One place, so a card and an item agree. */
export const DEFI_CHAIN_META: Record<DefiActionChain, { label: string; href: string }> = {
  flare: { label: 'Flare', href: '/defi/flare' },
  xpr: { label: 'XPR Network', href: '/defi/xpr' },
  xrp: { label: 'XRP Ledger', href: '/defi/xrp' },
  ethereum: { label: 'Ethereum', href: '/defi/ethereum' },
};

/** The newest recorded total, or null when the newest day had no price. */
export function latestTotalUsd(history: DefiHistory | FlareHistory | null): number | null {
  const latest = history?.points.at(-1);
  return latest?.totalUsd ?? null;
}

/**
 * `FlareGrowth` in the generic shape.
 *
 * Flare's series predates the generic recorder and stores a column per asset, so
 * its growth arrives with the two token deltas and a *combined* dollar split
 * rather than one split per asset. Converging the stores would mean migrating
 * days the chain can no longer reproduce, so the mapping happens here instead —
 * and the per-asset dollars come out **null**, not apportioned. Splitting a
 * combined figure between FLR and FXRP by any rule available here would be an
 * invented attribution, and the card does not show per-asset dollars anyway.
 */
export function flareGrowthAsDefiGrowth(growth: FlareGrowth | null): DefiGrowth | null {
  if (!growth) return null;

  const assets = [
    { symbol: 'FLR', quantityDelta: growth.flrDelta },
    { symbol: 'FXRP', quantityDelta: growth.fxrpDelta },
  ]
    .filter((asset) => asset.quantityDelta !== 0)
    .sort((a, b) => Math.abs(b.quantityDelta) - Math.abs(a.quantityDelta))
    .map((asset) => ({ ...asset, quantityUsd: null, priceUsd: null }));

  return {
    spanDays: growth.spanDays,
    from: growth.from,
    to: growth.to,
    assets,
    quantityUsd: growth.quantityUsd,
    priceUsd: growth.priceUsd,
    totalUsd: growth.totalUsd,
    totalPct: growth.totalPct,
    pricingGap: null,
  };
}

/**
 * Positions on Flare.
 *
 * "Position" means a row the Flare page lists, which is why delegation, liquid
 * staking and Kinetic lending all count: each is capital doing a job, and none
 * shows up as a separate balance. Wrapped and unwrapped FLR deliberately do not
 * count — they are a wallet balance, and counting them would make every Flare
 * wallet look like it had a DeFi position it does not have.
 */
export function countFlarePositions(flare: FlareStakingOverview | null): number {
  if (!flare) return 0;

  let count = 0;
  for (const position of flare.positions) {
    count += position.delegates.length;
    count += position.validatorStakes.length;
    count += position.fxrpVaults.length;
    count += position.fassetPools.length;
    if (position.sflr > 0) count += 1;
  }
  for (const wallet of flare.pools.wallets) {
    count += wallet.positions.length;
  }
  // Lending counts per market row, not per market: a USD₮0 deposit and a USDC.e
  // borrow are two things to keep an eye on, and the Kinetic section lists them
  // as two rows. Markets this account has merely touched never reach here — the
  // reader drops any row with neither a deposit nor a debt.
  for (const position of flare.kinetic?.positions ?? []) {
    for (const group of position.groups) count += group.rows.length;
  }
  return count;
}

/** Positions on XPR: lending, staking, farms, LOAN locks and Snipverse stake. */
export function countXprPositions(xpr: XprDefiOverview | null): number {
  if (!xpr) return 0;

  let count = 0;
  for (const position of xpr.positions) {
    /* A market row with neither a deposit nor a debt is a market this account
       has merely touched, not a position it holds. Counted on the quantities,
       not the dollars: an unpriced deposit is still a deposit. */
    count += position.markets.filter(
      (market) => market.supplied > 0 || market.borrowed > 0
    ).length;
  }
  count += xpr.staking.accounts.filter((account) => account.stakedXpr > 0).length;
  for (const farm of xpr.farms.positions) {
    count += farm.stakes.filter((stake) => stake.staked > 0).length;
  }
  for (const position of xpr.loanStaking.positions) count += position.locks.length;
  /* Staked SNIPS only. Liquid SNIPS is a wallet balance, and counting it would
     give a DeFi card to an account that merely holds the token — the same line
     wrapped FLR is on. Counted per account rather than per stake row: `snipstke`
     keeps a row after it is emptied, so `stakeCount` would keep reporting a
     position that was closed. */
  count += xpr.snipverse.accounts.filter((account) => account.staked > 0).length;
  return count;
}

/** Positions on the XRP Ledger: AMM pools this owner holds LP tokens in. */
export function countXrpPositions(xrp: XrpDefiOverview | null): number {
  if (!xrp) return 0;
  return xrp.positions.reduce((sum, position) => sum + position.pools.length, 0);
}

/** Positions on Ethereum: Aave accounts carrying collateral or debt. */
export function countAavePositions(positions: AaveWalletPosition[]): number {
  return positions.filter(
    (position) => position.collateralUsd > 0 || position.debtUsd > 0
  ).length;
}

/** One chain's facts, before the label, link and item count are attached. */
export interface DefiChainFacts {
  chain: DefiActionChain;
  totalUsd: number | null;
  positionCount: number;
  growth: DefiGrowth | null;
}

/**
 * Assemble the snapshot.
 *
 * Ordered by footprint, largest first, with unpriced chains after priced ones
 * and ties broken by chain key — a card must not swap places with another
 * between two refetches just because both are unpriced.
 */
export function buildDefiSnapshot(
  facts: DefiChainFacts[],
  actionItems: DefiActionItem[],
  /**
   * Required, not defaulted. A default of `[]` would make every future call
   * site silently claim a complete read, which is the exact failure this
   * parameter was added to end.
   */
  unread: UnreadChain[]
): DefiSnapshot {
  const chains = facts
    .filter((chain) => chain.positionCount > 0)
    .map((chain) => ({
      ...chain,
      ...DEFI_CHAIN_META[chain.chain],
      actionItemCount: actionItems.filter((item) => item.chain === chain.chain).length,
    }))
    .sort((a, b) => {
      if (a.totalUsd === null && b.totalUsd === null) return a.chain < b.chain ? -1 : 1;
      if (a.totalUsd === null) return 1;
      if (b.totalUsd === null) return -1;
      if (a.totalUsd !== b.totalUsd) return b.totalUsd - a.totalUsd;
      return a.chain < b.chain ? -1 : 1;
    });

  /* Items for a chain with no card would be unreachable, and an unreachable
     warning is worse than none: the reader is told something is wrong and given
     nowhere to look. In practice a condition implies a position, so this filter
     is a guard rather than a behaviour. */
  const shown = new Set(chains.map((chain) => chain.chain));
  const visible = actionItems.filter((item) => shown.has(item.chain));

  /* Dropping an item has to be *reported*, not just done. This filter is not
     supposed to fire, and the day it does — a condition on a chain the position
     count missed — the old behaviour was to remove a warning and say nothing.
     Anything it swallows now arrives as a partial read on that chain, which is
     what it is: conditions exist and are not on this list. */
  const dropped = actionItems
    .filter((item) => !shown.has(item.chain))
    .map((item) => item.chain);

  const reported = new Map(unread.map((entry) => [entry.chain, entry]));
  for (const chain of dropped) {
    if (!reported.has(chain)) reported.set(chain, { chain, whole: false });
  }

  return { chains, actionItems: visible, unread: [...reported.values()] };
}
