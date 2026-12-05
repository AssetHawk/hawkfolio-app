import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { modelenceQuery } from '@modelence/react-query';
import { ArrowDownRight, ArrowUpRight, Clock, Info, Route } from 'lucide-react';
import { Link } from 'react-router-dom';
import Page from '@/client/components/Page';
import NetWorthPath from '@/client/components/portfolio/NetWorthPath';
import YieldForecastRiver, {
  YieldForecastReadout,
} from '@/client/components/portfolio/YieldForecastRiver';
import { ASSET_CLASS_META } from '@/client/lib/assetClasses';
import { deltaClass, formatPct } from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import { useCountUp } from '@/client/lib/useCountUp';
import { cn } from '@/client/lib/utils';
import {
  HISTORY_RANGES,
  type AccrualForecast,
  type HistoryRange,
  type PortfolioHistory,
} from '@/shared/portfolio';

const RANGE_LABEL: Record<HistoryRange, string> = {
  '7d': '7 days',
  '30d': '30 days',
  '90d': '90 days',
  all: 'All',
};

export default function TimelinePage() {
  const money = useMoney();
  /*
   * Narrow screens open on 7 days, wide ones on 30.
   *
   * Thirty points across a phone's width is roughly nine pixels a day: the
   * monotone curve still draws, but no single day is reachable with a thumb and
   * the crosshair snaps past three of them at a time. Seven is the range where
   * a tap lands on the day it looks like it landed on.
   *
   * Read once, in the initialiser, and never again. Making this reactive would
   * mean a rotation or a resized window overriding a choice the owner made by
   * hand, which is a worse failure than opening on the wrong range.
   */
  const [range, setRange] = useState<HistoryRange>(() =>
    typeof window !== 'undefined' && window.innerWidth < 640 ? '7d' : '30d'
  );

  const { data, isLoading, error } = useQuery({
    ...modelenceQuery<PortfolioHistory>('portfolio.getHistory', { range }),
    refetchInterval: 120_000,
  });

  /* Its own query, because it is its own subject: a null answer means "not
     enough recorded accrual to say anything", which is a supported state and
     must not take the net-worth path down with it. */
  const { data: forecast } = useQuery({
    ...modelenceQuery<AccrualForecast | null>('portfolio.getAccrualForecast'),
    refetchInterval: 120_000,
  });

  const latest = data?.points.at(-1);
  // A history of only zero-value days (e.g. everything was removed) has nothing
  // to draw — show the empty state rather than a flat line on the floor.
  const hasPath = !!data && data.points.some((point) => point.totalValue > 0);

  // Counts up once, on arrival, while the path traces itself beneath it. Later
  // values (refetch, range switch) snap — see the hook for why.
  const headline = useCountUp(latest?.totalValue ?? null);

  return (
    <Page seo={{ title: 'Flight path' }}>
      <div className="flex flex-col gap-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="animate-rise">
            <h1 className="text-2xl font-bold text-bone sm:text-[28px]">Net worth flight path</h1>
            <p className="mt-1 max-w-xl text-sm text-mute">
              One reading per day, stacked by asset class — so you can see which part of the
              portfolio actually moved the total.
            </p>
          </div>
          <div className="flex animate-rise gap-1 rounded-lg border border-line bg-navy-light p-1">
            {HISTORY_RANGES.map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => setRange(option)}
                aria-pressed={option === range}
                className={cn(
                  'num cursor-pointer rounded-md px-3 py-1.5 text-xs transition-colors duration-200',
                  option === range
                    ? 'bg-navy-lift text-bone'
                    : 'text-mute hover:text-bone-dim'
                )}
              >
                {option === 'all' ? 'All' : option}
              </button>
            ))}
          </div>
        </div>

        {error && (
          <div className="animate-fade-in rounded-lg border border-loss-deep bg-loss/10 px-4 py-3 text-sm text-loss">
            {(error as Error).message}
          </div>
        )}

        {isLoading && <div className="h-96 animate-pulse rounded-xl border border-line bg-navy" />}

        {data && !hasPath && <NoHistoryYet />}

        {data && hasPath && (
          <section className="animate-rise rounded-xl border border-line bg-navy p-5 sm:p-6">
            <div className="flex flex-wrap items-end justify-between gap-6">
              <div>
                <span className="text-xs font-medium text-faint">
                  Latest reading
                </span>
                <p className="num mt-1.5 text-3xl font-semibold leading-none text-bone sm:text-4xl">
                  {money(headline, { compact: true })}
                </p>
                <div className="mt-3 flex items-center gap-1.5 text-sm">
                  <span className="text-xs text-faint">
                    {RANGE_LABEL[range]}
                  </span>
                  {data.change === null ? (
                    <span className="text-xs text-mute">needs a second day of history</span>
                  ) : (
                    <span className={cn('num flex items-center gap-1', deltaClass(data.change))}>
                      {data.change >= 0 ? (
                        <ArrowUpRight className="size-3.5" aria-hidden="true" />
                      ) : (
                        <ArrowDownRight className="size-3.5" aria-hidden="true" />
                      )}
                      {money(Math.abs(data.change), { compact: true })}
                      {data.changePct !== null && (
                        <span className="text-xs opacity-80">({formatPct(data.changePct)})</span>
                      )}
                    </span>
                  )}
                </div>
              </div>

              {/* Legend keys arrive one after another, so the eye picks up the
                  colour mapping before the bands finish filling in below. */}
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                {data.classes.map((assetClass, index) => {
                  const meta = ASSET_CLASS_META[assetClass];
                  return (
                    <span
                      key={assetClass}
                      className="flex animate-fade-in items-center gap-2 text-xs text-bone-dim"
                      style={{ animationDelay: `${120 + index * 80}ms` }}
                    >
                      <span
                        className="size-2.5 rounded-sm"
                        style={{ backgroundColor: meta.hex }}
                        aria-hidden="true"
                      />
                      {meta.label}
                    </span>
                  );
                })}
              </div>
            </div>

            <div className="mt-6">
              <NetWorthPath history={data} />
            </div>

            <div className="mt-4 space-y-2 border-t border-line pt-4 text-xs text-faint">
              <p className="flex items-center gap-2">
                <Clock className="size-3.5" aria-hidden="true" />
                {data.totalDays === 1
                  ? 'One day recorded so far — the path extends as days accumulate.'
                  : `${data.totalDays} days recorded. A snapshot lands every few hours; each day keeps its latest reading.`}
              </p>
              {/* Only when there is a tick to explain. A key for a mark nobody
                  can see is a legend for an empty chart. */}
              {data.points.some((point) => point.actions > 0) && (
                <p className="flex items-center gap-2">
                  <span
                    className="ml-[6px] mr-[6px] h-3 w-px shrink-0 bg-gold"
                    aria-hidden="true"
                  />
                  Gold ticks are days you changed what you hold — added, removed, or connected
                  something. Everything between them is the market.
                </p>
              )}
            </div>
          </section>
        )}

        {forecast && <ForecastSection forecast={forecast} />}
      </div>
    </Page>
  );
}

