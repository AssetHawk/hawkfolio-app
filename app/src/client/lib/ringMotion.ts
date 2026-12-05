import { useEffect, useState } from 'react';

import { prefersReducedMotion } from '@/client/lib/motion';

/**
 * Arc geometry and timing shared by `AllocationRing` and `FlareAllocationRing`.
 *
 * Both draw their segments the same way — as one dashed circle stroke per
 * segment — and both need the same two-speed behaviour:
 *
 *   - **On arrival**, arcs sweep out of the track in sequence. This is an
 *     entrance, so a stagger is welcome: it reads as the instrument spinning up.
 *   - **On a change**, arcs *tween* to their new angles. No stagger, because
 *     these arcs are not arriving — they are the same arcs, moving. A staggered
 *     update would imply the segments changed one after another, which is a
 *     claim about the data that isn't true.
 *
 * The distinction is what `RingPhase` carries. Keeping it here rather than in
 * either component is what stops the two rings from drifting apart.
 */

/** Both rings share one easing, matching the one-shot easing in `index.css`. */
export const RING_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

/** Entrance sweep. Long, because it's the one moment the chart shows off. */
export const SWEEP_MS = 780;

/**
 * A change tween. Shorter than the sweep: the reader is already looking at the
 * ring and wants to know where it landed, not to watch it travel.
 */
export const TWEEN_MS = 520;

/** Hover swell and dimming. Direct manipulation, so it answers immediately. */
const FEEDBACK = 'stroke-width 200ms ease, opacity 200ms ease';

export type RingPhase =
  /** Committed at zero length, so there is something to sweep *from*. */
  | 'hidden'
  /** Sweeping out of the track, staggered. */
  | 'sweep'
  /** Settled. Any further geometry change tweens, unstaggered. */
  | 'live';

/**
 * Dash geometry for one arc.
 *
 * `start` and `span` are 0–1 fractions of the circle, clockwise from twelve
 * o'clock. The gap between neighbours is taken *out of the arc*, never out of
 * the layout, so the angles stay true — and a hairline slice keeps a hairline
 * rather than inverting into nothing.
 */
export function arcDash(radius: number, start: number, span: number) {
  const circumference = 2 * Math.PI * radius;
  const full = circumference * span;
  const gap = Math.min(5, full * 0.3);
  const length = Math.max(full - gap, 0.8);

  return {
    circumference,
    length,
    /** Final geometry. */
    dasharray: `${length} ${Math.max(circumference - length, 0)}`,
    /** Zero-length: the state an entrance sweeps out of. */
    emptyDasharray: `0 ${circumference}`,
    dashoffset: -circumference * start,
  };
}

/**
 * The `transition` for one arc.
 *
 * Note that `stroke-dashoffset` is only transitioned once the ring is live.
 * During an entrance the offset is already final and never moves; on a change
 * it *is* the leading edge sliding to a new angle, and leaving it out is
 * precisely what made updates snap — the arc's length would ease while its start
 * jumped.
 */
export function arcTransition({
  phase,
  reduced,
  delay = 0,
  sweepMs = SWEEP_MS,
  tweenMs = TWEEN_MS,
}: {
  phase: RingPhase;
  reduced: boolean;
  delay?: number;
  sweepMs?: number;
  tweenMs?: number;
}) {
  /* Reduced motion keeps the hover feedback — that's a response to the reader's
     own pointer, not motion they didn't ask for — and drops every geometry
     transition, so arcs snap to their angles exactly as useCountUp snaps to its
     figure. */
  if (reduced) return FEEDBACK;

  if (phase === 'live') {
    return `stroke-dasharray ${tweenMs}ms ${RING_EASE}, stroke-dashoffset ${tweenMs}ms ${RING_EASE}, ${FEEDBACK}`;
  }

  return `stroke-dasharray ${sweepMs}ms ${RING_EASE} ${delay}ms, ${FEEDBACK}`;
}

/**
 * Drives a ring from `hidden` through `sweep` to `live`.
 *
 * `resetKey` re-runs the entrance — drilling into a class replaces every arc, so
 * that genuinely is an arrival. `settleMs` is how long the whole staggered
 * entrance takes (sweep plus the last arc's delay); after it, the ring is live
 * and further changes tween.
 *
 * Under reduced motion the ring starts live: arcs are painted at full length on
 * the first frame with no transition at all.
 */
export function useRingDraw(resetKey: unknown, settleMs: number) {
  const [reduced] = useState(prefersReducedMotion);
  const [phase, setPhase] = useState<RingPhase>(reduced ? 'live' : 'hidden');

  useEffect(() => {
    if (reduced) {
      setPhase('live');
      return;
    }

    setPhase('hidden');

    /* Two frames, not one: the first commits the zero-length dash array, the
       second changes it, so the browser has something to transition from. One
       frame still batches with the initial paint in every browser that matters,
       and the ring appears finished with no sweep at all. */
    let inner = 0;
    let settle = 0;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => {
        setPhase('sweep');
        settle = window.setTimeout(() => setPhase('live'), settleMs);
      });
    });

    return () => {
      cancelAnimationFrame(outer);
      cancelAnimationFrame(inner);
      window.clearTimeout(settle);
    };
  }, [resetKey, reduced, settleMs]);

  return { phase, reduced };
}

/**
 * Whether *this* arc should be drawn at full length yet.
 *
 * An arc that mounts after the ring has settled — a newly connected wallet, a
 * first position in a class — would otherwise pop in at full size beside its
 * smoothly tweening neighbours. One frame at zero length is enough for it to
 * grow out of the track instead.
 */
export function useArcDrawn(phase: RingPhase, reduced: boolean) {
  const [entered, setEntered] = useState(reduced);

  useEffect(() => {
    if (reduced) return;
    const frame = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(frame);
  }, [reduced]);

  return phase !== 'hidden' && entered;
}
