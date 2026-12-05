'use client';

/**
 * Ease a number up to its real value on mount, for a headline figure.
 *
 * Two rules make this safe to point at money:
 *
 * 1. **It always lands on the exact target.** The final frame assigns `target`
 *    itself rather than the eased approximation, so the number on screen is
 *    never a rounding of the animation. A financial readout that settles a cent
 *    away from the truth is worse than no animation at all.
 * 2. **It only animates from a standing start.** When the value *changes* — a
 *    refetch, a range switch — it snaps, because a count between two real
 *    readings would render a long series of values the portfolio never held.
 *    Rolling from $0 once, on arrival, is decoration; rolling between two
 *    truths is fabrication.
 *
 * Honours `prefers-reduced-motion` by skipping straight to the target.
 */

import { useEffect, useRef, useState } from 'react';
import { easeOutQuart, prefersReducedMotion } from '@/client/lib/motion';

const DEFAULT_MS = 900;

export function useCountUp(target: number | null, durationMs = DEFAULT_MS) {
  const [value, setValue] = useState<number | null>(target);
  // Whether this hook has already shown a real number. Once it has, later
  // targets are assignments, not arrivals.
  const settled = useRef(false);

  useEffect(() => {
    if (target === null || !Number.isFinite(target)) {
      setValue(target);
      return;
    }

    if (settled.current || prefersReducedMotion() || target === 0) {
      settled.current = true;
      setValue(target);
      return;
    }

    settled.current = true;

    let raf = 0;
    let start = 0;
    const step = (now: number) => {
      if (!start) start = now;
      const t = Math.min((now - start) / durationMs, 1);
      setValue(t >= 1 ? target : target * easeOutQuart(t));
      if (t < 1) raf = requestAnimationFrame(step);
    };

    setValue(0);
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, durationMs]);

  return value;
}
