import { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { modelenceMutation, modelenceQuery } from '@modelence/react-query';
import { useSession } from 'modelence/client';

import HawkMark from '@/client/components/HawkMark';
import { prefersReducedMotion } from '@/client/lib/motion';
import type { MilestoneType } from '@/shared/milestones';

/**
 * The mark in the navigation bar, which takes flight once for a crossed
 * milestone and then never again.
 *
 * "Never again" is a server-side guarantee: the `(userId, milestoneType)` unique
 * index means a reload, a second tab, a different device or a cleared browser all
 * get nothing once it has been spent. See `server/portfolio/milestones.ts`.
 *
 * What is *not* the guarantee, and this is the correction to how it first
 * shipped: reading the milestone no longer spends it. The claim happens here,
 * after the animation has actually begun playing on a page someone can see. The
 * original version claimed on read, which meant a milestone could be consumed by
 * a backgrounded tab — and one was, in development, before any user saw it. A
 * once-in-a-lifetime moment cannot be spent by a render nobody watched.
 *
 * Turning it off is one config flag (`portfolio.milestoneMoments`); with it false
 * the query returns null without reading anything, and this renders exactly the
 * mark it rendered before the feature existed.
 */

/** Matches --animate-soar. */
const SOAR_MS = 2000;

/** Resolves once the document is actually on screen. */
function whenVisible(run: () => void): () => void {
  if (!document.hidden) {
    run();
    return () => undefined;
  }
  const onVisible = () => {
    if (document.hidden) return;
    document.removeEventListener('visibilitychange', onVisible);
    run();
  };
  document.addEventListener('visibilitychange', onVisible);
  return () => document.removeEventListener('visibilitychange', onVisible);
}

export function MilestoneMark({ className }: { className?: string }) {
  /* The mark is in the shell, which also renders signed out. `getMilestone`
     requires a session, so asking without one is a guaranteed auth error. */
  const { user } = useSession();

  /*
   * Asked once per mount, never polled. A milestone is not news that arrives
   * while you sit on a page — it is something true when you show up.
   */
  const { data } = useQuery({
    ...modelenceQuery<MilestoneType | null>('portfolio.getMilestone', {}),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: 1,
    enabled: Boolean(user),
  });

  const { mutate: confirm } = useMutation(modelenceMutation('portfolio.confirmMilestone'));

  const [soaring, setSoaring] = useState(false);
  /* Local guard so a re-render cannot re-fire the same one within a session. The
     durable guarantee is the server's index; this just avoids the noise. */
  const [played] = useState(() => new Set<MilestoneType>());

  useEffect(() => {
    if (!data || played.has(data)) return;

    /*
     * Wait for the tab to be visible before spending it. This is the whole fix:
     * `document.hidden` is true for a tab restored in the background, a prerender,
     * or a window behind another — all of which used to consume the milestone
     * while the animation played to nobody.
     */
    let timer: number | undefined;
    const cancel = whenVisible(() => {
      played.add(data);

      /*
       * Reduced motion gets no animation but does spend the milestone, and that
       * is deliberate: nothing here will ever be shown to this user, so holding
       * it open indefinitely just means a stale unclaimed row and a repeated read
       * on every mount, with the eventual payoff being a years-old celebration if
       * they ever change the setting.
       */
      if (!prefersReducedMotion()) {
        setSoaring(true);
        timer = window.setTimeout(() => setSoaring(false), SOAR_MS);
      }

      /* Claimed at the *start* of the animation, not the end. Navigating away
         mid-flight still means it was seen; losing it to an early unmount would
         not. */
      confirm({ milestoneType: data });
    });

    return () => {
      cancel();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [data, played, confirm]);

  return <HawkMark className={className} soaring={soaring} />;
}
