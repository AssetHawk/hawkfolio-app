import { describe, expect, it } from 'vitest';

import { MILESTONE_TYPES, qualifyingMilestones, type MilestoneFacts } from './milestones';

function facts(overrides: Partial<MilestoneFacts> = {}): MilestoneFacts {
  return {
    totalValue: 0,
    positions: 0,
    hasWallet: false,
    trackedDays: 0,
    largestChainDefiUsd: null,
    defiChains: 0,
    assetClasses: 0,
    ...overrides,
  };
}

describe('qualifyingMilestones', () => {
  it('qualifies for nothing on an empty account', () => {
    expect(qualifyingMilestones(facts())).toEqual([]);
  });

  it('treats no history as no value rather than throwing', () => {
    expect(qualifyingMilestones(facts({ totalValue: null }))).toEqual([]);
  });

  it('qualifies at exactly a threshold', () => {
    expect(qualifyingMilestones(facts({ totalValue: 10_000 }))).toEqual(['net_worth_10k']);
  });

  it('does not qualify a cent below a threshold', () => {
    expect(qualifyingMilestones(facts({ totalValue: 9_999.99 }))).toEqual([]);
  });

  it('includes every lower value threshold once crossed', () => {
    expect(qualifyingMilestones(facts({ totalValue: 2_000_000 }))).toEqual([
      'net_worth_1m',
      'net_worth_100k',
      'net_worth_10k',
    ]);
  });

  it('returns results in significance order, most significant first', () => {
    const all = qualifyingMilestones(
      facts({
        totalValue: 5_000_000,
        positions: 120,
        hasWallet: true,
        trackedDays: 900,
        largestChainDefiUsd: 400_000,
        defiChains: 4,
        assetClasses: 5,
      })
    );
    expect(all).toEqual([...MILESTONE_TYPES]);
  });

  it('requires a full year of tracking', () => {
    expect(qualifyingMilestones(facts({ trackedDays: 364 }))).toEqual([]);
    expect(qualifyingMilestones(facts({ trackedDays: 365 }))).toEqual(['first_year_anniversary']);
  });

  it('counts a hundred positions, not ninety-nine', () => {
    expect(qualifyingMilestones(facts({ positions: 99 }))).toEqual([]);
    expect(qualifyingMilestones(facts({ positions: 100 }))).toEqual(['hundred_positions']);
  });

  it('qualifies on a first connected wallet', () => {
    expect(qualifyingMilestones(facts({ hasWallet: true }))).toEqual(['first_wallet_connected']);
  });

  it('ignores a negative total rather than firing on it', () => {
    // A debt-heavy reading can go below zero; there is nothing to celebrate there.
    expect(qualifyingMilestones(facts({ totalValue: -50_000 }))).toEqual([]);
  });

  it('is a closed set of eleven', () => {
    // The point of enumerating: adding a type is a deliberate act, and the store's
    // schema enum plus this assertion both have to be updated for it to happen.
    expect(MILESTONE_TYPES).toHaveLength(11);
    expect(new Set(MILESTONE_TYPES).size).toBe(11);
  });

  it('fires on three priced asset classes, not two', () => {
    expect(qualifyingMilestones(facts({ assetClasses: 2 }))).toEqual([]);
    expect(qualifyingMilestones(facts({ assetClasses: 3 }))).toEqual(['three_asset_classes']);
  });

  it('keeps firing above three classes rather than only at exactly three', () => {
    expect(qualifyingMilestones(facts({ assetClasses: 6 }))).toEqual(['three_asset_classes']);
  });

  it('ranks three chains above three classes when both are true at once', () => {
    // Deploying capital on three chains is something the owner did; holding
    // three classes can arrive with a single wallet. The louder one wins.
    expect(qualifyingMilestones(facts({ defiChains: 3, assetClasses: 3 }))).toEqual([
      'defi_three_chains',
      'three_asset_classes',
      'first_defi_position',
    ]);
  });
});

describe('qualifyingMilestones, DeFi rules', () => {
  it('fires nothing on an unmeasured footprint', () => {
    // Null is "no chain has a priced day", which is not a $0 footprint and must
    // not be treated as a measurement at all.
    expect(qualifyingMilestones(facts({ largestChainDefiUsd: null }))).toEqual([]);
  });

  it('fires on a single chain crossing $10k, then $100k', () => {
    expect(qualifyingMilestones(facts({ largestChainDefiUsd: 9_999 }))).toEqual([]);
    expect(qualifyingMilestones(facts({ largestChainDefiUsd: 10_000 }))).toEqual([
      'defi_footprint_10k',
    ]);
    expect(qualifyingMilestones(facts({ largestChainDefiUsd: 250_000 }))).toEqual([
      'defi_footprint_100k',
      'defi_footprint_10k',
    ]);
  });

  it('does not need chains counted to fire on a footprint', () => {
    // The two facts come from the same read, but the dollar rules deliberately do
    // not depend on the chain count — a single large chain is the common case.
    expect(qualifyingMilestones(facts({ largestChainDefiUsd: 100_000, defiChains: 1 }))).toEqual([
      'defi_footprint_100k',
      'defi_footprint_10k',
      'first_defi_position',
    ]);
  });

  it('fires the first position on any chain, priced or not', () => {
    expect(qualifyingMilestones(facts({ defiChains: 1 }))).toEqual(['first_defi_position']);
  });

  it('fires on three chains, not two', () => {
    expect(qualifyingMilestones(facts({ defiChains: 2 }))).toEqual(['first_defi_position']);
    expect(qualifyingMilestones(facts({ defiChains: 3 }))).toEqual([
      'defi_three_chains',
      'first_defi_position',
    ]);
  });
});
