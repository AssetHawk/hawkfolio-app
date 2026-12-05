import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { modelenceMutation, modelenceQuery } from '@modelence/react-query';
import { useSession } from 'modelence/client';

import type { CompositionEvent } from '@/shared/portfolioEvents';

/**
 * One reader of composition events for the whole app.
 *
 * There are two surfaces that react to a composition change — the chip beside the
 * net-worth total and the arrival flourish in the shell — and the read that
 * fetches an event also *consumes* it. Two independent readers would race: whoever
 * polled first would acknowledge the row and the other would never see it, with
 * the winner varying by page and by timing. So the query and the acknowledgement
 * live here, once, and the surfaces are consumers.
 *
 * Mounted in the shell rather than on a page, because the mutations that write
 * these rows run wherever the user happens to be — /wallets, /exchanges, a dialog
 * on the dashboard — and the flourish should play there, not on their next visit
 * to the overview.
 */

const CompositionEventContext = createContext<CompositionEvent | null>(null);

/**
 * The composition event that just arrived, or null. Already acknowledged: a
 * consumer's only job is to show it.
 */
export function useCompositionEvent(): CompositionEvent | null {
  return useContext(CompositionEventContext);
}

/**
 * How long an arrived event stays on offer to consumers.
 *
 * Long enough for a surface mounting in the same beat to pick it up, short enough
 * that navigating to the dashboard two minutes later does not replay it. The
 * server's five-minute freshness window governs whether a row is worth showing at
 * all; this governs how long one stays live in the client after it has been.
 */
const OFFER_MS = 6000;

export function CompositionEventProvider({ children }: { children: ReactNode }) {
  /* The shell renders signed out too, and this query requires a session. */
  const { user } = useSession();

  const { data } = useQuery({
    ...modelenceQuery<CompositionEvent | null>('portfolio.getCompositionEvent', {}),
    refetchInterval: 30_000,
    enabled: Boolean(user),
  });

  const { mutate: acknowledge } = useMutation(
    modelenceMutation('portfolio.acknowledgeCompositionEvent')
  );

  const [current, setCurrent] = useState<CompositionEvent | null>(null);
  const [seen] = useState(() => new Set<string>());

  useEffect(() => {
    if (!data || seen.has(data.id)) return;
    seen.add(data.id);
    /* Acknowledged on arrival, not on display. The row's purpose is "has this been
       delivered to a client", and it has been. */
    acknowledge({ id: data.id });
    setCurrent(data);
  }, [data, seen, acknowledge]);

  useEffect(() => {
    if (!current) return;
    const timer = window.setTimeout(() => setCurrent(null), OFFER_MS);
    return () => window.clearTimeout(timer);
  }, [current]);

  return (
    <CompositionEventContext.Provider value={current}>{children}</CompositionEventContext.Provider>
  );
}
