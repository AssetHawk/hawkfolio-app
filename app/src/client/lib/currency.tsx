/**
 * The display currency, available to every component without prop-drilling.
 *
 * A React context rather than a module-level variable, and the distinction is
 * load-bearing: `shared/currency.ts` is imported by server code too, including
 * the alert cron, which formats figures for *many* users in one pass. A
 * "current currency" global would let one reader's setting leak into another
 * reader's email. Every server-side format takes its rate as an argument; only
 * the browser, where there is exactly one reader, gets to hold it ambiently.
 *
 * `useMoney()` returns a formatter rather than a rate, so call sites read
 * `money(total)` — the same shape as the `formatUsd(total)` they replace. That
 * matters at ~200 call sites: a migration that also changes the call shape is a
 * migration that gets abandoned half-finished, leaving a page with two
 * currencies on it.
 */

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { modelenceQuery } from '@modelence/react-query';

import { USD_RATE, formatMoney, type FxRate } from '@/shared/currency';

const FxContext = createContext<FxRate>(USD_RATE);

/**
 * Wraps the app. Defaults to USD while the preference is loading, rather than
 * to em dashes — the overwhelmingly common case is that USD is the answer, and
 * a dashboard that flashes dashes on every navigation looks broken.
 */
export function CurrencyProvider({ children }: { children: ReactNode }) {
  const { data } = useQuery({
    ...modelenceQuery<FxRate>('portfolio.getDisplayCurrency', {}),
    // Rates are cached for an hour server-side; re-asking on every mount only
    // costs a round trip to learn the same thing.
    staleTime: 5 * 60 * 1000,
    // Signed-out visitors have no preference, and the landing page should not
    // show an error because of it.
    retry: false,
  });

  return <FxContext.Provider value={data ?? USD_RATE}>{children}</FxContext.Provider>;
}

/** The raw rate, for the few places that need to explain it rather than use it. */
export function useFxRate(): FxRate {
  return useContext(FxContext);
}

/**
 * What `useMoney()` hands back.
 *
 * Named so that plain helpers — the ones called from inside JSX but which are
 * not components — can take the formatter as a parameter instead of calling the
 * hook themselves. A hook in a non-component is a rules-of-hooks violation no
 * type checker catches, so the type exists to make the alternative easy.
 */
export type MoneyFormatter = (value: number | null, opts?: { compact?: boolean }) => string;

/**
 * `money(value, { compact })` — a drop-in for `formatUsd` that respects the
 * reader's currency. Returns an em dash for null, and also when the rate could
 * not be read; it never falls back to dollars wearing a foreign symbol.
 */
export function useMoney(): MoneyFormatter {
  const fx = useFxRate();
  return useMemo(
    () => (value: number | null, opts: { compact?: boolean } = {}) => formatMoney(value, fx, opts),
    [fx]
  );
}