/**
 * The forecast river and what it means, in words. Renders only when the server
 * was willing to publish a rate — there is deliberately no empty state here,
 * because "we have not measured enough yet" is better said by absence than by a
 * card explaining its own uselessness.
 */
function ForecastSection({ forecast }: { forecast: AccrualForecast }) {
  const money = useMoney();
  const named = forecast.assets.slice(0, 4);

  return (
    <section
      className="animate-rise rounded-xl border border-line bg-navy p-5 sm:p-6"
      style={{ animationDelay: '90ms' }}
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-bone">Yield forecast river</h2>
          <p className="mt-1 max-w-xl text-sm text-mute">
            Rewards that actually landed, valued at today's prices, carried forward at the rate
            they landed at. An estimate — not a promise, and not a price prediction.
          </p>
        </div>
        {named.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            {named.map((asset, index) => (
              <span
                key={asset.label}
                className="animate-fade-in text-xs text-bone-dim"
                style={{ animationDelay: `${120 + index * 80}ms` }}
              >
                {asset.label}
                <span className="num ml-1.5 text-faint">
                  {money(asset.usdPerDay)}/day
                </span>
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="mt-5">
        <YieldForecastReadout forecast={forecast} />
      </div>

      <div className="mt-5">
        <YieldForecastRiver forecast={forecast} />
      </div>

      <div className="mt-4 space-y-2 border-t border-line pt-4 text-xs text-faint">
        <p className="flex items-start gap-2">
          <Info className="mt-px size-3.5 shrink-0" aria-hidden="true" />
          <span>
            Each position is measured over its own recorded days — {forecast.samples} measurement
            {forecast.samples === 1 ? '' : 's'} across {forecast.history.length} day
            {forecast.history.length === 1 ? '' : 's'} — and the rate is the median of each, added
            up. The range assumes every position repeats its worst, then its best, recorded day at
            once, so it is wider than any single day that happened. Not a modelled confidence
            interval. A deposit into an earning position looks the same on chain as a reward, so a
            day you added funds can read high.
          </span>
        </p>
        {forecast.pricingGap && (
          <p className="pl-[22px]">
            Growing but left out for want of a recorded price: {forecast.pricingGap}.
          </p>
        )}
        {forecast.derivedGap && (
          <p className="pl-[22px]">
            Left out because its size is a pool ratio rather than a token count, so a change in it
            is not evidence that anything was earned: {forecast.derivedGap}.
          </p>
        )}
        {forecast.valueOnlyGap && (
          <p className="pl-[22px]">
            Left out because it is recorded as a dollar value rather than a token count, and a
            dollar figure cannot say which part of a change was earned: {forecast.valueOnlyGap}.
          </p>
        )}
      </div>
    </section>
  );
}

function NoHistoryYet() {
  return (
    <section className="animate-rise flex flex-col items-center justify-center rounded-xl border border-dashed border-line bg-navy/60 px-6 py-16 text-center">
      <span className="flex size-12 items-center justify-center rounded-lg border border-gold-deep bg-gold/10 text-gold">
        <Route className="size-5" aria-hidden="true" />
      </span>
      <h2 className="mt-5 text-lg font-semibold text-bone">The flight path hasn't started yet</h2>
      <p className="mt-2 max-w-sm text-sm text-mute">
        History is recorded going forward — one point per day, starting with your first holding.
        Nothing here is back-filled, so the line only shows value you actually held.
      </p>
      <Link
        to="/"
        className="mt-6 rounded-md border border-gold-deep bg-gold/10 px-4 py-2 text-sm text-gold transition-colors hover:bg-gold/20"
      >
        Add a holding
      </Link>
    </section>
  );
}
