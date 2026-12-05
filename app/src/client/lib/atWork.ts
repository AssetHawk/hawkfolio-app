import { useEffect, useRef, useState } from 'react';

import { prefersReducedMotion } from './motion';

/**
 * "This capital is working."
 *
 * Two pieces of decorative feedback, kept together because they answer the same
 * question — is this position doing anything? — at two different speeds:
 *
 * - `AT_WORK_CLASS`: an always-on swell over segments that are currently
 *   earning. Steady state, no event behind it.
 * - `useClaimPulse`: one gold pulse at the moment a claim becomes available.
 *   Gold because a claim is something to *act on*, which is what gold means
 *   everywhere in this app. Earning itself is never gold — that would make
 *   every yielding position look like a link.
 *
 * Neither carries information that isn't already on screen in text form, which
 * is what makes it safe to switch both off under reduced motion.
 */

/**
 * Whether a holding should show the earning swell.
 *
 * The argument is the app's `earning` tri-state, and the third state is the
 * whole reason this is a function rather than a boolean read at the call site:
 *
 * - `true` — measured as earning. Pulses.
 * - `false` — measured as idle. Does not pulse, per the rule that idle capital
 *   never gets the working treatment.
 * - `null` — the chain does not say (Flare's RNat is the live example). Does
 *   *not* pulse. A pulse here would be a claim about the position that no data
 *   supports, and the same reasoning already keeps `null` forms out of the
 *   earning ratio rather than guessing them into one side.
 */
export function isAtWork(earning: boolean | null | undefined): boolean {
  return earning === true;
}

/** Additive-glow utility for earning segments. Defined in index.css. */
export const AT_WORK_CLASS = 'animate-at-work';

/**
 * Whether a transition from `prev` to `next` is a claim *opening*.
 *
 * Only the false→true crossing counts:
 *
 * - The first reading is never a crossing. `prev === undefined` means the claim
 *   was already there when the page loaded, which is arrival — the card's own
 *   entrance animation is already announcing it.
 * - `true` → `true` does not re-fire. This app refetches on an interval, and an
 *   unclaimed reward stays unclaimed until the user acts; pulsing every minute
 *   until they do would be nagging, not signalling.
 * - `true` → `false` is the claim being taken. That is a success, and it is
 *   already visible in the numbers going to zero.
 */
export function isClaimOpening(
  prev: boolean | undefined,
  next: boolean,
): boolean {
  if (prev === undefined) return false;
  return !prev && next;
}

export interface ClaimPulse {
  /**
   * Increments on every opening. Spread onto the pulsing element as `key={...}`
   * so React remounts it — re-adding the same animation class to a live element
   * does not restart the animation. Same trick as useValueFlash.
   */
  pulseKey: number;
  /** Animation class, or '' when there is nothing to announce. */
  pulseClass: string;
}

/**
 * Tracks claim availability and asks for one pulse per opening.
 *
 * Reduced motion is checked at the moment of the crossing rather than at mount,
 * so flipping the OS setting mid-session takes effect without a reload.
 * index.css neutralises `.animate-claim-ready` under the same query as a
 * backstop for direct use of the utility.
 */
export function useClaimPulse(available: boolean): ClaimPulse {
  const previous = useRef<boolean | undefined>(available);
  const [pulseKey, setPulseKey] = useState(0);

  useEffect(() => {
    if (isClaimOpening(previous.current, available) && !prefersReducedMotion()) {
      setPulseKey((n) => n + 1);
    }
    previous.current = available;
  }, [available]);

  return {
    pulseKey,
    pulseClass: pulseKey > 0 ? 'animate-claim-ready' : '',
  };
}
