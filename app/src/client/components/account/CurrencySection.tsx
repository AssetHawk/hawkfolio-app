/**
 * Choosing the currency every figure is displayed in.
 *
 * This changes nothing about what is stored. Cost basis, snapshots and the
 * net-worth history stay in dollars, and switching back and forth is lossless —
 * the only thing that moves is the last step before a number reaches a screen.
 *
 * The rate's age is shown rather than hidden. A converted total is two
 * measurements multiplied together, and the reader is entitled to know how old
 * the second one is before treating the result as current.
 */

import { useCallback, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createQueryKey, modelenceMutation, modelenceQuery } from '@modelence/react-query';
import { Coins } from 'lucide-react';

import { AuthNotice } from '@/client/components/auth/AuthNotice';
import { formatAgo } from '@/client/lib/format';
import { cn } from '@/client/lib/utils';
import {
  CURRENCY_LABELS,
  DISPLAY_CURRENCIES,
  type DisplayCurrency,
  type FxRate,
} from '@/shared/currency';

export function CurrencySection() {
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery(
    modelenceQuery<FxRate>('portfolio.getDisplayCurrency', {})
  );

  const [error, setError] = useState<string | null>(null);
  const { mutateAsync: setCurrency, isPending } = useMutation(
    modelenceMutation('portfolio.setDisplayCurrency')
  );

  const apply = useCallback(
    async (currency: DisplayCurrency) => {
      setError(null);
      try {
        await setCurrency({ currency });
        /* The same query key the provider at the app root subscribes to, so
           invalidating it re-renders every figure in the app at once rather
           than leaving this page converted and the rest in dollars. */
        await queryClient.invalidateQueries({
          queryKey: createQueryKey('portfolio.getDisplayCurrency', {}),
        });
      } catch (caught) {
        setError((caught as Error).message);
      }
    },
    [setCurrency, queryClient]
  );

  if (isLoading || !data) {
    return <div className="h-24 animate-pulse rounded-lg bg-navy-light/60" />;
  }

  const selected = data.currency;

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {DISPLAY_CURRENCIES.map((currency) => {
          const active = currency === selected;
          return (
            <button
              key={currency}
              type="button"
              disabled={isPending}
              onClick={() => apply(currency)}
              className={cn(
                'rounded-lg border px-4 py-3 text-left transition-colors',
                active
                  ? 'border-gold/60 bg-gold/10'
                  : 'border-line bg-navy-light/30 hover:border-line-bright'
              )}
            >
              <div
                className={cn(
                  'num text-sm font-semibold',
                  active ? 'text-gold' : 'text-bone-dim'
                )}
              >
                {currency}
              </div>
              <div className="mt-0.5 text-xs text-mute">{CURRENCY_LABELS[currency]}</div>
            </button>
          );
        })}
      </div>

      <p className="flex items-start gap-2 text-xs leading-relaxed text-faint">
        <Coins className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        {selected === 'USD' ? (
          <span>
            Everything is priced in dollars upstream, so nothing is being converted.
          </span>
        ) : data.rate === null ? (
          /* No parity fallback, and the UI says why: a figure labelled in the
             wrong currency is worse than a missing figure. */
          <span className="text-loss">
            The {CURRENCY_LABELS[selected].toLowerCase()} rate could not be read, so amounts
            will show as a dash until it comes back. Switch to USD to see them now.
          </span>
        ) : (
          <span>
            One US dollar is {data.rate.toPrecision(4)} {selected}
            {data.fetchedAt ? `, read ${formatAgo(data.fetchedAt)}` : ''}. Amounts are stored
            and priced in dollars and converted for display, so a {selected} total moves when
            your holdings move and when the exchange rate does.
          </span>
        )}
      </p>

      {error && <AuthNotice tone="error">{error}</AuthNotice>}
    </div>
  );
}
