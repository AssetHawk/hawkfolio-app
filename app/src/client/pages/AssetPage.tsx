'use client';

/**
 * One asset, and every place it is held.
 *
 * Reads the same `portfolio.getPortfolio` payload the overview reads and runs
 * the same `groupHoldings()` over it. That is not laziness about caching — it
 * is what guarantees the requirement that the sum at the top of this page
 * equals the number on the overview. There is no second query that could
 * answer differently, and no second aggregation that could round differently.
 * A sync that changes a balance moves both screens on the same refetch.
 *
 * Each row in the breakdown is still an individual holding, so clicking one
 * opens the existing position panel — where the chart, the cost basis and the
 * edit and remove controls have always lived. Editing an aggregate is not a
 * thing; editing the position inside it is.
 */

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { modelenceQuery } from '@modelence/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  Building2,
  ChevronRight,
  PencilLine,
  Radio,
  Wallet,
} from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import Page from '@/client/components/Page';
import { AssetChart, AssetChartSkeleton } from '@/client/components/portfolio/AssetChart';
import { AssetDetailDialog } from '@/client/components/portfolio/AssetDetailDialog';
import { AssetLogo } from '@/client/components/portfolio/AssetLogo';
import { Button } from '@/client/components/ui/Button';
import { ASSET_CLASS_META } from '@/client/lib/assetClasses';
import { deltaClass, formatPct, formatQuantity, formatShare } from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import { cn } from '@/client/lib/utils';
import { groupHoldings, sourceShare, type AssetGroup } from '@/shared/assetGroups';
import type { AssetChartResult, PortfolioSnapshot, PricedHolding } from '@/shared/portfolio';

export default function AssetPage() {
  const { key = '' } = useParams<{ key: string }>();
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const { data, isLoading, error } = useQuery({
    ...modelenceQuery<PortfolioSnapshot>('portfolio.getPortfolio', {}),
    refetchInterval: 90_000,
  });

  const group = useMemo(
    () => groupHoldings(data?.holdings ?? []).find((candidate) => candidate.key === key) ?? null,
    [data, key]
  );

  /*
   * The chart is per holding id, but every position in a group prices off the
   * same feed, so any priced one stands for the asset. The largest is picked
   * because `sources` is value-ordered and the biggest position is the most
   * likely to be live-fed rather than hand-priced.
   */
  const chartHoldingId = group?.sources.find((source) => source.priceSource === 'live')?.id ?? null;

  const { data: chartData, isLoading: chartLoading } = useQuery({
    ...modelenceQuery<AssetChartResult>('portfolio.getAssetChart', { id: chartHoldingId ?? '' }),
    enabled: Boolean(chartHoldingId),
    staleTime: 5 * 60_000,
  });

  const selected = group?.sources.find((source) => source.id === selectedId) ?? null;

  return (
    <Page seo={{ title: group ? `${group.symbol}` : 'Asset' }}>
      <div className="flex flex-col gap-6">
        <Link
          to="/"
          className="animate-fade-in flex w-fit items-center gap-1.5 text-sm text-mute transition-colors hover:text-gold"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          Back to overview
        </Link>

        {error && (
          <div className="animate-fade-in rounded-lg border border-loss-deep bg-loss/10 px-4 py-3 text-sm text-loss">
            {(error as Error).message}
          </div>
        )}

        {isLoading && <Skeleton />}

        {!isLoading && !error && !group && <NotHeld />}

        {group && (
          <>
            <Header group={group} />

            <section className="animate-rise stagger-1 rounded-xl border border-line bg-navy p-5 sm:p-6">
              <h2 className="text-xs font-medium text-faint">Recent price</h2>
              <div className="mt-3">
                {chartLoading && <AssetChartSkeleton />}
                {!chartLoading && chartData?.chart && <AssetChart chart={chartData.chart} />}
                {!chartLoading && !chartData?.chart && (
                  <div className="flex h-[120px] items-center justify-center rounded-lg border border-dashed border-line px-6 text-center text-sm text-mute">
                    {chartData?.note ??
                      (chartHoldingId
                        ? 'No price history available.'
                        : `No live feed for ${group.symbol}, so there is no price line to draw.`)}
                  </div>
                )}
              </div>
            </section>

            <section className="animate-rise stagger-2 rounded-xl border border-line bg-navy p-5 sm:p-6">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-base font-semibold text-bone">Where it is held</h2>
                <p className="text-xs text-mute">
                  {group.sources.length} position{group.sources.length === 1 ? '' : 's'} · adds up to{' '}
                  <span className="num text-bone-dim">
                    {formatQuantity(group.quantity)} {group.symbol}
                  </span>
                </p>
              </div>

              <ul className="mt-4 divide-y divide-line/70">
                {group.sources.map((source, index) => (
                  <SourceRow
                    key={source.id}
                    group={group}
                    source={source}
                    index={index}
                    onOpen={() => setSelectedId(source.id)}
                  />
                ))}
              </ul>

              <p className="mt-4 text-xs text-faint">
                Pick a position to see its cost basis, correct it, or remove it. Positions read off
                a wallet or an exchange are rewritten on every sync.
              </p>
            </section>
          </>
        )}
      </div>

      <AssetDetailDialog
        holding={selected}
        open={selected !== null}
        onOpenChange={(next) => {
          if (!next) setSelectedId(null);
        }}
      />
    </Page>
  );
}

