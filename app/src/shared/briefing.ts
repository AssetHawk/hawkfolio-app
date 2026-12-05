/**
 * "Since you last looked" — what changed about **what you own**, in one line.
 *
 * The narrowest possible answer to "is this worth opening today". Not a feed,
 * not a digest, not a summary of the portfolio: one sentence about composition
 * changes that have happened since the last time this app told you about them.
 *
 * Three things it will never say, each for the same reason — a briefing that
 * reports the market is a briefing that is interesting every single day, which
 * makes it worth nothing on the day it matters:
 *
 * - **Nothing about price.** Every figure here comes from `CompositionEvent`,
 *   which `server/portfolio/composition.ts` builds by attribution and never by
 *   subtracting two net-worth readings. A retained position whose price doubled
 *   contributes exactly zero.
 * - **Nothing about the total.** The headline figure is three inches away and
 *   already correct. Restating it in words would be a second source of truth
 *   for the one number that must only have one.
 * - **Nothing when nothing happened.** The line is absent, not reassuring. An
 *   "all quiet" that appears every day trains the eye to skip the row, and the
 *   row's whole value is that its presence means something.
 *
 * Pure. The server half — reading events, moving the marker — is
 * `server/portfolio/briefing.ts`.
 */

import { formatMoney, USD_RATE, type FxRate } from '@/shared/currency';
import type { CompositionEvent } from '@/shared/portfolioEvents';

/** What the client renders, or null. Assembled server-side. */
export interface Briefing {
  /**
   * The clause, **lower-case initial**, ending in a full stop: "two positions
   * arrived, a net +$1,240."
   *
   * Not a standalone sentence, because it is never rendered as one — it always
   * follows "Since you last looked — ", and a capital letter mid-sentence is
   * the kind of thing the app's sentence-case rule exists to prevent. The
   * prefix lives in the component rather than here so the wording can change
   * without touching a summariser that has tests pinned to its output.
   */
  line: string;
  /** How many events it covers. Used only to decide the entrance, not shown. */
  events: number;
  /** ISO marker this briefing covers *from*, for the "since" wording. */
  sinceIso: string;
}

/** Events that mean something joined. Mirrors `ARRIVAL_KINDS`, by intent. */
const ARRIVED = new Set<CompositionEvent['kind']>([
  'holding_added',
  'wallet_connected',
  'exchange_connected',
  'positions_discovered',
]);

const DEPARTED = new Set<CompositionEvent['kind']>([
  'holding_removed',
  'wallet_disconnected',
  'exchange_disconnected',
]);

/**
 * Sum a set of attributable values, or null if any one of them is unknown.
 *
 * Null-propagating rather than null-skipping, and that is the entire point. If
 * one of three arrivals could not be priced, the true net is *at least* the sum
 * of the other two and possibly much more — quoting the partial sum as "a net
 * +$400" would be an undercount presented as a measurement. The app's standing
 * rule is that an unknown renders as an em dash and never as a number that
 * happens to be smaller.
 */
function netValue(events: CompositionEvent[]): number | null {
  let sum = 0;
  for (const event of events) {
    if (event.value === null) return null;
    sum += event.value;
  }
  return sum;
}

/** "2 positions", "one position". */
function positions(count: number): string {
  return count === 1 ? 'one position' : `${count} positions`;
}

/**
 * The sentence, or null when there is nothing to say.
 *
 * Counted in **positions**, not events, because "3 changes" is a fact about
 * this app's bookkeeping and "3 positions arrived" is a fact about the
 * portfolio. A single wallet connection that brought in eleven tokens is one
 * row in the store and eleven things the owner now holds; the second number is
 * the one they would recognise.
 *
 * Hand-edited quantities carry `positions: 0` by construction, so a briefing
 * covering nothing but corrections says so in its own words rather than
 * claiming zero positions moved.
 */
export function buildBriefing(
  events: CompositionEvent[],
  sinceIso: string,
  fx: FxRate = USD_RATE
): Briefing | null {
  if (events.length === 0) return null;

  const arrived = events.filter((event) => ARRIVED.has(event.kind) && event.positions > 0);
  const departed = events.filter((event) => DEPARTED.has(event.kind) && event.positions > 0);
  const corrected = events.filter((event) => event.positions === 0);

  const inCount = arrived.reduce((sum, event) => sum + event.positions, 0);
  const outCount = departed.reduce((sum, event) => sum + event.positions, 0);

  const parts: string[] = [];
  if (inCount > 0) parts.push(`${positions(inCount)} arrived`);
  if (outCount > 0) parts.push(`${positions(outCount)} left`);
  if (parts.length === 0 && corrected.length > 0) {
    parts.push(
      corrected.length === 1 ? 'one holding was corrected' : `${corrected.length} holdings were corrected`
    );
  }
  /* Every event was a zero-position non-correction — possible only if a kind is
     added to neither set. Silence beats a sentence with a hole in it. */
  if (parts.length === 0) return null;

  const net = netValue(events);
  /* Sub-dollar nets are dropped rather than rounded to "+$0". The count is the
     fact; the money is the colour, and colour that reads as zero is worse than
     no colour. */
  /* `compact`, like every other glance figure in the app — the headline, the
     DeFi cards, the deltas. Below a thousand it still carries cents, which is
     the shared formatter's choice and not worth a second one here: a briefing
     that rounds differently from the number under it invites the reader to
     work out which one is lying. */
  const worth =
    net === null || Math.abs(net) < 1
      ? ''
      : `, a net ${net > 0 ? '+' : ''}${formatMoney(net, fx, { compact: true })}`;

  /* Joined with "and", never a comma: only two clauses are ever built, so a
     serial comma would be punctuation for a list that cannot exist. */
  return {
    line: `${parts.join(' and ')}${worth}.`,
    events: events.length,
    sinceIso,
  };
}
