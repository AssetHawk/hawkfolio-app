/**
 * How much of a change is attributable to *what you own* rather than to what
 * the market did.
 *
 * The whole file exists to make one thing impossible: showing a dollar figure
 * that blends a composition change with a price move. The delta chip near the
 * headline says "+$2,340" and the reader will take that to mean "I now hold
 * $2,340 more than I did". If a price tick can leak into that number, it is a
 * lie — and it is the *plausible* kind of lie, which is worse than an obvious
 * one.
 *
 * The guarantee is structural, not a matter of care at the call sites:
 *
 *   - Positions present in **both** readings contribute nothing. Not "nothing
 *     if the price is stable" — nothing, always, because they are never
 *     consulted. A retained holding that doubled in price is invisible here.
 *   - A position that **appeared** contributes its own value. That is a fact
 *     about one position at one moment, not a difference of two totals.
 *   - A position that **disappeared** contributes its own value, negated, taken
 *     from the reading in which it still existed. There is no later price for a
 *     row that no longer exists, and inventing one would be fabrication.
 *   - A position **corrected by hand** contributes the quantity difference
 *     priced at a *single* price. One price in, so no price movement can enter.
 *
 * Note what this is not: it is not `after.totals.netWorth - before.totals.value`
 * anywhere, at any point. The two totals are never subtracted from each other.
 */

import type { PortfolioSnapshot } from '@/shared/portfolio';

interface Position {
  quantity: number;
  price: number | null;
  value: number | null;
}

/**
 * Positions by id, which is what makes the comparison one of *identity* rather
 * than of magnitude. Holding ids are stable across reads, so "the same position"
 * is a fact we can check rather than a guess from a matching symbol.
 */
export type Census = Map<string, Position>;

export function census(snapshot: PortfolioSnapshot): Census {
  return new Map(
    snapshot.holdings.map((holding) => [
      holding.id,
      { quantity: holding.quantity, price: holding.price, value: holding.value },
    ])
  );
}

export interface Attribution {
  /**
   * Signed USD, or `null` when nothing involved carried a price. Rounded to
   * cents: the chip is read, not reconciled, and trailing float noise on a
   * figure this prominent reads as a bug.
   */
  value: number | null;
  /** Positions that entered or left. A pure quantity correction moves none. */
  positions: number;
  /** False when nothing about the composition changed — do not record an event. */
  changed: boolean;
}

/**
 * @param changedIds Ids the caller **explicitly knows** it edited in place — a
 * hand-corrected quantity. Never a set derived by scanning for rows that look
 * different, because "looks different" includes a re-synced quantity of record
 * and a re-read price, and neither is a change to what is owned.
 */
export function attribute(before: Census, after: Census, changedIds: string[] = []): Attribution {
  let total = 0;
  /* Distinct from `total === 0`: an event can legitimately net to zero dollars
     (a position arrived that we cannot price, an equal swap) and still be a real
     composition change. And an event with no priceable side must report `null`,
     not `0` — "$0.00 was added" is a claim, and a false one. */
  let priced = false;
  let positions = 0;
  let changed = false;

  for (const [id, entry] of after) {
    if (before.has(id)) continue;
    positions += 1;
    changed = true;
    if (entry.value !== null) {
      total += entry.value;
      priced = true;
    }
  }

  for (const [id, entry] of before) {
    if (after.has(id)) continue;
    positions += 1;
    changed = true;
    if (entry.value !== null) {
      total -= entry.value;
      priced = true;
    }
  }

  for (const id of changedIds) {
    const was = before.get(id);
    const now = after.get(id);
    /* Absent on either side means this row was an arrival or a departure, and
       the loops above have already counted it. Counting it twice here is the
       obvious bug in this function, so it is guarded rather than assumed. */
    if (!was || !now) continue;
    if (now.quantity === was.quantity) continue;

    changed = true;
    /* One price, taken from the later reading, applied to both quantities. This
       is the line that keeps a simultaneous price move out of the figure: the
       arithmetic is `(q2 - q1) * p`, never `q2*p2 - q1*p1`. */
    if (now.price !== null) {
      total += (now.quantity - was.quantity) * now.price;
      priced = true;
    }
  }

  return {
    value: priced ? Math.round(total * 100) / 100 : null,
    positions,
    changed,
  };
}
