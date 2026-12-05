import { useCallback, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { modelenceQuery, createQueryKey } from '@modelence/react-query';
import {
  ArrowDownRight,
  ArrowUpRight,
  Eye,
  EyeOff,
  Layers,
  RefreshCw,
  Route,
  Search,
  Target,
  Wallet,
  X,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import Page from '@/client/components/Page';
import { AddHoldingDialog } from '@/client/components/portfolio/AddHoldingDialog';
import { AllocationRing } from '@/client/components/portfolio/AllocationRing';
import { AssetList } from '@/client/components/portfolio/AssetList';
import { BriefingLine } from '@/client/components/portfolio/BriefingLine';
import { CompositionChip } from '@/client/components/portfolio/CompositionChip';
import { CoverSection } from '@/client/components/portfolio/CoverSection';
import { DebtsSection } from '@/client/components/portfolio/DebtsSection';
import DefiSnapshotPanel from '@/client/components/portfolio/DefiSnapshotPanel';
import IdleCapitalSpotlight from '@/client/components/portfolio/IdleCapitalSpotlight';
import { Button } from '@/client/components/ui/Button';
import { Input } from '@/client/components/ui/Input';
import {
  deltaClass,
  formatClock,
  formatPct,
} from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import { cn } from '@/client/lib/utils';
import { useValueFlash } from '@/client/lib/valueFlash';
import {
  DUST_THRESHOLD_USD,
  filterAssetGroups,
  groupHoldings,
  partitionDust,
} from '@/shared/assetGroups';
import type { DefiSnapshot } from '@/shared/defiSnapshot';
import type { IdleSpotlight } from '@/shared/idleCapital';
import type { NftGallery, PortfolioSnapshot } from '@/shared/portfolio';
import { FeaturedStage, type StageItem } from '@/client/components/nft/FeaturedStage';

/**
 * Below this many assets, a search box is furniture: the list already fits on
 * one screen and the field only adds a control to ignore. Above it, scanning
 * starts to lose to typing.
 */
const SEARCH_THRESHOLD = 8;

export default function HomePage() {
  const queryClient = useQueryClient();
  /* Reads the reader's display currency from context and applies it at render
     time. The stored figures are still dollars — see `shared/currency.ts`. */
  const money = useMoney();
  const { data, isLoading, isFetching, error } = useQuery({
    ...modelenceQuery<PortfolioSnapshot>('portfolio.getPortfolio', {}),
    refetchInterval: 90_000,
  });

  /* Its own query: it reads recorded Flare snapshots rather than the priced
     holdings, and an idle nudge failing must never take the overview with it. */
  const { data: idle } = useQuery({
    ...modelenceQuery<IdleSpotlight>('portfolio.getIdleCapital'),
    refetchInterval: 180_000,
  });

  /* Its own query, and the slowest one on the page: it fans out to four chains'
     RPCs, so folding it into the overview read would make the headline figure
     wait on the least reliable node. Refetched half as often as the headline —
     a lending health factor does not move on a 90-second scale. */
  const { data: defi } = useQuery({
    ...modelenceQuery<DefiSnapshot>('portfolio.getDefiSnapshot'),
    refetchInterval: 180_000,
  });

  /*
   * The gallery, only so the overview can show one picture from it.
   *
   * Safe to put on the busiest page in the app because `getGallery` reads the
   * cached collection rows and touches no chain — unlike listing the pieces
   * inside a collection, which costs a ledger read per call. It is also the
   * same query key the gallery page uses, so arriving there from here is a
   * cache hit rather than a second fetch.
   *
   * No refetch interval: a set of NFTs does not change while you watch, and it
   * is refreshed by the wallet sync that owns it.
   */
  const { data: gallery } = useQuery({
    ...modelenceQuery<NftGallery>('portfolio.getGallery', {}),
  });

  /*
   * Put-away collections are excluded. Someone who hid a tile on the gallery
   * did it to stop looking at it, and the overview resurrecting it at four
   * times the size would be the app overruling that.
   */
  const featured = useMemo<StageItem[]>(
    () =>
      (gallery?.items ?? [])
        .filter((item) => !item.hidden)
        .map((item) => ({
          id: item.id,
          imageUrl: item.art?.imageUrl ?? null,
          title: item.name,
          /* A count, never a value — the caveat that qualifies an NFT figure
             lives on the gallery page, and this hero is out of its earshot. */
          subtitle: item.quantity === 1 ? 'one piece held' : `${item.quantity} pieces held`,
          to: item.source === 'wallet' ? `/gallery/${item.id}` : undefined,
        })),
    [gallery],
  );

  const refresh = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: createQueryKey('portfolio.getPortfolio', {}) });
  }, [queryClient]);

  /*
   * The same call the asset page makes, over the same payload. Both screens
   * agreeing is a property of that, not something either has to maintain.
   */
  const groups = useMemo(() => groupHoldings(data?.holdings ?? []), [data]);

  /*
   * Debt changes how the headline reads, so it is worth asking the question
   * once. Almost nobody has any — this is false for every user until they
   * borrow on chain, and everything gated on it stays off the screen.
   */
  const hasDebt = (data?.totals.debt ?? 0) > 0;

  /*
   * The headline refetches every 90 seconds while the page sits open. When that
   * comes back with a different number, mark it — otherwise the figure the user
   * is reading is quietly edited underneath them. The usual outcome is the same
   * reading, which marks nothing.
   */
  const headline = data ? (hasDebt ? data.totals.netWorth : data.totals.value) : null;
  const { flashKey, flashClass } = useValueFlash(headline);

  const [search, setSearch] = useState('');
  const searching = search.trim().length > 0;

  /*
   * Airdropped fractions and swap remainders pile up in a real wallet and each
   * one takes a full line to say nothing. They're put away by default.
   */
  const { shown: sizeable, dust } = useMemo(() => partitionDust(groups), [groups]);
  const [showDust, setShowDust] = useState(false);

  /*
   * A search always looks at everything, dust included. Typing a ticker is
   * asking about that one asset, and "no results" because it happens to be
   * worth 40 cents would be a lie the user has no way to see through.
   */
  const pool = searching || showDust ? groups : sizeable;
  const visibleGroups = useMemo(() => filterAssetGroups(pool, search), [pool, search]);
  const searchable = groups.length >= SEARCH_THRESHOLD;

  return (
    <Page seo={{ title: 'Overview' }}>
      <div className="flex flex-col gap-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="animate-rise">
            <h1 className="text-2xl font-bold text-bone sm:text-[28px]">Net worth</h1>
            <p className="mt-1 max-w-lg text-sm text-mute">
              Crypto, equities and NFTs in one ledger — priced together, not side by side.
            </p>
          </div>
          <div className="flex animate-rise items-center gap-2">
            <Button
              variant="outline"
              onClick={refresh}
              leftIcon={<RefreshCw className={cn('size-4', isFetching && 'animate-spin')} />}
            >
              Refresh
            </Button>
            <Link to="/wallets">
              <Button variant="outline" leftIcon={<Wallet className="size-4" />}>
                Connect wallet
              </Button>
            </Link>
            <AddHoldingDialog />
          </div>
        </div>

        {error && (
          <div className="animate-fade-in rounded-lg border border-loss-deep bg-loss/10 px-4 py-3 text-sm text-loss">
            {(error as Error).message}
          </div>
        )}

        {isLoading && <SkeletonPanel />}

        {data && data.holdings.length === 0 && data.liabilities.length === 0 && <EmptyState />}

        {data && (data.holdings.length > 0 || data.liabilities.length > 0) && (
          <>
            {/* Above the figure, not inside it. The number below is current and
                needs no qualifier; this is a separate subject — what has moved
                since this app last said anything — and stacking it keeps the
                headline block untouched on the many days it renders nothing. */}
            <BriefingLine />

            <section className="animate-rise rounded-xl border border-line bg-navy p-5 sm:p-6">
              <div className="flex flex-wrap items-end justify-between gap-6">
                <div>
                  {/*
                    The headline is net of debt, but only *says* so when there is
                    debt to net off. With nothing owed the two numbers are equal,
                    and "Net worth: assets minus nothing" is a distinction that
                    only ever confuses — so this reads exactly as it did before
                    for everyone who has never borrowed.
                  */}
                  {/*
                    The chip sits on the label's line, above the figure, and
                    drifts down into it as it fades. Inline rather than absolute
                    so it cannot cover anything; the row has a fixed height so
                    its arrival and departure move nothing.
                  */}
                  <div className="flex h-5 items-center gap-2">
                    <span className="text-xs font-medium text-faint">
                      {hasDebt ? 'Net worth' : 'Total value'}
                    </span>
                    <CompositionChip />
                  </div>
                  {/*
                    The wrapper exists only to give the change flash something to
                    fill: the figure itself has no padding, and a flash tight to
                    the glyphs reads as a rendering fault. Negative inline margin
                    keeps the number optically aligned with the label above it.
                    Remounting on `flashKey` is what restarts the animation.
                  */}
                  <div
                    key={flashKey}
                    className={cn('-mx-2 mt-1.5 w-fit rounded-md px-2 py-1', flashClass)}
                  >
                    <p className="num text-4xl font-semibold leading-none text-bone sm:text-5xl">
                      {money(hasDebt ? data.totals.netWorth : data.totals.value, {
                        compact: true,
                      })}
                    </p>
                  </div>
                  {hasDebt && (
                    <p className="num mt-2 text-xs text-mute">
                      {money(data.totals.value, { compact: true })} of assets, less{' '}
                      <span className="text-loss">
                        {money(data.totals.debt, { compact: true })}
                      </span>{' '}
                      owed
                    </p>
                  )}
                  <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-sm">
                    <Delta
                      label="24h"
                      amount={data.totals.change24h}
                      pct={data.totals.change24hPct}
                    />
                    <Delta
                      label="Unrealized"
                      amount={data.totals.gain}
                      pct={data.totals.gainPct}
                    />
                  </div>
                </div>
                <dl className="grid grid-cols-2 gap-x-8 gap-y-2 text-sm">
                  <Stat label="Cost basis" value={money(data.totals.cost, { compact: true })} />
                  {/*
                    Assets, not positions — the list below is one line per
                    asset, and the position count is on each asset's own page.

                    Counts everything, including the sub-dollar rows the list
                    puts away. This is a fact about the portfolio, not about the
                    current view, and it sits in the same block as net worth and
                    cost basis, which are also whole-portfolio figures. The list
                    says so itself when the two disagree.
                  */}
                  <Stat label="Assets" value={String(groups.length)} />
                  <Stat label="Classes" value={String(data.byClass.length)} />
                  <Stat label="Priced at" value={formatClock(data.pricedAt)} />
                </dl>
              </div>

              <div className="mt-6 border-t border-line pt-5">
                <div className="mb-4 flex items-center justify-between gap-4">
                  <h2 className="text-xs font-medium text-faint">
                    Allocation
                  </h2>
                  <div className="flex items-center gap-4">
                    <Link
                      to="/allocation"
                      className="flex items-center gap-1.5 text-xs text-mute transition-colors hover:text-gold"
                    >
                      <Target className="size-3.5" aria-hidden="true" />
                      Every position
                    </Link>
                    <Link
                      to="/timeline"
                      className="flex items-center gap-1.5 text-xs text-mute transition-colors hover:text-gold"
                    >
                      <Route className="size-3.5" aria-hidden="true" />
                      Net worth flight path
                    </Link>
                  </div>
                </div>
                {data.byClass.some((slice) => slice.value > 0) ? (
                  <AllocationRing
                    slices={data.byClass}
                    holdings={data.holdings}
                    variant="compact"
                  />
                ) : (
                  <div className="rounded-md border border-dashed border-line px-4 py-6 text-center text-sm text-faint">
                    Allocation appears once at least one holding has a price.
                  </div>
                )}
              </div>
            </section>

            {data.unpricedCount > 0 && (
              <p className="animate-fade-in text-xs text-mute">
                {data.unpricedCount} holding{data.unpricedCount === 1 ? '' : 's'} could not be
                priced — they're excluded from totals. Hover the warning next to the ticker for the
                reason.
              </p>
            )}

            {/* Above the idle spotlight, because it carries the liquidation
                warnings: capital about to be taken outranks capital merely
                earning nothing. Renders nothing without DeFi positions. */}
            {defi && <DefiSnapshotPanel snapshot={defi} />}

            {/* One picture from the gallery, small. It sits below the numbers
                because the overview's job is the figure — the art is what you
                notice after you have read it, not instead. Nothing renders
                when there are no collections. */}
            {featured.length > 0 && (
              <FeaturedStage heading="From your gallery" items={featured} size="sm" />
            )}

            {/* Above the holdings list, because it is about the holdings list:
                a position that is earning nothing is not visible in a row that
                only states what it is worth. Renders nothing when there is
                nothing worth acting on. */}
            {idle && <IdleCapitalSpotlight spotlight={idle} />}

            <section className="animate-rise stagger-2 rounded-xl border border-line bg-navy p-5 sm:p-6">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                <h2 className="text-base font-semibold text-bone">Holdings</h2>
                <div className="flex items-center gap-3">
                  <p className="text-xs text-mute">
                    {searching
                      ? `${visibleGroups.length} of ${groups.length} assets`
                      : 'One line per asset — pick one to see where it is held.'}
                  </p>
                  {/*
                    Hidden while a search is running, because the search is
                    already showing dust and a button offering to unhide what is
                    plainly on screen reads as broken.
                  */}
                  {dust.length > 0 && !searching && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setShowDust((open) => !open)}
                      leftIcon={
                        showDust ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />
                      }
                    >
                      {showDust ? 'Hide small assets' : `Unhide assets (${dust.length})`}
                    </Button>
                  )}
                </div>
              </div>

              {searchable && (
                <AssetSearch value={search} onChange={setSearch} count={groups.length} />
              )}

              {visibleGroups.length > 0 ? (
                <AssetList groups={visibleGroups} />
              ) : searching ? (
                <div className="animate-fade-in rounded-md border border-dashed border-line px-4 py-10 text-center">
                  <p className="text-sm text-mute">
                    Nothing matches "{search.trim()}".
                  </p>
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    className="mt-2 text-xs text-gold transition-opacity hover:opacity-80"
                  >
                    Clear search
                  </button>
                </div>
              ) : dust.length > 0 ? (
                /*
                  Every asset is dust, so the list above is empty and would
                  otherwise read as "you hold nothing" to someone who does.
                */
                <div className="animate-fade-in rounded-md border border-dashed border-line px-4 py-10 text-center">
                  <p className="text-sm text-mute">
                    Every asset is worth under ${DUST_THRESHOLD_USD}, so they're all put
                    away.
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowDust(true)}
                    className="mt-2 text-xs text-gold transition-opacity hover:opacity-80"
                  >
                    Show them anyway
                  </button>
                </div>
              ) : (
                /* Debt but no assets — rare, but the section still renders. */
                <div className="animate-fade-in rounded-md border border-dashed border-line px-4 py-10 text-center text-sm text-mute">
                  Nothing held yet — only what's owed, below.
                </div>
              )}

              {/*
                The reassurance that matters: putting a row out of sight has not
                changed what the portfolio is worth. Same promise the gallery
                makes about a put-away collection.
              */}
              {dust.length > 0 && !searching && !showDust && visibleGroups.length > 0 && (
                <p className="mt-3 animate-fade-in text-xs text-faint">
                  {dust.length} asset{dust.length === 1 ? '' : 's'} under{' '}
                  ${DUST_THRESHOLD_USD} put away — still held, and still counted in the
                  total above.
                </p>
              )}
            </section>

            {/*
              Debts get their own section rather than a red line in the holdings
              list. Mixing them would make every column above mean two things at
              once — a quantity you own and a quantity you owe read identically
              at a glance, and that is precisely the misreading to avoid.
            */}
            <DebtsSection debts={data.liabilities} />

            {/*
              Cover sits last, after the debts, because it is one step further
              from the headline than they are: a debt at least changes the
              total, and a death benefit changes nothing about it at all.
              Renders nothing unless a policy carries one.
            */}
            <CoverSection holdings={data.holdings} />
          </>
        )}
      </div>
    </Page>
  );
}

