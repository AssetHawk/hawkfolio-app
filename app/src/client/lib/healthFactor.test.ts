/**
 * Tests for the health-factor descriptions and the drop-to-liquidation figure.
 *
 * Two things are being pinned down here, and they fail differently.
 *
 * The **wording** is a policy, not a calculation: no label may read as advice,
 * an all-clear or an alarm, and `null` must produce "No borrowings" rather than
 * anything that could be mistaken for a verdict. A regression there is a
 * judgement error that no type check would catch, so the exact strings are
 * asserted.
 *
 * The **drop-to-liquidation** figure is derived arithmetic that looks plausible
 * at any value. `1 − 1/hf` and `1/hf − 1` differ by a factor that is invisible
 * near 1.0 and enormous further out, and the wrong one would tell someone their
 * collateral can fall 200% — or, worse, 33% when the true answer is 20%. The
 * cases below are computed independently from Aave's own definition.
 */

import { describe, expect, it } from 'vitest';
import {
  HEALTH_BAND_LABEL,
  HEALTH_BAND_TONE,
  collateralDropToLiquidationPct,
  healthBand,
  liquidationUsedPct,
} from './healthFactor';

describe('health bands', () => {
  it('treats no debt as no measurement, not as a pass', () => {
    expect(healthBand(null)).toBe('none');
    expect(HEALTH_BAND_LABEL.none).toBe('No borrowings');
    // Neutral, not green. An account with nothing borrowed is not "safe" — there
    // is simply nothing being measured.
    expect(HEALTH_BAND_TONE.none).toBe('var(--color-mute)');
  });

  it('places example values in the bands they belong in', () => {
    // Example values for a wide and a thin position.
    expect(healthBand(2.8)).toBe('wide');
    expect(healthBand(1.12)).toBe('thin');
  });

  it('holds the band boundaries exactly', () => {
    expect(healthBand(2)).toBe('wide');
    expect(healthBand(1.999)).toBe('moderate');
    expect(healthBand(1.5)).toBe('moderate');
    expect(healthBand(1.499)).toBe('narrow');
    expect(healthBand(1.15)).toBe('narrow');
    expect(healthBand(1.149)).toBe('thin');
  });

  it('does not soften a position that is already liquidatable', () => {
    // 1.0 is not a threshold being approached, it is the event. It must land in
    // the tightest band, not in a middling one.
    expect(healthBand(1)).toBe('thin');
    expect(healthBand(0.94)).toBe('thin');
  });

  it('refuses to describe a non-number as a margin', () => {
    // A decode that went wrong must not produce a reassuring label.
    expect(healthBand(Number.POSITIVE_INFINITY)).toBe('none');
    expect(healthBand(Number.NaN)).toBe('none');
    expect(healthBand(0)).toBe('none');
    expect(healthBand(-1)).toBe('none');
  });

  it('never editorialises', () => {
    const forbidden = /safe|healthy|risk|danger|warning|urgent|good|bad|should|act/i;
    for (const label of Object.values(HEALTH_BAND_LABEL)) {
      expect(label).not.toMatch(forbidden);
    }
  });
});

describe('drop to liquidation', () => {
  it('matches Aave’s definition', () => {
    // hf 2.8 → collateral could fall to 1/2.8 = 35.71% of its value, i.e.
    // a fall of 64.29%.
    const drop = collateralDropToLiquidationPct(2.8);
    expect(drop).toBeCloseTo(64.2857, 2);
  });

  it('is a small number when the margin is thin', () => {
    // hf 1.12 → 10.71%, not 12%. The naive `hf − 1` reading overstates the
    // room available, which is the dangerous direction.
    const drop = collateralDropToLiquidationPct(1.12);
    expect(drop).toBeCloseTo(10.7143, 2);
    expect(drop).not.toBeCloseTo(12, 2);
  });

  it('halves at 2.0, which is the reason that boundary was chosen', () => {
    expect(collateralDropToLiquidationPct(2)).toBeCloseTo(50, 10);
  });

  it('has nothing to report at or below the threshold', () => {
    expect(collateralDropToLiquidationPct(1)).toBeNull();
    expect(collateralDropToLiquidationPct(0.8)).toBeNull();
    expect(collateralDropToLiquidationPct(null)).toBeNull();
    expect(collateralDropToLiquidationPct(Number.POSITIVE_INFINITY)).toBeNull();
  });
});

describe('liquidation gauge', () => {
  it('reads as a fuel gauge, where full is the event', () => {
    expect(liquidationUsedPct(2)).toBeCloseTo(50, 10);
    expect(liquidationUsedPct(1)).toBeCloseTo(100, 10);
    expect(liquidationUsedPct(1.12)).toBeCloseTo(89.2857, 2);
  });

  it('clamps rather than overflowing when already past the threshold', () => {
    expect(liquidationUsedPct(0.5)).toBe(100);
  });

  it('has no bar to draw without debt', () => {
    expect(liquidationUsedPct(null)).toBeNull();
    expect(liquidationUsedPct(0)).toBeNull();
  });
});
