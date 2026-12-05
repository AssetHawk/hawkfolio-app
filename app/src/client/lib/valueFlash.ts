import { useEffect, useRef, useState } from 'react';

import { prefersReducedMotion } from './motion';

/**
 * "This figure just changed."
 *
 * A decoration only. The number itself still jumps straight from one reading to
 * the next — see useCountUp.ts for why counting between two real values is
 * fabrication. All this does is mark *where* on the page the change landed, so a
 * background refetch isn't a silent edit to something the user was reading.
 */

/**
 * Whether a transition from `prev` to `next` is a real change worth marking.
 *
 * Deliberately strict, because a flash that fires on noise trains people to
 * ignore it:
 *
 * - The first reading is never a change. `prev === undefined` means "we have
 *   nothing to compare to yet", which is arrival, not movement.
 * - `null` is "no value" (still loading, or nothing priced). Neither entering
 *   nor leaving that state is a value change; the surrounding UI is already
 *   swapping between a skeleton and a figure, and flashing on top of that reads
 *   as a glitch.
 * - Non-finite numbers (NaN from a failed quote, Infinity from a divide) are
 *   treated as no value for the same reason.
 * - Equal readings do not flash, which is the common case: this app refetches on
 *   an interval, and most ticks return exactly what was already on screen.
 */
export function isRealValueChange(
  prev: number | null | undefined,
  next: number | null | undefined,
): boolean {
  if (prev === undefined) return false;
  if (!isUsable(prev) || !isUsable(next)) return false;
  return prev !== next;
}

function isUsable(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export interface ValueFlash {
  /**
   * Increments on every marked change. Spread onto the flashing element as
   * `key={...}` so React remounts it: re-adding the same animation class to a
   * live element does not restart the animation, and remounting is cheaper here
   * than the usual reflow dance.
   */
  flashKey: number;
  /** Animation class, or '' when there is nothing to mark. */
  flashClass: string;
}

/**
 * Tracks `value` and asks for one flash per real change.
 *
 * Reduced motion is checked at the moment of the change rather than at mount, so
 * a user who flips the OS setting mid-session is respected without a reload.
 * index.css also neutralises `.animate-value-flash` under the same query as a
 * backstop for direct use of the utility.
 */
export function useValueFlash(value: number | null | undefined): ValueFlash {
  const previous = useRef<number | null | undefined>(value);
  const [flashKey, setFlashKey] = useState(0);

  useEffect(() => {
    if (isRealValueChange(previous.current, value) && !prefersReducedMotion()) {
      setFlashKey((n) => n + 1);
    }
    previous.current = value;
  }, [value]);

  return {
    flashKey,
    // Nothing on first paint: the panel's own entrance animation is already
    // playing, and a flash underneath it would fight with it.
    flashClass: flashKey > 0 ? 'animate-value-flash' : '',
  };
}
