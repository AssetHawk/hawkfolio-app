import { useEffect, useState } from 'react';

import { useCompositionEvent } from '@/client/components/portfolio/CompositionEventProvider';
import { chipCopy } from '@/client/lib/compositionChip';
import { useFxRate } from '@/client/lib/currency';
import { prefersReducedMotion } from '@/client/lib/motion';
import { cn } from '@/client/lib/utils';
import type { CompositionEvent } from '@/shared/portfolioEvents';

/**
 * "You now own more."
 *
 * A transient chip beside the headline, shown once per composition change and
 * never again — the server holds the record of what has been shown, so a reload,
 * a second tab or a different device cannot replay it.
 *
 * What it is not, and the distinction is the whole feature: it is not a reaction
 * to the net-worth number changing. The server records an event only when a
 * position entered or left, or when a quantity was corrected by hand, and the
 * amount is attributed to that event alone (see server/portfolio/composition.ts).
 * A price tick produces no event, so there is nothing here to suppress — the
 * chip has no code path that can fire on one.
 */

/** Matches --animate-absorb. The chip leaves when its animation ends. */
const ABSORB_MS = 2600;
/**
 * How long it sits there for a reduced-motion user, who gets no drift and no
 * fade. Longer than the animation, because reading is the only thing left.
 */
const STATIC_MS = 3400;

export function CompositionChip({ className }: { className?: string }) {
  /*
   * From the shell's provider rather than its own query. The chip is no longer the
   * only surface that reacts to a composition change — the arrival flourish does
   * too — and two components each consuming the same one-shot read would race for
   * it. See CompositionEventProvider.
   */
  const data = useCompositionEvent();

  /*
   * Copied into state rather than rendered straight from context, because the chip
   * has to outlive the offer: the provider withdraws an event after a few seconds
   * and the chip plays out from its own copy on its own clock.
   */
  const fx = useFxRate();
  const [shown, setShown] = useState<CompositionEvent | null>(null);
  const [seen] = useState(() => new Set<string>());

  useEffect(() => {
    if (!data || seen.has(data.id)) return;
    seen.add(data.id);
    setShown(data);
  }, [data, seen]);

  useEffect(() => {
    if (!shown) return;
    const timer = window.setTimeout(
      () => setShown(null),
      prefersReducedMotion() ? STATIC_MS : ABSORB_MS
    );
    return () => window.clearTimeout(timer);
  }, [shown]);

  const copy = shown ? chipCopy(shown, fx) : null;
  if (!copy) return null;

  return (
    <span
      /* aria-hidden: this is a decoration on a page the user just navigated to
         after causing the change themselves, and it disappears before a screen
         reader would finish announcing the surrounding panel. The figures it
         summarises are all present and permanent in the list below. */
      aria-hidden="true"
      className={cn(
        'num rounded-sm border border-current/40 bg-current/10 px-1.5 py-0.5',
        'text-xs font-medium',
        copy.tone === 'gain' ? 'text-gain' : 'text-loss',
        !prefersReducedMotion() && 'animate-absorb',
        className
      )}
    >
      {copy.text}
    </span>
  );
}
