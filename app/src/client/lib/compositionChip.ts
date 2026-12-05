/**
 * What the delta chip says.
 *
 * Separated from the component so the wording is testable, and because the
 * wording is the part that can lie. Three rules hold here:
 *
 *   - A dollar figure only appears when the server attributed one. `value: null`
 *     means the event was real but nothing in it could be priced, and the chip
 *     falls back to counting positions rather than printing `$0.00`.
 *   - The verb names the *kind* of change, so the figure can never be read as a
 *     market move. "+$2,340 added" is a claim about what is owned; "+$2,340" on
 *     its own next to a headline is ambiguous with a price tick.
 *   - Sentence case, per DESIGN.md, including the fallback counts.
 */

import { USD_RATE, formatMoney, type FxRate } from '@/shared/currency';
import type { CompositionEvent } from '@/shared/portfolioEvents';

export interface ChipCopy {
  text: string;
  /**
   * Which side of zero this landed on. Gain and loss tokens only — gold is for
   * brand and interactive surfaces, and a composition change is data.
   */
  tone: 'gain' | 'loss';
}

/**
 * A hand-corrected quantity gets its own verb. "added" would be wrong for a
 * figure that was always owned and merely recorded incorrectly, and the
 * distinction between "I bought more" and "I fixed a typo" is one users care
 * about when they see it next to their net worth.
 */
function verb(event: CompositionEvent, negative: boolean): string {
  if (event.kind === 'holding_edited') return 'corrected';
  return negative ? 'removed' : 'added';
}

/**
 * `fx` is a parameter rather than a hook because this is a pure function with
 * its own tests, and the wording is the thing being tested. USD by default, so
 * every existing assertion about the copy still holds.
 */
export function chipCopy(event: CompositionEvent, fx: FxRate = USD_RATE): ChipCopy | null {
  /* A row with neither a value nor a position count has nothing to say. The
     server does not write these, but a chip reading "0 positions added" is a
     worse outcome than a missing chip, so it is refused here too. */
  if (!event.value && event.positions === 0) return null;

  const negative = event.value !== null ? event.value < 0 : false;
  const tone = negative ? 'loss' : 'gain';
  const word = verb(event, negative);

  /* Exactly zero dollars is honest but useless: it happens when a position
     arrived and another of equal value left, and "$0 added" describes nothing
     the user did. The count describes it. */
  if (event.value === null || event.value === 0) {
    const noun = event.positions === 1 ? 'position' : 'positions';
    return { text: `${event.positions} ${noun} ${word}`, tone };
  }

  /* Sign is written by hand rather than left to the formatter: the formatter
     renders a negative as "-$150", and "-$150 removed" reads as a double
     negative. The direction is already in the verb and the colour. */
  const sign = event.value > 0 ? '+' : '';
  const amount = formatMoney(Math.abs(event.value), fx, { compact: true });
  return { text: `${sign}${amount} ${word}`, tone };
}
