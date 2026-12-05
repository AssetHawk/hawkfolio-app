/**
 * Claims and rewards — the income side of the ledger.
 *
 * The history page answers "what happened". This one answers the narrower and
 * far more consequential question underneath it: *what did I receive for free,
 * when, and what was it worth at that moment*. That figure is income when it
 * lands and becomes the cost basis of the tokens received, so the same number
 * is wrong twice if it is wrong once.
 *
 * The layout follows from that.
 *
 * **Coverage is stated before the total.** The four outcome counts — valued,
 * no amount, no price, conversion — are disjoint and sum to the row count, and
 * they sit next to the headline figure rather than in a footnote. A total of
 * $4,000 across 1,000 events means something quite different once you know
 * 250 of those events have no on-chain amount at all. Hiding that would make
 * the number look complete when it is not.
 *
 * **Every value says how it was priced.** Daily close, not the price at the
 * minute, and the date of the close used is shown per row. The user chose the
 * free daily-close source knowing it is approximate; the page keeps saying so
 * rather than letting the precision of a dollar figure imply otherwise.
 *
 * **Nothing unvalued is dropped.** Unpriceable tokens still show their
 * quantity, in the rows and in the asset breakdown, as `unvaluedAmount`. A
 * missing price is a gap in our data, not evidence the income did not happen.
 */

