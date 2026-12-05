/**
 * How far one asset can fall before a Metal X Lending account reaches the
 * liquidation threshold.
 *
 * A health factor is a true number and an unreadable one. "1.34" tells a reader
 * nothing about what has to happen for it to become 1.00, and the thing that
 * has to happen is always a *price move in a specific asset*. This module turns
 * the factor into that sentence, and it is a separate importless module for the
 * same reason `healthFactor.ts` is: the arithmetic below is exactly the kind
 * that should never be eyeballed, and here it is testable.
 *
 * **The derivation, because this looks like an estimate and is not one.**
 * Metal X Lending (the LOAN protocol) defines
 *
 *   borrowLimit = Σ suppliedUsd_i × collateralFactor_i
 *   healthFactor = borrowLimit ÷ borrowed
 *
 * and liquidation becomes possible at `healthFactor = 1`. Let asset *i*'s price
 * fall by a fraction `d`, every other price held still. Then
 *
 *   limit(d)    = L − s_i·cf_i·d
 *   borrowed(d) = B − b_i·d
 *
 * — note the second term: if the account also *borrowed* asset *i*, a fall in
 * its price shrinks the debt too. Setting `limit(d) = borrowed(d)` gives
 *
 *   d = (L − B) ÷ (s_i·cf_i − b_i)
 *
 * which collapses to the familiar `1 − 1/HF` when the account holds exactly one
 * collateral and owes something else entirely, and correctly reports *no*
 * threshold when a market is more debt than weighted collateral — there, a
 * falling price helps.
 *
 * **What this deliberately does not claim.** It is a one-asset-at-a-time
 * sensitivity, and the page has to say "alone" out loud, because a real drawdown
 * moves several correlated things at once and reaches the threshold sooner than
 * any single figure here. It also says nothing about *when*: no volatility
 * estimate, no probability, no "safe". A uniform fall in every price on the
 * account — collateral and debt together — never triggers liquidation at all,
 * which is precisely why a single portfolio-wide "% drop" number would have been
 * a fiction and is not offered.
 */

import type { LoanCollateralDrop } from '../../shared/portfolio';

/** One market's contribution, in the shape the caller already has. */
export interface CollateralInput {
  symbol: string;
  /** Null when the oracle has no price — excluded, see below. */
  suppliedUsd: number | null;
  borrowedUsd: number | null;
  collateralFactor: number;
}

/**
 * The drop that reaches the threshold, per collateral asset, most sensitive
 * first.
 *
 * `borrowLimitUsd` and `borrowedUsd` are passed in rather than re-summed from
 * `rows`, because the caller's totals include dust positions that the row list
 * omits — recomputing here would produce a limit that disagrees with the one
 * printed beside it.
 *
 * Empty when nothing is borrowed. An account with no debt has no threshold, and
 * inventing a distance to one would be the same error as printing `∞` for its
 * health factor.
 *
 * Unpriced markets are skipped: their collateral is already missing from
 * `borrowLimitUsd`, and the page surfaces that omission separately. A drop
 * figure derived from a subset of the collateral would be worse than none.
 */
export function collateralDrops(
  rows: CollateralInput[],
  borrowLimitUsd: number,
  borrowedUsd: number
): LoanCollateralDrop[] {
  if (!(borrowedUsd > 0)) return [];

  const headroom = borrowLimitUsd - borrowedUsd;
  const drops: LoanCollateralDrop[] = [];

  for (const row of rows) {
    const supplied = row.suppliedUsd;
    if (supplied === null || !(supplied > 0)) continue;
    if (!(row.collateralFactor > 0)) continue;

    const contribution = supplied * row.collateralFactor;
    // Borrowing the same asset you posted damps the effect — it is subtracted,
    // not ignored. When it dominates, the denominator turns and there is no
    // threshold in this direction at all.
    const sensitivity = contribution - (row.borrowedUsd ?? 0);

    let dropPct: number | null = null;
    if (sensitivity > 0) {
      // Already at or past the threshold: no fall is required to get there.
      const fraction = headroom <= 0 ? 0 : headroom / sensitivity;
      // A price cannot fall by more than all of itself. Beyond that the answer
      // is not a distance, it is "not this asset".
      dropPct = fraction <= 1 ? fraction * 100 : null;
    }

    drops.push({
      symbol: row.symbol,
      collateralFactor: row.collateralFactor,
      limitContributionUsd: contribution,
      dropPct,
    });
  }

  // Most sensitive first; the assets that cannot reach the threshold sink to the
  // bottom rather than being dropped, because "this one cannot do it" is itself
  // worth reading.
  drops.sort((a, b) => {
    if (a.dropPct === null && b.dropPct === null) {
      return b.limitContributionUsd - a.limitContributionUsd;
    }
    if (a.dropPct === null) return 1;
    if (b.dropPct === null) return -1;
    return a.dropPct - b.dropPct;
  });

  return drops;
}
