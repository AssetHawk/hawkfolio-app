import { describe, expect, it } from 'vitest';

import { collateralDrops, type CollateralInput } from './loanRisk';

/**
 * The reference case, worked by hand so the test is checking arithmetic rather
 * than agreeing with itself: $1,000 of XPR at a 0.6 collateral factor is a $600
 * limit, against $300 of XUSDC debt. Health factor 2.0. XPR has to fall until
 * `600 × (1 − d) = 300`, i.e. by 50% — which is also `1 − 1/HF`, the identity
 * the module's docblock claims for the single-collateral case.
 */
const XPR: CollateralInput = {
  symbol: 'XPR',
  suppliedUsd: 1000,
  borrowedUsd: 0,
  collateralFactor: 0.6,
};
const DEBT: CollateralInput = {
  symbol: 'XUSDC',
  suppliedUsd: null,
  borrowedUsd: 300,
  collateralFactor: 0.8,
};

describe('collateralDrops', () => {
  it('matches 1 − 1/HF for a single collateral against an unrelated debt', () => {
    const drops = collateralDrops([XPR, DEBT], 600, 300);
    expect(drops).toHaveLength(1);
    expect(drops[0].symbol).toBe('XPR');
    expect(drops[0].dropPct).toBeCloseTo(50, 9);
    expect(drops[0].limitContributionUsd).toBeCloseTo(600, 9);
  });

  it('returns nothing when nothing is borrowed', () => {
    // No debt means no threshold. A distance to an event that cannot happen is
    // not zero, it is absent.
    expect(collateralDrops([XPR], 600, 0)).toEqual([]);
  });

  it('splits the fall across two collaterals by their weighted contribution', () => {
    // $600 from XPR and $400 from XBTC, $800 borrowed: $200 of headroom. XPR
    // alone must fall 200/600 = 33.3%; XBTC alone 200/400 = 50%.
    const xbtc: CollateralInput = {
      symbol: 'XBTC',
      suppliedUsd: 500,
      borrowedUsd: 0,
      collateralFactor: 0.8,
    };
    const drops = collateralDrops([XPR, xbtc], 1000, 800);
    expect(drops.map((d) => d.symbol)).toEqual(['XPR', 'XBTC']);
    expect(drops[0].dropPct).toBeCloseTo(100 / 3, 9);
    expect(drops[1].dropPct).toBeCloseTo(50, 9);
  });

  it('sorts most sensitive first regardless of input order', () => {
    const xbtc: CollateralInput = {
      symbol: 'XBTC',
      suppliedUsd: 500,
      borrowedUsd: 0,
      collateralFactor: 0.8,
    };
    const drops = collateralDrops([xbtc, XPR], 1000, 800);
    expect(drops[0].symbol).toBe('XPR');
  });

  it('reports null when a fall in one asset alone cannot reach the threshold', () => {
    // XPR contributes $600 of a $1,000 limit against $300 of debt. Even XPR
    // going to zero leaves $400 of limit against $300 owed. There is no answer,
    // and 100% would be the wrong one.
    const xbtc: CollateralInput = {
      symbol: 'XBTC',
      suppliedUsd: 500,
      borrowedUsd: 0,
      collateralFactor: 0.8,
    };
    const drops = collateralDrops([XPR, xbtc], 1000, 300);
    expect(drops.find((d) => d.symbol === 'XPR')?.dropPct).toBeNull();
    expect(drops.find((d) => d.symbol === 'XBTC')?.dropPct).toBeNull();
  });

  it('puts the unreachable assets last, largest contribution first', () => {
    const small: CollateralInput = {
      symbol: 'XLTC',
      suppliedUsd: 100,
      borrowedUsd: 0,
      collateralFactor: 0.5,
    };
    // $600 + $50 = $650 limit against $610 of debt: $40 of headroom. XPR needs
    // 6.67%; XLTC's whole $50 contribution cannot cover the $40 gap... it can,
    // at 80%. Use a smaller one to force the unreachable case.
    const drops = collateralDrops([XPR, small], 650, 610);
    expect(drops[0].symbol).toBe('XPR');
    expect(drops[0].dropPct).toBeCloseTo((40 / 600) * 100, 9);
    expect(drops[1].dropPct).toBeCloseTo(80, 9);
  });

  it('treats an exactly-100% fall as reachable, not as unreachable', () => {
    // Boundary. $600 from XPR plus $200 from XUSDC is an $800 limit against $200
    // of debt, so the headroom is exactly XPR's whole contribution: XPR going to
    // zero lands precisely on the threshold. `<=` vs `<` here is the difference
    // between printing 100% and printing "cannot".
    const stable: CollateralInput = {
      symbol: 'XUSDC',
      suppliedUsd: 250,
      borrowedUsd: 200,
      collateralFactor: 0.8,
    };
    const drops = collateralDrops([XPR, stable], 800, 200);
    expect(drops.find((d) => d.symbol === 'XPR')?.dropPct).toBeCloseTo(100, 9);
  });

  it('damps the drop when the same asset is both collateral and debt', () => {
    // $1,000 of XPR supplied at 0.6 and $200 of XPR borrowed. Sensitivity is
    // 600 − 200 = 400, not 600: a falling XPR price shrinks the debt too.
    // Headroom 600 − 200 = 400, so it takes a 100% fall, not 66.7%.
    const both: CollateralInput = {
      symbol: 'XPR',
      suppliedUsd: 1000,
      borrowedUsd: 200,
      collateralFactor: 0.6,
    };
    const drops = collateralDrops([both], 600, 200);
    expect(drops[0].dropPct).toBeCloseTo(100, 9);
  });

  it('reports no threshold when the debt in an asset outweighs its weighted collateral', () => {
    // Borrowing more XPR than the collateral factor credits means a falling XPR
    // price *improves* the position. There is no drop that liquidates it, and
    // saying "0%" or "100%" would both be wrong.
    const inverted: CollateralInput = {
      symbol: 'XPR',
      suppliedUsd: 1000,
      borrowedUsd: 700,
      collateralFactor: 0.6,
    };
    const drops = collateralDrops([inverted], 600, 700);
    expect(drops).toHaveLength(1);
    expect(drops[0].dropPct).toBeNull();
  });

  it('reports zero for an account already past the threshold', () => {
    // Health factor below 1. No fall is needed to reach the threshold because it
    // has already been reached; the honest answer is 0, not a negative distance.
    const drops = collateralDrops([XPR], 600, 700);
    expect(drops[0].dropPct).toBe(0);
  });

  it('skips markets with no oracle price', () => {
    // Their collateral is already missing from the limit passed in. Including
    // them would derive a distance from a subset of the collateral.
    const unpriced: CollateralInput = {
      symbol: 'XUST',
      suppliedUsd: null,
      borrowedUsd: null,
      collateralFactor: 0.5,
    };
    const drops = collateralDrops([XPR, unpriced], 600, 300);
    expect(drops.map((d) => d.symbol)).toEqual(['XPR']);
  });

  it('skips markets with a zero collateral factor', () => {
    // A deposit-only market — usually a wind-down. Its price cannot move the
    // limit at all, so it has no distance to report.
    const noCollateral: CollateralInput = {
      symbol: 'XLUNA',
      suppliedUsd: 5000,
      borrowedUsd: 0,
      collateralFactor: 0,
    };
    const drops = collateralDrops([XPR, noCollateral], 600, 300);
    expect(drops.map((d) => d.symbol)).toEqual(['XPR']);
  });

  it('skips a market that is only borrowed, never supplied', () => {
    const drops = collateralDrops([DEBT], 0, 300);
    expect(drops).toEqual([]);
  });

  it('carries the collateral factor and contribution through for display', () => {
    const drops = collateralDrops([XPR], 600, 300);
    expect(drops[0].collateralFactor).toBe(0.6);
    expect(drops[0].limitContributionUsd).toBeCloseTo(600, 9);
  });

  it('handles an empty market list', () => {
    expect(collateralDrops([], 0, 100)).toEqual([]);
  });
});