import { useCallback, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { modelenceQuery } from '@modelence/react-query';
import {
  ArrowDownLeft,
  ArrowUpRight,
  CircleHelp,
  ExternalLink,
  Info,
  Pencil,
  Repeat,
  Search,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import Page from '@/client/components/Page';
import { Button } from '@/client/components/ui/Button';
import { Input } from '@/client/components/ui/Input';
import { Label } from '@/client/components/ui/Label';
import { Select } from '@/client/components/ui/Select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/client/components/ui/Tooltip';
import { formatAgo, formatQuantity } from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import { cn } from '@/client/lib/utils';
import {
  CLAIM_GAP_LABELS,
  CLAIM_GAP_NOTES,
  CLAIM_MODE_LABELS,
  type ClaimAsset,
  type ClaimMode,
  type ClaimRow,
  type ClaimsPage as ClaimsPageData,
  type ClaimsSummary,
} from '@/shared/claims';
import {
  LEDGER_DISCLAIMER,
  LEDGER_DISCLAIMER_SHORT,
  explorerTxUrl,
  hasLedger,
} from '@/shared/ledger';
import type { WalletSummary } from '@/shared/portfolio';

const PAGE_SIZE = 50;

/** See `HistoryPage` — Base UI's select shows the placeholder for falsy values. */
const ANY = '__any__';

interface FilterState {
  year: number | null;
  mode: ClaimMode | null;
  walletId: string | null;
  search: string | null;
}

const EMPTY_FILTERS: FilterState = { year: null, mode: null, walletId: null, search: null };

export default function ClaimsPage() {
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTERS);
  const [page, setPage] = useState(0);

  const args = useMemo(
    () => ({ ...filters, limit: PAGE_SIZE, offset: page * PAGE_SIZE }),
    [filters, page]
  );

  const { data, isLoading, isFetching, error } = useQuery({
    ...modelenceQuery<ClaimsPageData>('portfolio.getClaims', args),
    placeholderData: (previous) => previous,
  });

  const { data: wallets } = useQuery(
    modelenceQuery<WalletSummary[]>('portfolio.getWallets', {})
  );

  const update = useCallback((patch: Partial<FilterState>) => {
    setFilters((current) => ({ ...current, ...patch }));
    setPage(0);
  }, []);

  const rows = data?.rows ?? [];
  const total = data?.total ?? 0;
  const pages = Math.ceil(total / PAGE_SIZE);
  const active = Object.values(filters).some((value) => value !== null);

  return (
    <Page seo={{ title: 'Claims and rewards' }}>
      <div className="flex flex-col gap-5">
        <div className="animate-rise flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-bone sm:text-[28px]">Claims and rewards</h1>
            <p className="mt-1 max-w-2xl text-sm text-mute">
              Every reward you received — delegation, staking, airdrops and distributions — with
              the amount, the date it arrived and what it was worth that day. This is the income
              side of your history, and the cost basis of everything it paid you.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Link
              to="/history"
              className="rounded-md border border-line px-3 py-1.5 text-sm text-mute transition-colors hover:border-line-bright hover:text-bone"
            >
              Edit classifications
            </Link>
            {/*
              The income total on `/pnl` is this page's rows summed. Linking out
              rather than duplicating the figure here keeps one place responsible
              for the partial-pricing verdict that decides which rows can be
              valued at all.
            */}
            <Link
              to="/pnl"
              className="rounded-md border border-line px-3 py-1.5 text-sm text-mute transition-colors hover:border-line-bright hover:text-bone"
            >
              Gains and income
            </Link>
            <Link
              to="/export"
              className="rounded-md border border-gold-deep px-3 py-1.5 text-sm text-gold transition-colors hover:bg-gold/10"
            >
              Export
            </Link>
          </div>
        </div>

        <Disclaimer />

        {data?.lastSyncedAt && (
          <p className="animate-fade-in text-xs text-faint">
            Last read from the chain {formatAgo(data.lastSyncedAt)} ·{' '}
            <Link to="/history" className="text-mute transition-colors hover:text-bone">
              sync on the history page
            </Link>
          </p>
        )}

        {error && (
          <div className="animate-fade-in rounded-lg border border-loss-deep bg-loss/10 px-4 py-3 text-sm text-loss">
            {(error as Error).message}
          </div>
        )}

        {isLoading && <Skeleton />}

        {!isLoading && data && (
          <>
            <Headline summary={data.summary} total={total} fmvNote={data.fmvNote} />

            <Filters
              filters={filters}
              onChange={update}
              years={data.years}
              wallets={wallets ?? []}
              active={active}
            />

            {data.summary.months.length > 1 && <Timeline months={data.summary.months} />}

            {rows.length > 0 && (
              <div className="grid gap-4 lg:grid-cols-2">
                <SourceBreakdown summary={data.summary} />
                <AssetBreakdown summary={data.summary} />
              </div>
            )}

            {rows.length === 0 ? (
              <EmptyState filtered={active} />
            ) : (
              <>
                <section className="flex flex-col gap-1.5">
                  <div className="flex items-baseline justify-between gap-3">
                    <h2 className="text-sm font-semibold text-bone">Every reward event</h2>
                    <p className="text-xs text-faint">{data.fmvNote}</p>
                  </div>
                  <div
                    className={cn(
                      'flex flex-col gap-1.5 transition-opacity',
                      isFetching && 'opacity-60'
                    )}
                  >
                    {rows.map((row, index) => (
                      <RewardRow key={row.id} row={row} index={index} />
                    ))}
                  </div>
                </section>

                <Pagination
                  page={page}
                  pages={pages}
                  total={total}
                  shown={rows.length}
                  onPage={setPage}
                />
              </>
            )}
          </>
        )}

        <p className="pb-2 text-center text-xs text-faint">{LEDGER_DISCLAIMER_SHORT}</p>
      </div>
    </Page>
  );
}

function Disclaimer() {
  return (
    <div
      className="animate-fade-in flex items-start gap-3 rounded-lg border border-line-bright bg-navy-light px-4 py-3"
      role="note"
    >
      <ShieldAlert className="mt-0.5 size-4 shrink-0 text-mute" aria-hidden="true" />
      <p className="text-xs leading-relaxed text-bone-dim">{LEDGER_DISCLAIMER}</p>
    </div>
  );
}

function Skeleton() {
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-3">
        {Array.from({ length: 3 }).map((_, index) => (
          <div
            key={index}
            className="h-24 animate-pulse rounded-xl border border-line bg-navy"
            style={{ animationDelay: `${index * 60}ms` }}
          />
        ))}
      </div>
      {Array.from({ length: 5 }).map((_, index) => (
        <div key={index} className="h-14 animate-pulse rounded-lg border border-line bg-navy" />
      ))}
    </div>
  );
}

