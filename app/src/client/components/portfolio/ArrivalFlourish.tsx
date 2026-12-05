import { useEffect, useState } from 'react';

import { useCompositionEvent } from '@/client/components/portfolio/CompositionEventProvider';
import { prefersReducedMotion } from '@/client/lib/motion';
import { isArrival } from '@/shared/portfolioEvents';

/**
 * A gold hairline that sweeps once across the top of the app when something new
 * joins the portfolio — a position, a wallet, an exchange.
 *
 * Why a hairline sweep and not confetti: DESIGN.md's aesthetic is an instrument
 * panel, and the reference is aviation instrumentation, so the celebration that
 * belongs here is the one an instrument makes — a single clean pass confirming a
 * reading, at the same 1px weight as every other rule in the app. Gold is correct
 * for it under the one-accent rule: this marks the user's own action landing, which
 * is interactive feedback, not a data signal. It carries no number and no tone, so
 * it cannot be mistaken for a gain.
 *
 * Repeatable, unlike the mark's milestone lift. Adding a holding is a good moment
 * every time you do it, and this is cheap enough to be worth having on all of them.
 * The mark's single lifetime moment stays untouched and unshared — see DESIGN.md,
 * "The mark's one moment".
 */

/** Matches --animate-arrival-sweep. */
const SWEEP_MS = 1400;

export function ArrivalFlourish() {
  const event = useCompositionEvent();
  const [sweeping, setSweeping] = useState(false);

  useEffect(() => {
    /* Arrivals only. Removals, disconnections and hand-corrections are real
       composition changes and the chip reports all of them — none is an
       acquisition, and celebrating a deletion would be tone-deaf. */
    if (!event || !isArrival(event) || prefersReducedMotion()) return;

    /* Re-keyed per event id so two arrivals in a row each get a full pass rather
       than the second landing on an element mid-animation. */
    setSweeping(true);
    const timer = window.setTimeout(() => setSweeping(false), SWEEP_MS);
    return () => window.clearTimeout(timer);
  }, [event]);

  if (!sweeping || !event) return null;

  return (
    /* Pinned above the header and non-interactive: it passes over the chrome
       without displacing a single pixel of it, and nothing here is clickable. */
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-x-0 top-0 z-50 h-px overflow-hidden"
    >
      <div key={event.id} className="animate-arrival-sweep h-px w-full origin-left bg-gold" />
    </div>
  );
}
