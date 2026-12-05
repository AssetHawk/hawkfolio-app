/**
 * How a health factor is described, and how far collateral can fall.
 *
 * This file exists because of one rule that is easy to violate by accident. A
 * health factor precedes liquidation, and Hawkfolio's reads are neither
 * real-time nor from a paid endpoint. So the app may **describe** the distance
 * and it may **not** editorialise about it: no "safe", no "healthy", no "at
 * risk", no "act now". Every label here is a description of a measured distance,
 * in the same register a instrument panel uses — the reader decides what it
 * means, because the reader is the one who knows whether they are about to be
 * away from a screen for a week.
 *
 * Keeping the wording and the arithmetic here rather than inline in the page has
 * a second purpose: it is a `.ts` module importing nothing, so it is testable,
 * and the drop-to-liquidation figure is exactly the kind of derived number that
 * should never be eyeballed.
 */

/** Coarse bands. Ordered by margin, widest first. */
export type HealthBand = 'none' | 'wide' | 'moderate' | 'narrow' | 'thin';

/**
 * The band a health factor falls in.
 *
 * `null` in means `'none'` out — Aave returns `uint256` max for an account with
 * no borrowings, which `decodeAccountSummary` has already turned into `null`.
 * "No borrowings" is a fact; it is not a reassurance, and the label must not
 * become one.
 *
 * The boundaries are deliberately not round-number thresholds borrowed from some
 * other tool's alerting: 1.0 *is* liquidation, so the tightest band starts well
 * above it, and the widest band starts at 2.0 because that is where a 50% fall
 * in collateral value would still not reach the threshold.
 */
export function healthBand(healthFactor: number | null): HealthBand {
  if (healthFactor === null) return 'none';
  if (!Number.isFinite(healthFactor) || healthFactor <= 0) return 'none';
  if (healthFactor >= 2) return 'wide';
  if (healthFactor >= 1.5) return 'moderate';
  if (healthFactor >= 1.15) return 'narrow';
  return 'thin';
}

/**
 * The words shown next to the number.
 *
 * All five are descriptions of a distance. None of them tells the reader what to
 * do, and none of them says a position is fine — a wide margin today is a
 * measurement of today, not a verdict on tomorrow.
 */
export const HEALTH_BAND_LABEL: Record<HealthBand, string> = {
  none: 'No borrowings',
  wide: 'Wide margin',
  moderate: 'Moderate margin',
  narrow: 'Narrow margin',
  thin: 'Very narrow margin',
};

/**
 * Colour per band. Loss red at the tight end, gain green at the wide end, gold
 * in the middle — the same three-stop grammar `/defi/xpr`'s borrow bar uses, so
 * a reader who has seen one page can read the other.
 *
 * `none` is deliberately neutral rather than green. An account with no debt is
 * not "passing" anything; there is simply nothing being measured.
 */
export const HEALTH_BAND_TONE: Record<HealthBand, string> = {
  none: 'var(--color-mute)',
  wide: 'var(--color-gain)',
  moderate: 'var(--color-gain)',
  narrow: 'var(--color-gold)',
  thin: 'var(--color-loss)',
};

/**
 * How far the collateral's value could fall before liquidation becomes possible,
 * as a percentage of its current value.
 *
 * Derivation, because this number looks like an estimate and is not one. Aave
 * defines `healthFactor = collateral × liquidationThreshold / debt`. Scaling
 * collateral by a factor `k` scales the health factor by `k`, so liquidation
 * becomes possible at `k = 1 / healthFactor`, i.e. after a fall of
 * `1 − 1/healthFactor`. It assumes the debt's value holds still, which is why
 * the page says "if your collateral fell" rather than implying it is the only
 * way to get there — a stablecoin debt against volatile collateral is the common
 * case, but borrowing ETH against USDC inverts it.
 *
 * Null when there is no debt, and null at or below 1.0, where the answer is not
 * a distance at all.
 */
export function collateralDropToLiquidationPct(healthFactor: number | null): number | null {
  if (healthFactor === null || !Number.isFinite(healthFactor) || healthFactor <= 1) return null;
  return (1 - 1 / healthFactor) * 100;
}

/**
 * Debt as a percentage of the point where liquidation becomes possible.
 *
 * The reciprocal of the health factor, expressed the way a fuel gauge is: 100%
 * is not a warning, it is the event. Capped at 100 so a position already past
 * the threshold renders as a full bar rather than overflowing it.
 */
export function liquidationUsedPct(healthFactor: number | null): number | null {
  if (healthFactor === null || !Number.isFinite(healthFactor) || healthFactor <= 0) return null;
  return Math.min(100, (1 / healthFactor) * 100);
}