/**
 * The total, the manual/automatic split, and how much of the data stands
 * behind it.
 *
 * Coverage shares the band with the figure on purpose. The user asked for the
 * automatic/manual separation as a first-class distinction because
 * auto-distributed rewards are the ones people forget they ever received; the
 * coverage strip is here for the opposite reason — so the headline is never
 * read as a complete accounting when a quarter of the events could not be
 * valued.
 */
function Headline({
  summary,
  total,
  fmvNote,
}: {
  summary: ClaimsSummary;
  total: number;
  fmvNote: string;
}) {
  const money = useMoney();
  const manualShare =
    summary.totalUsd > 0 ? (summary.manualUsd / summary.totalUsd) * 100 : 0;

  return (
    <section
      className="animate-rise flex flex-col gap-4 rounded-xl border border-line bg-navy p-4"
      style={{ animationDelay: '40ms' }}
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <div className="flex items-center gap-1.5">
            <p className="text-xs text-faint">Value when received</p>
            <Tooltip>
              <TooltipTrigger
                render={<CircleHelp className="size-3 text-faint" aria-hidden="true" />}
              />
              <TooltipContent>{fmvNote}</TooltipContent>
            </Tooltip>
          </div>
          <p className="num mt-0.5 text-3xl font-bold text-bone">
            {money(summary.totalUsd)}
          </p>
          <p className="mt-0.5 text-xs text-faint">
            across {summary.valuedCount.toLocaleString()} valued of {total.toLocaleString()} events
          </p>
        </div>

        <ModeTile
          icon={<Pencil className="size-3.5" aria-hidden="true" />}
          label={CLAIM_MODE_LABELS.manual}
          usd={summary.manualUsd}
          count={summary.manualCount}
          note="You sent a transaction to collect these."
        />
        <ModeTile
          icon={<Sparkles className="size-3.5" aria-hidden="true" />}
          label={CLAIM_MODE_LABELS.automatic}
          usd={summary.automaticUsd}
          count={summary.automaticCount}
          note="Delivered to your wallet without you doing anything — the easiest to miss."
        />
      </div>

      {/* The split as one bar. Gold is reserved for interactive, so both
          halves are neutral and told apart by fill weight. */}
      {summary.totalUsd > 0 && (
        <div className="flex h-1.5 overflow-hidden rounded-pill bg-navy-lift">
          <div
            className="animate-bar-grow origin-left bg-bone-dim"
            style={{ width: `${manualShare}%` }}
            aria-hidden="true"
          />
          <div className="flex-1 bg-line-bright" aria-hidden="true" />
        </div>
      )}

      <Coverage summary={summary} total={total} />
    </section>
  );
}

function ModeTile({
  icon,
  label,
  usd,
  count,
  note,
}: {
  icon: React.ReactNode;
  label: string;
  usd: number;
  count: number;
  note: string;
}) {
  const money = useMoney();
  return (
    <div>
      <div className="flex items-center gap-1.5 text-xs text-faint">
        {icon}
        <span>{label}</span>
      </div>
      <p className="num mt-0.5 text-xl font-semibold text-bone-dim">{money(usd)}</p>
      <p className="mt-0.5 text-xs text-faint">
        {count.toLocaleString()} {count === 1 ? 'event' : 'events'} · {note}
      </p>
    </div>
  );
}

/**
 * Where every event ended up. The four counts are disjoint by construction on
 * the server, so this strip is a complete accounting of the row set — which is
 * the only way "we could not value 375 of these" reads as candour rather than
 * as a bug.
 */
function Coverage({ summary, total }: { summary: ClaimsSummary; total: number }) {
  const items = [
    {
      label: 'valued',
      count: summary.valuedCount,
      note: 'Amount and price both known. These make up the total above.',
      tone: 'text-gain',
    },
    {
      label: 'no amount on chain',
      count: summary.missingAmount,
      note: CLAIM_GAP_NOTES.no_amount,
      tone: 'text-mute',
    },
    {
      label: 'no price',
      count: summary.missingPrice,
      note: CLAIM_GAP_NOTES.no_price,
      tone: 'text-mute',
    },
    {
      label: 'conversions',
      count: summary.conversions,
      note: 'A reward token exchanged for another in one call. Already counted as income when it was first granted, so it is excluded here to avoid double-counting.',
      tone: 'text-mute',
    },
  ].filter((item) => item.count > 0);

  if (total === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-line pt-3">
      {items.map((item) => (
        <Tooltip key={item.label}>
          <TooltipTrigger
            render={
              <span className="flex cursor-help items-baseline gap-1.5 text-xs">
                <span className={cn('num font-semibold', item.tone)}>
                  {item.count.toLocaleString()}
                </span>
                <span className="text-faint underline decoration-dotted underline-offset-2">
                  {item.label}
                </span>
              </span>
            }
          />
          <TooltipContent className="max-w-xs">{item.note}</TooltipContent>
        </Tooltip>
      ))}
    </div>
  );
}

