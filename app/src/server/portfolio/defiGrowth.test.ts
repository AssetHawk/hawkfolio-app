import { describe, expect, it } from 'vitest';

import type { DefiHistoryPoint, DefiSnapshotAsset } from '@/shared/portfolio';
import { computeDefiGrowth } from './defiGrowth';

function point(day: string, assets: DefiSnapshotAsset[]): DefiHistoryPoint {
  const priced = assets.every((a) => a.priceUsd !== null);
  return {
    day,
    takenAt: `${day}T00:00:00.000Z`,
    assets,
    totalUsd: priced ? assets.reduce((sum, a) => sum + a.quantity * (a.priceUsd ?? 0), 0) : null,
  };
}

const asset = (symbol: string, quantity: number, priceUsd: number | null = 1): DefiSnapshotAsset => ({
  symbol,
  quantity,
  priceUsd,
});

describe('computeDefiGrowth', () => {
  it('returns null with fewer than two days', () => {
    expect(computeDefiGrowth([])).toBeNull();
    expect(computeDefiGrowth([point('2026-01-01', [asset('XPR', 100)])])).toBeNull();
  });

  it('splits a pure quantity gain entirely into the quantity half', () => {
    const growth = computeDefiGrowth([
      point('2026-01-01', [asset('XPR', 1_000, 0.005)]),
      point('2026-01-08', [asset('XPR', 1_100, 0.005)]),
    ])!;

    expect(growth.assets).toEqual([
      { symbol: 'XPR', quantityDelta: 100, quantityUsd: 0.5, priceUsd: 0 },
    ]);
    expect(growth.quantityUsd).toBe(0.5);
    expect(growth.priceUsd).toBe(0);
    expect(growth.totalUsd).toBe(0.5);
  });

  it('splits a pure price move entirely into the price half', () => {
    const growth = computeDefiGrowth([
      point('2026-01-01', [asset('XPR', 1_000, 0.005)]),
      point('2026-01-08', [asset('XPR', 1_000, 0.006)]),
    ])!;

    expect(growth.quantityUsd).toBe(0);
    expect(growth.priceUsd).toBe(1);
    expect(growth.totalUsd).toBe(1);
  });

  /**
   * The property the whole panel rests on. If the two halves ever failed to add
   * back to the total there would be an unexplained residual on screen.
   */
  it('halves always sum to the total, and rows sum to the halves', () => {
    const growth = computeDefiGrowth([
      point('2026-01-01', [asset('XPR', 1_234.5, 0.0071), asset('LOAN', 12.25, 0.41)]),
      point('2026-02-03', [asset('XPR', 1_501.75, 0.0083), asset('LOAN', 11.5, 0.37)]),
    ])!;

    const rowQuantity = growth.assets.reduce((sum, a) => sum + (a.quantityUsd ?? 0), 0);
    const rowPrice = growth.assets.reduce((sum, a) => sum + (a.priceUsd ?? 0), 0);

    expect(rowQuantity).toBeCloseTo(growth.quantityUsd!, 10);
    expect(rowPrice).toBeCloseTo(growth.priceUsd!, 10);
    expect(growth.quantityUsd! + growth.priceUsd!).toBeCloseTo(growth.totalUsd!, 10);
  });

  it('measures the span in calendar days between the two recorded days', () => {
    const growth = computeDefiGrowth([
      point('2026-01-01', [asset('XPR', 1)]),
      point('2026-01-15', [asset('XPR', 1)]),
    ])!;
    expect(growth.spanDays).toBe(14);
    expect(growth.from).toBe('2026-01-01');
    expect(growth.to).toBe('2026-01-15');
  });

  it('never reports a zero-day span, even when both points land on one day', () => {
    const growth = computeDefiGrowth([
      point('2026-01-01', [asset('XPR', 1)]),
      point('2026-01-01', [asset('XPR', 2)]),
    ])!;
    expect(growth.spanDays).toBe(1);
  });

  it('compares the ends of the series, ignoring the days between', () => {
    const growth = computeDefiGrowth([
      point('2026-01-01', [asset('XPR', 100, 1)]),
      point('2026-01-02', [asset('XPR', 9_999, 9)]),
      point('2026-01-03', [asset('XPR', 150, 1)]),
    ])!;
    expect(growth.assets[0].quantityDelta).toBe(50);
    expect(growth.totalUsd).toBe(50);
  });

  /* --- assets appearing and disappearing --- */

  it('values an asset that only appears later without needing a starting price', () => {
    const growth = computeDefiGrowth([
      point('2026-01-01', [asset('XPR', 100, 0.005)]),
      point('2026-01-08', [asset('XPR', 100, 0.005), asset('FOO', 10, 2)]),
    ])!;

    const foo = growth.assets.find((a) => a.symbol === 'FOO')!;
    expect(foo).toEqual({ symbol: 'FOO', quantityDelta: 10, quantityUsd: 20, priceUsd: 0 });
    expect(growth.pricingGap).toBeNull();
    expect(growth.totalUsd).toBe(20);
  });

  it('keeps an exited asset in the breakdown rather than dropping it', () => {
    const growth = computeDefiGrowth([
      point('2026-01-01', [asset('XPR', 100, 0.005), asset('FOO', 10, 2)]),
      point('2026-01-08', [asset('XPR', 100, 0.005)]),
    ])!;

    const foo = growth.assets.find((a) => a.symbol === 'FOO')!;
    expect(foo.quantityDelta).toBe(-10);
  });

  it('withholds dollars when an asset left without a recorded exit price', () => {
    const growth = computeDefiGrowth([
      point('2026-01-01', [asset('FOO', 10, 2)]),
      point('2026-01-08', [asset('XPR', 100, 0.005)]),
    ])!;

    expect(growth.totalUsd).toBeNull();
    expect(growth.quantityUsd).toBeNull();
    expect(growth.priceUsd).toBeNull();
    expect(growth.totalPct).toBeNull();
    // The refusal names the asset that caused it, never just "unavailable".
    expect(growth.pricingGap).toContain('FOO');
  });

  it('still reports every token delta when the dollars are withheld', () => {
    const growth = computeDefiGrowth([
      point('2026-01-01', [asset('FOO', 10, 2), asset('XPR', 100, 0.005)]),
      point('2026-01-08', [asset('XPR', 140, 0.005)]),
    ])!;

    expect(growth.assets.map((a) => [a.symbol, a.quantityDelta])).toEqual([
      ['XPR', 40],
      ['FOO', -10],
    ]);
  });

  /* --- missing prices --- */

  it('withholds dollars when a price was missing on the earlier day', () => {
    const growth = computeDefiGrowth([
      point('2026-01-01', [asset('XPR', 100, null)]),
      point('2026-01-08', [asset('XPR', 120, 0.005)]),
    ])!;

    expect(growth.totalUsd).toBeNull();
    expect(growth.pricingGap).toContain('XPR');
    // The quantity half needed only the later price, so it is still known.
    expect(growth.assets[0].quantityUsd).toBe(0.1);
    expect(growth.assets[0].priceUsd).toBeNull();
  });

  it('does not need any price when nothing moved and nothing was held', () => {
    const growth = computeDefiGrowth([
      point('2026-01-01', [asset('XPR', 0, null)]),
      point('2026-01-08', [asset('XPR', 0, null)]),
    ])!;

    expect(growth.assets[0]).toEqual({
      symbol: 'XPR',
      quantityDelta: 0,
      quantityUsd: 0,
      priceUsd: 0,
    });
    expect(growth.totalUsd).toBe(0);
    expect(growth.pricingGap).toBeNull();
  });

  /* --- percentage --- */

  it('takes the percentage against the value it started from', () => {
    const growth = computeDefiGrowth([
      point('2026-01-01', [asset('XPR', 1_000, 0.01)]), // $10 base
      point('2026-01-08', [asset('XPR', 1_100, 0.01)]), // +$1
    ])!;
    expect(growth.totalPct).toBe(10);
  });

  it('withholds the percentage rather than dividing by a zero base', () => {
    const growth = computeDefiGrowth([
      point('2026-01-01', [asset('XPR', 0, 0.01)]),
      point('2026-01-08', [asset('XPR', 500, 0.01)]),
    ])!;
    expect(growth.totalUsd).toBe(5);
    expect(growth.totalPct).toBeNull();
  });

  /* --- ordering --- */

  it('leads with the largest quantity move, not the largest dollar move', () => {
    const growth = computeDefiGrowth([
      point('2026-01-01', [asset('SMALL', 1, 10_000), asset('BIG', 1_000, 0.01)]),
      point('2026-01-08', [asset('SMALL', 2, 10_000), asset('BIG', 5_000, 0.01)]),
    ])!;
    expect(growth.assets.map((a) => a.symbol)).toEqual(['BIG', 'SMALL']);
  });

  /* --- signs --- */

  it('reports a loss as a negative total rather than an absolute value', () => {
    const growth = computeDefiGrowth([
      point('2026-01-01', [asset('XPR', 1_000, 0.01)]),
      point('2026-01-08', [asset('XPR', 900, 0.008)]),
    ])!;

    // quantity: (900−1000)×0.008 = −0.8 ; price: 1000×(0.008−0.01) = −2
    expect(growth.quantityUsd).toBe(-0.8);
    expect(growth.priceUsd).toBe(-2);
    expect(growth.totalUsd).toBe(-2.8);
    expect(growth.totalPct).toBe(-28);
  });
});