/**
 * Filter the list by ticker or name.
 *
 * A plain controlled input with no debounce on purpose: the filtering is a
 * synchronous pass over a few dozen objects already in memory, so debouncing
 * would only add latency to something that is already instant.
 */
function AssetSearch({
  value,
  onChange,
  count,
}: {
  value: string;
  onChange: (next: string) => void;
  count: number;
}) {
  return (
    <div className="relative mb-1">
      <Search
        className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-faint"
        aria-hidden="true"
      />
      <Input
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        // Escape is what people already press to abandon a filter; without it
        // the only way out is selecting the text and deleting it.
        onKeyDown={(event) => {
          if (event.key === 'Escape') onChange('');
        }}
        placeholder={`Search ${count} assets — ticker or name`}
        aria-label="Search holdings by ticker or name"
        className="rounded-md pl-9 pr-9"
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label="Clear search"
          className="absolute right-2 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded text-faint transition-colors hover:text-bone focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/30"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-faint">{label}</dt>
      <dd className="num mt-0.5 text-bone-dim">{value}</dd>
    </div>
  );
}

function Delta({
  label,
  amount,
  pct,
}: {
  label: string;
  amount: number | null;
  pct: number | null;
}) {
  const money = useMoney();
  const tone = deltaClass(amount);
  const Arrow = (amount ?? 0) >= 0 ? ArrowUpRight : ArrowDownRight;

  return (
    <span className="flex items-center gap-1.5">
      <span className="text-xs text-faint">{label}</span>
      {amount === null ? (
        <span className="num text-mute">—</span>
      ) : (
        <span className={cn('num flex items-center gap-1', tone)}>
          <Arrow className="size-3.5" aria-hidden="true" />
          {money(Math.abs(amount), { compact: true })}
          {pct !== null && <span className="text-xs opacity-80">({formatPct(pct)})</span>}
        </span>
      )}
    </span>
  );
}

function EmptyState() {
  return (
    <section className="animate-rise flex flex-col items-center justify-center rounded-xl border border-dashed border-line bg-navy/60 px-6 py-16 text-center">
      <span className="flex size-12 items-center justify-center rounded-lg border border-gold-deep bg-gold/10 text-gold">
        <Layers className="size-5" aria-hidden="true" />
      </span>
      <h2 className="mt-5 text-lg font-semibold text-bone">Nothing tracked yet</h2>
      <p className="mt-2 max-w-sm text-sm text-mute">
        Add your first position — a crypto ticker, a stock, or an NFT collection. Or paste a public
        address on Bitcoin, Ethereum, Solana or five other chains and let Hawkfolio read the balances.
      </p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
        <AddHoldingDialog />
        <Link to="/wallets">
          <Button variant="outline" leftIcon={<Wallet className="size-4" />}>
            Connect a wallet
          </Button>
        </Link>
      </div>
    </section>
  );
}

function SkeletonPanel() {
  return (
    <div className="space-y-4" aria-busy="true">
      <div className="h-44 animate-pulse rounded-xl border border-line bg-navy" />
      <div className="h-64 animate-pulse rounded-xl border border-line bg-navy" />
    </div>
  );
}