/* ------------------------------------------------------------------ header --- */

function Header({ group }: { group: AssetGroup }) {
  const money = useMoney();
  const meta = ASSET_CLASS_META[group.assetClass];

  return (
    <section className="animate-rise rounded-xl border border-line bg-navy p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-6">
        <div className="flex items-start gap-4">
          <AssetLogo assetClass={group.assetClass} logoUrl={group.logoUrl} size="lg" />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="num text-2xl font-bold text-bone">{group.symbol}</h1>
              {group.priceSource === 'live' && (
                <Radio
                  role="img"
                  aria-label="Live price"
                  className="size-3.5 animate-breathe text-gold"
                />
              )}
              <span
                className="rounded border px-1.5 py-px text-xs"
                style={{
                  borderColor: `${meta.hex}55`,
                  backgroundColor: `${meta.hex}14`,
                  color: meta.hex,
                }}
              >
                {meta.label}
              </span>
            </div>
            {group.name !== group.symbol && (
              <p className="mt-0.5 text-sm text-mute">{group.name}</p>
            )}

            <p className="num mt-4 text-3xl font-semibold leading-none text-bone sm:text-4xl">
              {formatQuantity(group.quantity)}{' '}
              <span className="text-xl text-mute sm:text-2xl">{group.symbol}</span>
            </p>
            <p className="num mt-2 text-lg text-bone-dim">
              {money(group.value)}
              {group.change24hPct !== null && (
                <span className={cn('ml-2 text-sm', deltaClass(group.change24hPct))}>
                  {formatPct(group.change24hPct, { signed: true })} today
                </span>
              )}
            </p>
          </div>
        </div>

        <dl className="grid grid-cols-2 gap-x-8 gap-y-2 text-sm">
          <Stat label={priceLabel(group)} value={money(group.price)} />
          <Stat label="Cost basis" value={money(group.cost)} />
          <Stat
            label="Gain"
            value={
              group.gain === null
                ? '—'
                : `${money(group.gain, { compact: true })}${
                    group.gainPct === null ? '' : ` (${formatPct(group.gainPct, { signed: true })})`
                  }`
            }
            tone={deltaClass(group.gain)}
          />
          <Stat label="Held in" value={`${group.sources.length}`} />
        </dl>
      </div>

      {group.unpricedQuantity > 0 && (
        <p className="animate-fade-in mt-5 flex items-start gap-2 rounded-md border border-loss-deep bg-loss/10 px-3 py-2 text-xs text-loss">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>
            {formatQuantity(group.unpricedQuantity)} {group.symbol} of the{' '}
            {formatQuantity(group.quantity)} above could not be priced
            {group.priceNote ? ` — ${group.priceNote}` : ''}. The balance is complete; the value is
            not.
          </span>
        </p>
      )}
    </section>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div>
      <dt className="text-xs text-faint">{label}</dt>
      <dd className={cn('num mt-0.5 text-bone-dim', tone)}>{value}</dd>
    </div>
  );
}

/**
 * "Manual" is a storage mode, not a claim about who typed the number.
 *
 * A row carries its own price either because someone entered one or because the
 * source measured one the price feeds don't list — a venue's own quote from an
 * exchange sync, or a pool mid from a chain read (METAL on XPR Network is the
 * first of those). Calling the second kind "set by hand" would credit the user
 * with a figure they never chose, so the label follows where the position came
 * from rather than which slot the price sits in.
 */
function priceLabel(group: AssetGroup): string {
  if (group.priceSource !== 'manual') return 'Price';
  const priced = group.sources.filter((source) => source.value !== null);
  return priced.every((source) => source.origin === 'manual')
    ? 'Price (set by hand)'
    : 'Price (measured)';
}