function Filters({
  filters,
  onChange,
  years,
  wallets,
  active,
}: {
  filters: FilterState;
  onChange: (patch: Partial<FilterState>) => void;
  years: number[];
  wallets: WalletSummary[];
  active: boolean;
}) {
  const [searchDraft, setSearchDraft] = useState(filters.search ?? '');

  const ingestable = wallets.filter((wallet) => hasLedger(wallet.chain));

  const submitSearch = (event: React.FormEvent) => {
    event.preventDefault();
    onChange({ search: searchDraft.trim() || null });
  };

  return (
    <section
      className="animate-rise flex flex-col gap-3 rounded-xl border border-line bg-navy p-3.5"
      style={{ animationDelay: '80ms' }}
    >
      {/* Years as chips rather than a select: a tax year is the single most
          common thing to filter by here, and one click beats two. */}
      {years.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <YearChip
            label="All time"
            active={filters.year === null}
            onClick={() => onChange({ year: null })}
          />
          {years.map((year) => (
            <YearChip
              key={year}
              label={String(year)}
              active={filters.year === year}
              onClick={() => onChange({ year })}
            />
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <form onSubmit={submitSearch} className="flex min-w-[220px] flex-1 flex-col gap-1.5">
          <Label htmlFor="claims-search" className="text-xs text-faint">
            Search
          </Label>
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-faint"
              aria-hidden="true"
            />
            <Input
              id="claims-search"
              value={searchDraft}
              onChange={(event) => setSearchDraft(event.target.value)}
              onBlur={submitSearch}
              placeholder="Reward type, token or tx hash"
              className="pl-8"
            />
          </div>
        </form>

        <div className="flex flex-col gap-1.5">
          <Label className="text-xs text-faint">How it arrived</Label>
          <Select
            options={[
              { value: ANY, label: 'All rewards' },
              { value: 'manual', label: CLAIM_MODE_LABELS.manual },
              { value: 'automatic', label: CLAIM_MODE_LABELS.automatic },
            ]}
            value={filters.mode ?? ANY}
            onValueChange={(value) =>
              onChange({ mode: value === ANY ? null : (value as ClaimMode) })
            }
            className="min-w-[170px]"
          />
        </div>

        {ingestable.length > 1 && (
          <div className="flex flex-col gap-1.5">
            <Label className="text-xs text-faint">Wallet</Label>
            <Select
              options={[
                { value: ANY, label: 'All wallets' },
                ...ingestable.map((wallet) => ({ value: wallet.id, label: wallet.label })),
              ]}
              value={filters.walletId ?? ANY}
              onValueChange={(value) => onChange({ walletId: value === ANY ? null : value })}
              className="min-w-[160px]"
            />
          </div>
        )}

        {active && (
          <Button
            variant="ghost"
            onClick={() => {
              setSearchDraft('');
              onChange(EMPTY_FILTERS);
            }}
          >
            <X className="size-4" aria-hidden="true" />
            Clear
          </Button>
        )}
      </div>
    </section>
  );
}

function YearChip({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'num cursor-pointer rounded-pill border px-3 py-1 text-xs transition-colors',
        active
          ? 'border-gold bg-gold/10 text-gold'
          : 'border-line text-mute hover:border-line-bright hover:text-bone'
      )}
    >
      {label}
    </button>
  );
}

/**
 * Income by month.
 *
 * Bars rather than a line: rewards are discrete receipts, and a line between
 * two months implies a rate of accrual that the underlying events do not have.
 */
function Timeline({ months }: { months: { month: string; usd: number; count: number }[] }) {
  const money = useMoney();
  const peak = Math.max(...months.map((month) => month.usd), 0);

  return (
    <section
      className="animate-rise flex flex-col gap-3 rounded-xl border border-line bg-navy p-4"
      style={{ animationDelay: '120ms' }}
    >
      <h2 className="text-sm font-semibold text-bone">Received by month</h2>
      <div className="flex h-28 items-end gap-[3px] overflow-x-auto pb-1">
        {months.map((month, index) => (
          <Tooltip key={month.month}>
            <TooltipTrigger
              render={
                <div className="group flex h-full min-w-[6px] flex-1 cursor-help items-end">
                  <div
                    className="animate-bar-grow w-full origin-bottom rounded-t-[2px] bg-line-bright transition-colors group-hover:bg-bone-dim"
                    style={{
                      // A floor of 2px so a month with a tiny but real amount
                      // is still visibly distinct from one with nothing.
                      height:
                        peak > 0 && month.usd > 0
                          ? `max(2px, ${(month.usd / peak) * 100}%)`
                          : '1px',
                      animationDelay: `${Math.min(index, 40) * 12}ms`,
                    }}
                  />
                </div>
              }
            />
            <TooltipContent>
              {month.month} · {money(month.usd)} · {month.count}{' '}
              {month.count === 1 ? 'event' : 'events'}
            </TooltipContent>
          </Tooltip>
        ))}
      </div>
      <div className="flex justify-between text-[11px] text-faint">
        <span className="num">{months[0]?.month}</span>
        <span className="num">{months[months.length - 1]?.month}</span>
      </div>
    </section>
  );
}

function SourceBreakdown({ summary }: { summary: ClaimsSummary }) {
  const money = useMoney();
  const peak = Math.max(...summary.bySource.map((source) => source.usd), 0);

  return (
    <section
      className="animate-rise flex flex-col gap-2.5 rounded-xl border border-line bg-navy p-4"
      style={{ animationDelay: '160ms' }}
    >
      <h2 className="text-sm font-semibold text-bone">By reward type</h2>
      {summary.bySource.length === 0 && (
        <p className="text-xs text-faint">Nothing to group yet.</p>
      )}
      {summary.bySource.slice(0, 10).map((source) => (
        <div key={source.source} className="flex flex-col gap-1">
          <div className="flex items-baseline justify-between gap-3 text-xs">
            <span className="truncate text-bone-dim">
              {source.source}
              {source.mode === 'automatic' && (
                <span className="ml-1.5 text-[10px] text-faint">auto</span>
              )}
            </span>
            <span className="num shrink-0 text-bone-dim">
              {money(source.usd)}
              <span className="ml-1.5 text-faint">{source.count}</span>
            </span>
          </div>
          <div className="h-1 overflow-hidden rounded-pill bg-navy-lift">
            <div
              className="animate-bar-grow h-full origin-left rounded-pill bg-line-bright"
              style={{ width: peak > 0 ? `${(source.usd / peak) * 100}%` : '0%' }}
            />
          </div>
        </div>
      ))}
    </section>
  );
}

/**
 * By token.
 *
 * `unvaluedAmount` is shown beside the dollars rather than folded into them.
 * Without it a line reads `10,000 rFLR · $0`, which looks like the token is
 * worthless instead of unpriced — a materially different claim.
 */
function AssetBreakdown({ summary }: { summary: ClaimsSummary }) {
  const money = useMoney();
  return (
    <section
      className="animate-rise flex flex-col gap-2 rounded-xl border border-line bg-navy p-4"
      style={{ animationDelay: '200ms' }}
    >
      <h2 className="text-sm font-semibold text-bone">By token received</h2>
      {summary.byAsset.length === 0 && (
        <p className="text-xs text-faint">No tokens moved in these events.</p>
      )}
      {summary.byAsset.slice(0, 10).map((asset) => (
        <div
          key={asset.symbol}
          className="flex items-baseline justify-between gap-3 border-b border-line/60 pb-1.5 text-xs last:border-0"
        >
          <div className="min-w-0">
            <span className="text-bone-dim">{asset.symbol}</span>
            <span className="num ml-2 text-faint">{formatQuantity(asset.amount)}</span>
          </div>
          <div className="shrink-0 text-right">
            {asset.priced ? (
              <span className="num text-bone-dim">{money(asset.usd)}</span>
            ) : (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span className="cursor-help text-faint underline decoration-dotted underline-offset-2">
                      no price
                    </span>
                  }
                />
                <TooltipContent className="max-w-xs">{CLAIM_GAP_NOTES.no_price}</TooltipContent>
              </Tooltip>
            )}
            {asset.priced && asset.unvaluedAmount > 0 && (
              <span className="num block text-[10px] text-faint">
                {formatQuantity(asset.unvaluedAmount)} unvalued
              </span>
            )}
          </div>
        </div>
      ))}
    </section>
  );
}

/**
 * One reward event.
 *
 * A flat row, not an expander: unlike the history page, nothing here is
 * editable — corrections happen on `/history`, which owns the classification.
 * Everything that matters for a basis record is on the line itself, including
 * the close date used, so a whole year can be read without a single click.
 */
function RewardRow({ row, index }: { row: ClaimRow; index: number }) {
  const explorer = explorerTxUrl(row.chain, row.txHash);
  const date = new Date(row.timestamp);

  return (
    <div
      className="animate-tile-in flex items-center gap-3 rounded-lg border border-line bg-navy px-3.5 py-2.5 transition-colors hover:border-line-bright"
      style={{ animationDelay: `${Math.min(index, 12) * 25}ms` }}
    >
      <div className="flex w-[92px] shrink-0 flex-col">
        <span className="num text-xs text-bone-dim">{date.toISOString().slice(0, 10)}</span>
        <span className="num text-[11px] text-faint">{date.toISOString().slice(11, 16)}</span>
      </div>

      <ModeChip mode={row.mode} />

      <div className="min-w-0 flex-1">
        <p className="truncate text-sm text-bone">{row.source ?? row.label}</p>
        <p className="truncate text-[11px] text-faint">
          {row.walletLabel}
          {row.source && row.label !== row.source ? ` · ${row.label}` : ''}
          {row.edited ? ' · you edited this' : ''}
        </p>
      </div>

      <div className="hidden shrink-0 flex-col items-end gap-0.5 sm:flex">
        {row.received.map((asset, i) => (
          <AmountLine key={`in-${i}`} asset={asset} direction="in" />
        ))}
        {row.given.map((asset, i) => (
          <AmountLine key={`out-${i}`} asset={asset} direction="out" />
        ))}
        {row.received.length === 0 && (
          <span className="text-[11px] text-faint">no visible amount</span>
        )}
      </div>

      <div className="w-[110px] shrink-0 text-right">
        <ValueCell row={row} />
      </div>

      {explorer && (
        <a
          href={explorer}
          target="_blank"
          rel="noreferrer noopener"
          className="shrink-0 text-faint transition-colors hover:text-gold"
          aria-label="View transaction on the explorer"
        >
          <ExternalLink className="size-3.5" aria-hidden="true" />
        </a>
      )}
    </div>
  );
}

function ModeChip({ mode }: { mode: ClaimMode }) {
  const automatic = mode === 'automatic';
  const Icon = automatic ? Sparkles : Pencil;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className={cn(
              'flex w-[118px] shrink-0 items-center gap-1.5 rounded-pill border px-2 py-0.5 text-[11px]',
              automatic
                ? 'border-dashed border-line-bright text-mute'
                : 'border-line-bright text-bone-dim'
            )}
          >
            <Icon className="size-3 shrink-0" aria-hidden="true" />
            <span className="truncate">{CLAIM_MODE_LABELS[mode]}</span>
          </span>
        }
      />
      <TooltipContent className="max-w-xs">
        {automatic
          ? 'Distributed to your wallet by the protocol. You never sent a transaction, so this is the kind of income most often missed when reconciling by hand.'
          : 'You sent a transaction to collect this reward.'}
      </TooltipContent>
    </Tooltip>
  );
}

