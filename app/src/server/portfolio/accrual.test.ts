import { describe, expect, it } from 'vitest';

import {
  computeAccrualForecast,
  daysBetween,
  median,
  MIN_SAMPLES,
  type AccrualKeyMeta,
  type AccrualReading,
} from './accrual';

const META: Record<string, AccrualKeyMeta> = {
  flr: { label: 'FLR', priceUsd: 0.006 },
};

/** `days` readings one calendar day apart, growing by `perDay` tokens each. */
function steady(days: number, perDay: number, start = 1000): AccrualReading[] {
  return Array.from({ length: days }, (_, i) => ({
    day: `2026-08-${String(i + 1).padStart(2, '0')}`,
    quantities: { flr: start + perDay * i },
  }));
}

describe('daysBetween', () => {
  it('counts calendar days', () => {
    expect(daysBetween('2026-08-01', '2026-08-06')).toBe(5);
    expect(daysBetween('2026-08-06', '2026-08-06')).toBe(0);
  });

  it('crosses a month boundary', () => {
    expect(daysBetween('2026-01-30', '2026-02-02')).toBe(3);
  });

  it('goes negative backwards, so a bad ordering is detectable', () => {
    expect(daysBetween('2026-08-06', '2026-08-01')).toBe(-5);
  });
});

describe('median', () => {
  it('takes the middle of an odd count', () => {
    expect(median([3, 1, 2])).toBe(2);
  });

  it('averages the two middles of an even count', () => {
    expect(median([1, 2, 3, 4])).toBe(2.5);
  });

  it('is unmoved by one extreme value, which is why it is used', () => {
    expect(median([1, 1, 1, 1, 10_000])).toBe(1);
  });
});

