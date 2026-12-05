/**
 * The growth split, for any chain: how much of a position's change came from
 * holding more tokens, and how much from the market moving.
 *
 * Pure arithmetic over two recorded days — no chain access, no store, no clock —
 * because this is the one part that must be checkable. `flareHistory.ts` has a
 * two-asset version of the same identity hard-coded into it; this is the version
 * every other chain uses, and the reason it is a separate file with its own
 * tests rather than a fourth copy inside a page reader.
 *
 * ## The identity
 *
 *   q₁p₁ − q₀p₀ ≡ (q₁−q₀)·p₁ + q₀·(p₁−p₀)
 *
 * Exact, not an approximation, so the two halves always add back to the total
 * and there is never a residual to explain away. The left term is what changing
 * the *quantity* was worth at today's price; the right is what the *price* did to
 * the quantity you already had. Summed per asset.
 *
 * ## Where it refuses
 *
 * A term is only reported when the numbers it needs exist, and the two zero
 * cases are exploited rather than special-cased:
 *
 *  - an asset that first appears in the later day has q₀ = 0, so its price
 *    contribution is exactly zero and no starting price is needed;
 *  - an asset whose quantity did not move needs no price at all for its quantity
 *    contribution, which is exactly zero.
 *
 * But an asset that was held at the start and is **gone** at the end cannot be
 * valued: the withdrawal was real and worth something, and the price it left at
 * was never recorded. Rather than guess it — carrying the old price forward would
 * attribute a week-old market to today's exit — the dollar split is withheld for
 * the whole panel and `pricingGap` names the asset. The token deltas stay, since
 * those need no price to be true.
 *
 * ## Rounding
 *
 * Each asset's two figures are rounded to cents *before* they are summed, and
 * the totals are derived from those rounded parts rather than from full
 * precision. A breakdown whose rows visibly don't add up to its own total is
 * worse than no breakdown, and being off by a cent is cheaper than being
 * unauditable.
 */

import type { DefiGrowth, DefiGrowthAsset, DefiHistoryPoint } from '@/shared/portfolio';

function round(value: number, dp = 6) {
  const factor = 10 ** dp;
  return Math.round(value * factor) / factor;
}

/** One asset's numbers on one day. Absent asset reads as a real zero holding. */
interface Side {
  quantity: number;
  priceUsd: number | null;
  /** Whether the asset was in that day's snapshot at all. */
  present: boolean;
}

function sideOf(point: DefiHistoryPoint, symbol: string): Side {
  const asset = point.assets.find((entry) => entry.symbol === symbol);
  if (!asset) return { quantity: 0, priceUsd: null, present: false };
  return { quantity: asset.quantity, priceUsd: asset.priceUsd, present: true };
}

/**
 * First recorded day against the latest, split by cause.
 *
 * Compares the ends of the series rather than a fixed window on purpose: "since
 * you started tracking" is the only span guaranteed to exist for a series that
 * begins the day the feature is switched on, and stretching to a 30-day window
 * that isn't there yet would mean either a shorter span labelled as a longer one
 * or no panel at all for a month.
 *
 * Returns null with fewer than two days. One point is not a comparison, and it
 * is emphatically not a comparison against zero.
 */
export function computeDefiGrowth(points: DefiHistoryPoint[]): DefiGrowth | null {
  const first = points.at(0);
  const last = points.at(-1);
  if (!first || !last || points.length < 2) return null;

  const spanDays = Math.max(
    1,
    Math.round(
      (Date.parse(`${last.day}T00:00:00Z`) - Date.parse(`${first.day}T00:00:00Z`)) / 86_400_000,
    ),
  );

  /*
   * Union of both days, in the later day's order first. An asset that has since
   * been exited still belongs in the answer — its disappearance is the change
   * being reported — so it cannot be driven off the list by using only today's
   * holdings.
   */
  const symbols: string[] = [];
  for (const asset of [...last.assets, ...first.assets]) {
    if (!symbols.includes(asset.symbol)) symbols.push(asset.symbol);
  }

  let pricingGap: string | null = null;

  const assets: DefiGrowthAsset[] = symbols.map((symbol) => {
    const a = sideOf(first, symbol);
    const b = sideOf(last, symbol);

    const quantityDelta = round(b.quantity - a.quantity);

    // Zero times an unknown price is still zero — see the docblock. Anything
    // else needs the later price, and says so when it doesn't have it.
    let quantityUsd: number | null;
    if (quantityDelta === 0) quantityUsd = 0;
    else if (b.priceUsd !== null) quantityUsd = round((b.quantity - a.quantity) * b.priceUsd, 2);
    else quantityUsd = null;

    let priceUsd: number | null;
    if (a.quantity === 0) priceUsd = 0;
    else if (a.priceUsd !== null && b.priceUsd !== null)
      priceUsd = round(a.quantity * (b.priceUsd - a.priceUsd), 2);
    else priceUsd = null;

    if ((quantityUsd === null || priceUsd === null) && pricingGap === null) {
      pricingGap =
        a.present && !b.present
          ? `${symbol} is no longer in this position, and no price was recorded for the day it left — so its dollar value cannot be attributed.`
          : `No price was recorded for ${symbol} on one of the two days compared.`;
    }

    return { symbol, quantityDelta, quantityUsd, priceUsd };
  });

  // Largest quantity move first. Ordering by dollars would put an unpriced asset
  // last regardless of how much of it moved, which buries the thing most in need
  // of explaining.
  assets.sort((x, y) => Math.abs(y.quantityDelta) - Math.abs(x.quantityDelta));

  const complete = assets.every((a) => a.quantityUsd !== null && a.priceUsd !== null);

  if (!complete) {
    return {
      spanDays,
      from: first.day,
      to: last.day,
      assets,
      quantityUsd: null,
      priceUsd: null,
      totalUsd: null,
      totalPct: null,
      pricingGap,
    };
  }

  const quantityUsd = round(
    assets.reduce((sum, a) => sum + (a.quantityUsd ?? 0), 0),
    2,
  );
  const priceUsd = round(
    assets.reduce((sum, a) => sum + (a.priceUsd ?? 0), 0),
    2,
  );
  const totalUsd = round(quantityUsd + priceUsd, 2);

  /*
   * Percentage against the value the change was measured *from*, computed from
   * the same quantities and prices as the split rather than from the stored
   * `totalUsd`. The stored figure is 2dp while quantities are 6dp, so the two
   * routes disagree by up to a cent — enough to make a percentage that doesn't
   * reconcile with the dollars beside it.
   */
  const baseUsd = symbols.reduce((sum, symbol) => {
    const a = sideOf(first, symbol);
    return sum + a.quantity * (a.priceUsd ?? 0);
  }, 0);

  return {
    spanDays,
    from: first.day,
    to: last.day,
    assets,
    quantityUsd,
    priceUsd,
    totalUsd,
    totalPct: baseUsd > 0 ? round((totalUsd / baseUsd) * 100, 2) : null,
    pricingGap: null,
  };
}