function AmountLine({ asset, direction }: { asset: ClaimAsset; direction: 'in' | 'out' }) {
  const inbound = direction === 'in';
  const Icon = inbound ? ArrowDownLeft : ArrowUpRight;
  const label = asset.symbol ?? `${asset.address.slice(0, 6)}…${asset.address.slice(-4)}`;

  return (
    <span className="flex items-center gap-1 whitespace-nowrap text-xs">
      <Icon className={cn('size-3', inbound ? 'text-gain' : 'text-mute')} aria-hidden="true" />
      <span className={cn('num', inbound ? 'text-gain' : 'text-bone-dim')}>
        {formatQuantity(asset.amount)}
      </span>
      <span className={cn('text-[11px]', asset.symbol ? 'text-mute' : 'text-faint')}>{label}</span>
    </span>
  );
}

/**
 * The dollars, or the reason there are none.
 *
 * Four outcomes, and each says something different. A conversion is not a gap
 * in our data — it is a deliberate exclusion, so it gets its own icon and
 * explanation rather than being lumped in with the rows we simply could not
 * price.
 */
function ValueCell({ row }: { row: ClaimRow }) {
  const money = useMoney();
  if (row.isConversion) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <span className="flex cursor-help items-center justify-end gap-1 text-[11px] text-faint">
              <Repeat className="size-3" aria-hidden="true" />
              converted
            </span>
          }
        />
        <TooltipContent className="max-w-xs">
          One reward token exchanged for another in a single call. It was already income when it
          was first granted, so counting it again here would double it. Excluded from the total.
        </TooltipContent>
      </Tooltip>
    );
  }

  if (row.fmvUsd === null) {
    const gap = row.gap;
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <span className="flex cursor-help items-center justify-end gap-1 text-[11px] text-faint underline decoration-dotted underline-offset-2">
              <Info className="size-3" aria-hidden="true" />
              {gap ? CLAIM_GAP_LABELS[gap].toLowerCase() : 'no value'}
            </span>
          }
        />
        <TooltipContent className="max-w-xs">
          {gap ? CLAIM_GAP_NOTES[gap] : 'No value could be established for this event.'}
        </TooltipContent>
      </Tooltip>
    );
  }

  const priced = row.received.find((asset) => asset.priceUsd !== null);

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="num cursor-help text-sm text-bone">{money(row.fmvUsd)}</span>
        }
      />
      <TooltipContent className="max-w-xs">
        {row.received
          .map(
            (asset) =>
              `${formatQuantity(asset.amount)} ${asset.symbol ?? 'token'} × ${
                asset.priceUsd === null ? '—' : `$${asset.priceUsd.toPrecision(6)}`
              }`
          )
          .join(' + ')}
        {priced?.priceDate ? ` · daily close for ${priced.priceDate}` : ''}
      </TooltipContent>
    </Tooltip>
  );
}

