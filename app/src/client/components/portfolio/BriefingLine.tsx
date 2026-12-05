/**
 * "Since you last looked" — one line, above the net worth figure.
 *
 * Renders nothing far more often than it renders something, and that is the
 * design. Its whole value is that its presence means a real change happened to
 * what you own; a row that is always there, saying "all quiet" on the quiet
 * days, is a row the eye learns to skip before the one day it matters.
 *
 * **Not a chip, and deliberately not animated like one.** `CompositionChip`
 * plays for something that happened *while you were watching* — it drifts and
 * fades because it is a reaction. This is a report on your absence, so it
 * simply fades in and stays. It never uses `animate-absorb`, which means
 * "this arrived into the number beside it", and nothing arrived just now.
 *
 * The marker only advances once this has been on a **visible** page. A
 * refetch in a background tab, or a render behind a lock screen, must not
 * consume the one thing the line exists to say.
 */

import { useEffect, useRef } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { modelenceMutation, modelenceQuery } from '@modelence/react-query';
import { History } from 'lucide-react';

import type { Briefing } from '@/shared/briefing';

export function BriefingLine() {
  const { data } = useQuery({
    ...modelenceQuery<Briefing | null>('portfolio.getBriefing', {}),
    /* Once per mount. Polling this would re-serve the same briefing after it
       had been confirmed, and the line would flicker back. */
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });

  const { mutate: confirm } = useMutation(modelenceMutation('portfolio.confirmBriefing'));

  /* Guards a double-confirm from React's development double-effect and from
     any re-render between the call and the marker actually moving. */
  const confirmed = useRef<string | null>(null);

  const sinceIso = data?.sinceIso ?? null;

  useEffect(() => {
    if (!sinceIso || confirmed.current === sinceIso) return;

    const spend = () => {
      if (document.hidden || confirmed.current === sinceIso) return;
      confirmed.current = sinceIso;
      confirm({ sinceIso });
    };

    /* Visible now: spend it. Hidden: wait, and spend the first time this tab
       is actually looked at. A tab opened in the background and never brought
       forward never spends anything, which is the point. */
    if (!document.hidden) {
      spend();
      return;
    }

    document.addEventListener('visibilitychange', spend);
    return () => document.removeEventListener('visibilitychange', spend);
  }, [sinceIso, confirm]);

  if (!data) return null;

  return (
    <p className="animate-fade-in flex items-start gap-2 text-xs leading-relaxed text-mute">
      <History className="mt-0.5 size-3.5 shrink-0 text-faint" aria-hidden="true" />
      <span>
        {/* Steel, not gold. Gold is for things you can press, and this is a
            statement. */}
        <span className="text-bone-dim">Since you last looked — </span>
        {data.line}
      </span>
    </p>
  );
}