/* --------------------------------------------------------------- breakdown --- */

const ORIGIN_META = {
  wallet: { icon: Wallet, fallback: 'Wallet balance' },
  exchange: { icon: Building2, fallback: 'Exchange balance' },
  manual: { icon: PencilLine, fallback: 'Added by hand' },
} as const;

/**
 * A position's own name is only worth showing when it says something the group
 * heading doesn't. "FLR staked with validators" does; a row called "Flare"
 * inside the Flare group does not, and would just repeat the title twice per
 * line. When it says nothing, the generic label for the origin is used instead.
 */
function positionLabel(group: AssetGroup, source: PricedHolding): string {
  const name = source.name.trim();
  const distinctive = name !== '' && name !== group.name && name.toUpperCase() !== group.symbol;
  return distinctive ? name : ORIGIN_META[source.origin].fallback;
}

function containerLabel(source: PricedHolding): string {
  if (source.origin === 'wallet') return source.walletLabel ?? 'Wallet';
  if (source.origin === 'exchange') return source.exchangeLabel ?? 'Exchange';
  return 'Entered manually';
}

function SourceRow({
  group,
  source,
  index,
  onOpen,
}: {
  group: AssetGroup;
  source: PricedHolding;
  index: number;
  onOpen: () => void;
}) {
  const money = useMoney();
  const share = sourceShare(group, source);
  const Icon = ORIGIN_META[source.origin].icon;

  return (
    <li className="animate-rise" style={{ animationDelay: `${Math.min(index, 8) * 45}ms` }}>
      <button
        type="button"
        onClick={onOpen}
        className="group flex w-full items-center gap-3 rounded-md px-2 py-3 text-left transition-colors hover:bg-navy-light/60 focus-visible:bg-navy-light/60 focus-visible:outline-none sm:gap-4"
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-line bg-navy-light text-mute transition-colors group-hover:text-gold">
          <Icon className="size-4" aria-hidden="true" />
        </span>

        {/*
          The amount sits in this column rather than one of its own for the
          same reason it does on the overview list: a fixed quantity column
          cannot shrink, so on a narrow screen it starves the label beside it.
        */}
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm text-bone">{positionLabel(group, source)}</div>
          <div className="num mt-0.5 truncate text-sm text-bone-dim">
            {formatQuantity(source.quantity)}
            <span className="ml-1 text-xs text-faint">{group.symbol}</span>
            <span className="ml-1.5 text-xs text-faint">· {formatShare(share)} of holding</span>
          </div>
          <div className="truncate text-xs text-mute">{containerLabel(source)}</div>
          {/*
            A bar rather than another number: the eye reads "most of it is in
            one place" from a bar without doing any arithmetic.
          */}
          <div className="mt-1.5 h-1 w-full max-w-[200px] overflow-hidden rounded-full bg-navy-lift">
            <div
              className="animate-bar-grow h-full origin-left rounded-full bg-gold/50"
              style={{ width: `${Math.max(share * 100, 1.5)}%` }}
            />
          </div>
        </div>

        <div className="w-20 shrink-0 text-right sm:w-28">
          <div className="num text-sm font-medium text-bone">
            {money(source.value, { compact: true })}
          </div>
          {source.value === null && (
            <div className="text-xs text-loss">{source.priceNote ?? 'no price'}</div>
          )}
        </div>

        <ChevronRight
          className="size-4 shrink-0 text-faint transition-all group-hover:translate-x-0.5 group-hover:text-gold"
          aria-hidden="true"
        />
      </button>
    </li>
  );
}

/* ------------------------------------------------------------------ states --- */

function NotHeld() {
  return (
    <section className="animate-rise flex flex-col items-center justify-center rounded-xl border border-dashed border-line bg-navy/60 px-6 py-16 text-center">
      <h1 className="text-lg font-semibold text-bone">You don't hold this asset</h1>
      <p className="mt-2 max-w-sm text-sm text-mute">
        Nothing in the portfolio matches this link. It may have been removed, or a sync may have
        dropped the last position in it.
      </p>
      <Link to="/" className="mt-6">
        <Button variant="outline" leftIcon={<ArrowLeft className="size-4" />}>
          Back to overview
        </Button>
      </Link>
    </section>
  );
}

function Skeleton() {
  return (
    <div className="space-y-4" aria-busy="true">
      <div className="h-48 animate-pulse rounded-xl border border-line bg-navy" />
      <div className="h-56 animate-pulse rounded-xl border border-line bg-navy" />
      <div className="h-64 animate-pulse rounded-xl border border-line bg-navy" />
    </div>
  );
}
