/**
 * Composition events: the record of **what you own changing**.
 *
 * A price tick is not one of these. Neither is a sync that re-reads the same
 * assets at new quantities-of-record, nor a navigation, nor a range switch. The
 * only things here are moments where a position entered the portfolio, left it,
 * or was corrected by hand — because those are the moments worth interrupting
 * someone's reading to point at.
 *
 * The distinction is enumerated rather than inferred. Each action names its own
 * kind when it completes; nothing anywhere guesses at a kind by watching the
 * net-worth figure move.
 */

export const COMPOSITION_KINDS = [
  'holding_added',
  'holding_edited',
  'holding_removed',
  'wallet_connected',
  'wallet_disconnected',
  'exchange_connected',
  'exchange_disconnected',
  /** A sync found positions that were not previously tracked, or lost some. */
  'positions_discovered',
] as const;

export type CompositionKind = (typeof COMPOSITION_KINDS)[number];

export interface CompositionEvent {
  id: string;
  kind: CompositionKind;
  /**
   * Signed USD **attributable to this event alone**: the summed value of the
   * positions that appeared, less the value of those that disappeared, less or
   * plus the quantity correction on a hand-edited row.
   *
   * Never a difference of two net-worth readings. A retained position whose
   * price moved between the two reads contributes exactly zero here, by
   * construction — see `server/portfolio/composition.ts`. Mixing "you own more"
   * with "the market moved" into one figure would be a number that isn't a fact
   * about anything, which is the same rule `lib/useCountUp.ts` enforces for the
   * total itself.
   *
   * `null` when nothing involved could be priced. The event still happened and
   * `positions` still tells the truth; there is simply no dollar figure to show.
   */
  value: number | null;
  /** How many positions entered or left. Zero for a pure quantity correction. */
  positions: number;
  /** ISO timestamp. */
  at: string;
}

/**
 * Kinds that mean something *joined* the portfolio. Removals and disconnections
 * are deliberately absent: losing a position is a fact worth marking, which the
 * chip does, but it is not worth celebrating.
 */
const ARRIVAL_KINDS = new Set<CompositionKind>([
  'holding_added',
  'wallet_connected',
  'exchange_connected',
  'positions_discovered',
]);

/**
 * Whether this event is a new position, wallet or exchange arriving — the thing
 * the arrival flourish plays for.
 *
 * The `positions > 0` half matters as much as the kind. `attribute` only counts
 * positions that *entered*, so a sync that lost two tokens and gained none records
 * `positions_discovered` with zero, and a hand-edited quantity records zero as
 * well. Both are real composition changes and both get a chip; neither is an
 * arrival, and neither should set off a celebration.
 *
 * A consequence worth knowing: connecting a wallet that holds nothing produces no
 * event at all (nothing about the composition changed), so it does not flourish.
 * Connecting an empty wallet is a setup step, not an acquisition.
 */
export function isArrival(event: Pick<CompositionEvent, 'kind' | 'positions'>): boolean {
  return ARRIVAL_KINDS.has(event.kind) && event.positions > 0;
}