function Pagination({
  page,
  pages,
  total,
  shown,
  onPage,
}: {
  page: number;
  pages: number;
  total: number;
  shown: number;
  onPage: (page: number) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
      <p className="text-xs text-faint">
        Showing {page * PAGE_SIZE + 1}–{page * PAGE_SIZE + shown} of {total.toLocaleString()}
      </p>
      {pages > 1 && (
        <div className="flex items-center gap-2">
          <Button variant="outline" disabled={page === 0} onClick={() => onPage(page - 1)}>
            Previous
          </Button>
          <span className="num text-xs text-faint">
            {page + 1} / {pages}
          </span>
          <Button variant="outline" disabled={page + 1 >= pages} onClick={() => onPage(page + 1)}>
            Next
          </Button>
        </div>
      )}
    </div>
  );
}

function EmptyState({ filtered }: { filtered: boolean }) {
  return (
    <div className="animate-fade-in rounded-xl border border-dashed border-line bg-navy/60 px-5 py-10 text-center">
      <p className="text-sm text-mute">
        {filtered ? 'No rewards match these filters.' : 'No rewards found yet.'}
      </p>
      {!filtered && (
        <p className="mx-auto mt-1.5 max-w-md text-xs text-faint">
          Add an Ethereum, Flare or XRP Ledger address on the wallets page and run a sync from the history page. Claims,
          delegation rewards and airdrops are picked out automatically.
        </p>
      )}
    </div>
  );
}