describe('computeAccrualForecast', () => {
  it('measures a steady rate and projects it', () => {
    const result = computeAccrualForecast(steady(5, 10), META)!;
    expect(result.samples).toBe(4);
    expect(result.spanDays).toBe(4);
    // 10 tokens/day at $0.006.
    expect(result.usdPerDay).toBeCloseTo(0.06, 6);
    expect(result.slowestUsdPerDay).toBeCloseTo(0.06, 6);
    expect(result.fastestUsdPerDay).toBeCloseTo(0.06, 6);
  });

  it('starts the realized series at zero and accumulates at the latest price', () => {
    const { history } = computeAccrualForecast(steady(5, 10), META)!;
    expect(history[0]).toEqual({ day: '2026-08-01', usd: 0 });
    // 40 tokens gained by the last day.
    expect(history.at(-1)!.usd).toBeCloseTo(0.24, 6);
  });

  it('refuses fewer than MIN_SAMPLES intervals', () => {
    expect(computeAccrualForecast(steady(MIN_SAMPLES, 10), META)).toBeNull();
    expect(computeAccrualForecast(steady(MIN_SAMPLES + 1, 10), META)).not.toBeNull();
  });

  it('divides by calendar days, not by readings, across a recording gap', () => {
    // A missed day must not read as a day that earned double.
    const readings: AccrualReading[] = [
      { day: '2026-08-01', quantities: { flr: 1000 } },
      { day: '2026-08-02', quantities: { flr: 1010 } },
      { day: '2026-08-03', quantities: { flr: 1020 } },
      { day: '2026-08-05', quantities: { flr: 1040 } },
    ];
    const result = computeAccrualForecast(readings, META)!;
    expect(result.samples).toBe(3);
    expect(result.usdPerDay).toBeCloseTo(0.06, 6);
    expect(result.fastestUsdPerDay).toBeCloseTo(0.06, 6);
  });

  it('does not let one deposit day set the published rate', () => {
    const readings = steady(6, 10);
    // A transfer in on day 4 — indistinguishable from a reward on chain.
    for (let i = 3; i < readings.length; i += 1) readings[i].quantities.flr += 500_000;
    const result = computeAccrualForecast(readings, META)!;
    // Median holds the honest rate; the spike still shows in the band, because
    // it genuinely happened.
    expect(result.usdPerDay).toBeCloseTo(0.06, 6);
    expect(result.fastestUsdPerDay).toBeGreaterThan(1000);
  });

  it('reports the real spread when days differ', () => {
    const readings: AccrualReading[] = [
      { day: '2026-08-01', quantities: { flr: 1000 } },
      { day: '2026-08-02', quantities: { flr: 1005 } },
      { day: '2026-08-03', quantities: { flr: 1015 } },
      { day: '2026-08-04', quantities: { flr: 1035 } },
    ];
    const result = computeAccrualForecast(readings, META)!;
    expect(result.slowestUsdPerDay).toBeCloseTo(0.03, 6);
    expect(result.fastestUsdPerDay).toBeCloseTo(0.12, 6);
    expect(result.usdPerDay).toBeCloseTo(0.06, 6);
  });

  it('refuses when nothing is measurably accruing', () => {
    expect(computeAccrualForecast(steady(6, 0), META)).toBeNull();
  });

  it('refuses when the balance is shrinking', () => {
    // Spending is real, but it is not yield, and a falling line labelled
    // "projected accrual" would be a lie in both directions.
    expect(computeAccrualForecast(steady(6, -10), META)).toBeNull();
  });

  it('ignores a position that appeared mid-window', () => {
    // Arriving from nothing is a deposit, not accrual.
    const readings = steady(5, 10);
    readings[3].quantities.newbie = 5000;
    readings[4].quantities.newbie = 5000;
    const meta = { ...META, newbie: { label: 'Newbie', priceUsd: 1 } };
    const result = computeAccrualForecast(readings, meta)!;
    expect(result.usdPerDay).toBeCloseTo(0.06, 6);
    expect(result.assets.map((a) => a.label)).toEqual(['FLR']);
  });

  it('names an unpriced position instead of valuing it at zero', () => {
    const readings = steady(5, 10).map((reading, i) => ({
      ...reading,
      quantities: { ...reading.quantities, mystery: 100 + i },
    }));
    const meta = { ...META, mystery: { label: 'Mystery', priceUsd: null } };
    const result = computeAccrualForecast(readings, meta)!;
    expect(result.pricingGap).toBe('Mystery');
    // The dollar figures cover FLR only, so they stay true.
    expect(result.usdPerDay).toBeCloseTo(0.06, 6);
    expect(result.assets.map((a) => a.label)).toEqual(['FLR']);
  });

  it('refuses when nothing tracked has a price', () => {
    const meta = { flr: { label: 'FLR', priceUsd: null } };
    expect(computeAccrualForecast(steady(6, 10), meta)).toBeNull();
  });

  it('merges duplicate days rather than treating them as two observations', () => {
    const readings = [...steady(5, 10), { day: '2026-08-05', quantities: { flr: 1040 } }];
    const result = computeAccrualForecast(readings, META)!;
    expect(result.samples).toBe(4);
  });

  it('keeps a position whose chain missed days, instead of deleting it', () => {
    // The bug this replaced: one key present every day, one present on a
    // subset, and the subset was silently dropped from the forecast entirely.
    // Chains record independently, so absence is an outage, not an exit.
    const readings = steady(6, 10);
    for (const i of [0, 2, 4, 5]) readings[i].quantities.patchy = 100 + i * 2;
    const meta = { ...META, patchy: { label: 'Patchy', priceUsd: 1 } };

    const result = computeAccrualForecast(readings, meta)!;
    expect(result.assets.map((a) => a.label)).toContain('Patchy');
    // 2 tokens per calendar day at $1, plus FLR's $0.06.
    expect(result.usdPerDay).toBeCloseTo(2.06, 6);
  });

  it('carries a missing day forward rather than dropping to zero', () => {
    // A chain that failed to record did not hand the tokens back, so the
    // cumulative line must not have a cliff in it on an outage day.
    const readings = steady(6, 10);
    for (const i of [0, 2, 4, 5]) readings[i].quantities.patchy = 100 + i * 2;
    const meta = { ...META, patchy: { label: 'Patchy', priceUsd: 1 } };

    const { history } = computeAccrualForecast(readings, meta)!;
    // Day index 3 has no `patchy`; it holds day 2's +4 rather than falling.
    expect(history[2].usd).toBeCloseTo(4 + 0.12, 6);
    expect(history[3].usd).toBeCloseTo(4 + 0.18, 6);
  });

  it('measures each position over its own days, not the calendar', () => {
    // `patchy` gains 2 tokens per *calendar* day across a two-day gap. Reading
    // the gap as one step would call it 4 a day and double the forecast.
    const readings = steady(6, 0);
    for (const i of [0, 1, 3, 5]) readings[i].quantities.patchy = 100 + i * 2;
    const meta = { flr: { label: 'FLR', priceUsd: 0 }, patchy: { label: 'Patchy', priceUsd: 1 } };

    const result = computeAccrualForecast(readings, meta)!;
    expect(result.usdPerDay).toBeCloseTo(2, 6);
  });

  it('refuses a key with too few of its own intervals, without refusing the rest', () => {
    const readings = steady(6, 10);
    for (const i of [3, 5]) readings[i].quantities.fresh = 500;
    const meta = { ...META, fresh: { label: 'Fresh', priceUsd: 1 } };

    const result = computeAccrualForecast(readings, meta)!;
    expect(result.assets.map((a) => a.label)).toEqual(['FLR']);
    expect(result.usdPerDay).toBeCloseTo(0.06, 6);
  });

  it('never lets a ratio conversion into the rate', () => {
    // "Converted XPR" is LP and a second token expressed in XPR through a
    // measured pool ratio. It swings by thousands when the ratio moves, with
    // no token arriving — exactly what a yield forecast must not repeat.
    const readings = steady(6, 10).map((reading, i) => ({
      ...reading,
      quantities: { ...reading.quantities, lp: 500_000 + i * 20_000 },
    }));
    const meta = { ...META, lp: { label: 'Converted XPR', priceUsd: 1, derived: true } };

    const result = computeAccrualForecast(readings, meta)!;
    expect(result.usdPerDay).toBeCloseTo(0.06, 6);
    expect(result.assets.map((a) => a.label)).toEqual(['FLR']);
    expect(result.derivedGap).toBe('Converted XPR');
  });

  it('does not let a ratio conversion collapsing cancel the forecast', () => {
    const readings = steady(6, 10).map((reading, i) => ({
      ...reading,
      quantities: { ...reading.quantities, lp: 500_000 - i * 20_000 },
    }));
    const meta = { ...META, lp: { label: 'Converted XPR', priceUsd: 1, derived: true } };

    // Without the exclusion this is -$20,000/day and the whole chart vanishes.
    expect(computeAccrualForecast(readings, meta)!.usdPerDay).toBeCloseTo(0.06, 6);
  });

  it('sums the band across positions rather than pretending to one bad day', () => {
    const readings: AccrualReading[] = [
      { day: '2026-08-01', quantities: { a: 100, b: 100 } },
      { day: '2026-08-02', quantities: { a: 101, b: 105 } },
      { day: '2026-08-03', quantities: { a: 105, b: 106 } },
      { day: '2026-08-04', quantities: { a: 108, b: 110 } },
    ];
    const meta = { a: { label: 'A', priceUsd: 1 }, b: { label: 'B', priceUsd: 1 } };

    const result = computeAccrualForecast(readings, meta)!;
    /* A's slowest day is +1 and B's is +1, but they fell on different days, so
       the +2 floor is a day neither position actually had. That is the point:
       the band is the worst case, not a day from the record. */
    expect(result.slowestUsdPerDay).toBeCloseTo(2, 6);
    expect(result.fastestUsdPerDay).toBeCloseTo(9, 6);
  });

  it('counts measurements, not days, in samples', () => {
    const readings = steady(5, 10).map((reading) => ({
      ...reading,
      quantities: { ...reading.quantities, other: 50 },
    }));
    const meta = { ...META, other: { label: 'Other', priceUsd: 1 } };

    // Four intervals each, over two positions.
    expect(computeAccrualForecast(readings, meta)!.samples).toBe(8);
  });

  it('does not name a flat unpriced position as a pricing gap', () => {
    const readings = steady(5, 10).map((reading) => ({
      ...reading,
      quantities: { ...reading.quantities, still: 100 },
    }));
    const meta = { ...META, still: { label: 'Still', priceUsd: null } };

    expect(computeAccrualForecast(readings, meta)!.pricingGap).toBeNull();
  });

  it('names a value-only position without letting it touch the rate', () => {
    const plain = computeAccrualForecast(steady(5, 10), META)!;
    const disclosed = computeAccrualForecast(steady(5, 10), META, ['Kinetic lending on Flare'])!;

    expect(disclosed.valueOnlyGap).toBe('Kinetic lending on Flare');
    expect(disclosed.usdPerDay).toBe(plain.usdPerDay);
    expect(disclosed.assets).toEqual(plain.assets);
  });

  it('leaves the value-only gap null when there is nothing to disclose', () => {
    expect(computeAccrualForecast(steady(5, 10), META)!.valueOnlyGap).toBeNull();
  });

  /*
   * A validator claim moves FLR out of the reward manager and into the wallet.
   * `readAccrualForecast` sums the two columns before handing them over, and
   * this pins down why: the same five days tracked as one summed key measure a
   * steady 10/day, while tracked as two keys they measure a collapse and a
   * windfall that between them never happened.
   */
  it('reads a claim as no accrual once held and unclaimed are summed', () => {
    // Earning 10/day into the reward manager, claimed on the 4th.
    const held = [1000, 1000, 1000, 1500, 1500];
    const unclaimed = [470, 480, 490, 0, 10];

    const summed: AccrualReading[] = held.map((flr, i) => ({
      day: `2026-08-0${i + 1}`,
      quantities: { flr: flr + unclaimed[i] },
    }));

    const result = computeAccrualForecast(summed, META)!;
    expect(result.usdPerDay).toBeCloseTo(0.06, 6);
    // Every interval is +10, so the band collapses onto the rate.
    expect(result.slowestUsdPerDay).toBeCloseTo(0.06, 6);
    expect(result.fastestUsdPerDay).toBeCloseTo(0.06, 6);

    // The shape that was rejected: two keys, one of which reports −490 in a day.
    const split: AccrualReading[] = held.map((flr, i) => ({
      day: `2026-08-0${i + 1}`,
      quantities: { flr, rewards: unclaimed[i] },
    }));
    const apart = computeAccrualForecast(split, {
      ...META,
      rewards: { label: 'Unclaimed', priceUsd: 0.006 },
    })!;
    expect(apart.slowestUsdPerDay).toBeLessThan(-2);
  });

  it('sorts assets by contribution, largest first', () => {
    const readings: AccrualReading[] = Array.from({ length: 5 }, (_, i) => ({
      day: `2026-08-0${i + 1}`,
      quantities: { flr: 1000 + i, big: 100 + i * 10 },
    }));
    const meta = { ...META, big: { label: 'Big', priceUsd: 1 } };
    const result = computeAccrualForecast(readings, meta)!;
    expect(result.assets.map((a) => a.label)).toEqual(['Big', 'FLR']);
  });
});
