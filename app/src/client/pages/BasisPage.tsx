/**
 * Cost basis and lots — what you paid, and what it is worth now.
 *
 * `/history` says what happened and `/claims` says what came in for free. This
 * page is the consequence of both: every acquisition still open, with the date
 * it was acquired, how long it has been held, what it cost, and the gain that
 * has not been realised yet.
 *
 * Three things drive the layout.
 *
 * **The method is a choice, not a setting.** FIFO, LIFO and HIFO are all
 * computed on every request and shown side by side, because the difference
 * between them here is the difference between a loss and a gain — on a
 * typical account, a loss under FIFO and a gain under LIFO on identical facts. Picking
 * one silently would hide that. Specific ID is listed and marked unavailable
 * rather than quietly approximated by one of the others.
 *
 * **The holes come before the totals.** Lots with no basis, lots with no price
 * today, and rows the engine ignored all sit next to the headline. A basis of
 * $9,000 means something else once you know 50 lots have no cost behind them.
 *
 * **Assumptions are visible and fixable.** Every flag is counted, explained in
 * full, and links back to the page where the underlying row can be corrected.
 * The user asked to be able to review and edit classifications; the least this
 * page can do is say which of its numbers rest on a guess.
 */

import { useCallback, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { modelenceQuery } from '@modelence/react-query';
import {
  CircleHelp,
  ExternalLink,
  Layers,
  Search,
  ShieldAlert,
  TriangleAlert,
  X,
} from 'lucide-react';
import Page from '@/client/components/Page';
import { Button } from '@/client/components/ui/Button';
import { Input } from '@/client/components/ui/Input';
import { Label } from '@/client/components/ui/Label';
import { Select } from '@/client/components/ui/Select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/client/components/ui/Tooltip';
import { deltaClass, formatAgo, formatQuantity } from '@/client/lib/format';
import { useMoney, type MoneyFormatter } from '@/client/lib/currency';
import { cn } from '@/client/lib/utils';
import {
  BASIS_FLAG_LABELS,
  BASIS_FLAG_NOTES,
  BASIS_METHODS,
  BASIS_METHOD_LABELS,
  BASIS_METHOD_NOTES,
  COMPUTED_BASIS_METHODS,
  type BasisAssetGroup,
  type BasisFlag,
  type BasisLot,
  type BasisMethod,
  type BasisMethodResult,
  type BasisPage as BasisPageData,
  type BasisSummary,
} from '@/shared/costBasis';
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
  walletId: string | null;
  symbol: string | null;
  search: string | null;
  term: 'long' | 'short' | null;
}

const EMPTY_FILTERS: FilterState = { walletId: null, symbol: null, search: null, term: null };

export default function BasisPage() {
  const [method, setMethod] = useState<BasisMethod>('fifo');
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTERS);
  const [page, setPage] = useState(0);

  const args = useMemo(
    () => ({ ...filters, method, limit: PAGE_SIZE, offset: page * PAGE_SIZE }),
    [filters, method, page]
  );

  const { data, isLoading, isFetching, error } = useQuery({
    ...modelenceQuery<BasisPageData>('portfolio.getCostBasis', args),
    placeholderData: (previous) => previous,
  });

  const { data: wallets } = useQuery(
    modelenceQuery<WalletSummary[]>('portfolio.getWallets', {})
  );

  const update = useCallback((patch: Partial<FilterState>) => {
    setFilters((current) => ({ ...current, ...patch }));
    setPage(0);
  }, []);

  const lots = data?.lots ?? [];
  const total = data?.total ?? 0;
  const pages = Math.ceil(total / PAGE_SIZE);
  const active = Object.values(filters).some((value) => value !== null);

  return (
    <Page seo={{ title: 'Cost basis and lots' }}>
      <div className="flex flex-col gap-5">
        <div className="animate-rise flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-bone sm:text-[28px]">Cost basis and lots</h1>
            <p className="mt-1 max-w-2xl text-sm text-mute">
              Every open acquisition, built by replaying your whole history: when it arrived, what
              it cost, how long you have held it, and the gain that is still on paper. Three
              accounting methods, side by side, on the same facts.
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
              Gains and income are one step downstream of this page: they are
              these same lots after a disposal has closed them. Entering from
              here means the reader has already seen which accounting method
              produced the numbers they are about to read.
            */}
            <Link
              to="/pnl"
              className="rounded-md border border-line px-3 py-1.5 text-sm text-mute transition-colors hover:border-line-bright hover:text-bone"
            >
              Gains and income
            </Link>
            {/*
              The export lives off this page rather than the top nav, and this is
              its most likely entry point: the lots and the method chosen here are
              what the disposal and gain files are built from.
            */}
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
            <Headline summary={data.summary} fmvNote={data.fmvNote} />

            <MethodPicker
              method={method}
              onMethod={(next) => {
                setMethod(next);
                setPage(0);
              }}
              methods={data.summary.methods}
            />

            {data.groups.length > 0 && <AssetRollup groups={data.groups} />}

            {data.summary.flags.length > 0 && <FlagStrip summary={data.summary} />}

            <Filters
              filters={filters}
              onChange={update}
              symbols={data.symbols}
              wallets={wallets ?? []}
              active={active}
            />

            {lots.length === 0 ? (
              <EmptyState filtered={active} />
            ) : (
              <>
                <section className="flex flex-col gap-1.5">
                  <div className="flex items-baseline justify-between gap-3">
                    <h2 className="text-sm font-semibold text-bone">
                      Open lots · {BASIS_METHOD_LABELS[data.method]}
                    </h2>
                    <p className="text-xs text-faint">{data.fmvNote}</p>
                  </div>
                  <LotHeader />
                  <div
                    className={cn(
                      'flex flex-col gap-1.5 transition-opacity',
                      isFetching && 'opacity-60'
                    )}
                  >
                    {lots.map((lot, index) => (
                      <LotRow key={lot.id} lot={lot} index={index} />
                    ))}
                  </div>
                </section>

                <Pagination
                  page={page}
                  pages={pages}
                  total={total}
                  shown={lots.length}
                  onPage={setPage}
                />
              </>
            )}

            <PoolingNote summary={data.summary} />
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
      <div className="h-32 animate-pulse rounded-xl border border-line bg-navy" />
      <div className="h-24 animate-pulse rounded-xl border border-line bg-navy" />
      {Array.from({ length: 6 }).map((_, index) => (
        <div key={index} className="h-12 animate-pulse rounded-lg border border-line bg-navy" />
      ))}
    </div>
  );
}

/**
 * Basis, value, unrealised — and immediately underneath, how much of the
 * position stands behind those three numbers.
 *
 * The coverage strip is not a footnote for the same reason it is not one on
 * `/claims`: a total that quietly excludes 48 lots reads as complete unless it
 * says otherwise on the same line.
 */
function Headline({ summary, fmvNote }: { summary: BasisSummary; fmvNote: string }) {
  const money = useMoney();
  return (
    <section
      className="animate-rise flex flex-col gap-4 rounded-xl border border-line bg-navy p-4"
      style={{ animationDelay: '40ms' }}
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <div className="flex items-center gap-1.5">
            <p className="text-xs text-faint">Cost basis, open lots</p>
            <Hint>{fmvNote}</Hint>
          </div>
          <p className="num mt-0.5 text-3xl font-bold text-bone">
            {money(summary.totalCostUsd)}
          </p>
          <p className="mt-0.5 text-xs text-faint">
            {summary.lotCount.toLocaleString()} {summary.lotCount === 1 ? 'lot' : 'lots'} across{' '}
            {summary.assetCount} {summary.assetCount === 1 ? 'token' : 'tokens'}
          </p>
        </div>

        <div>
          <div className="flex items-center gap-1.5">
            <p className="text-xs text-faint">Value now</p>
            <Hint>
              Priced from the same daily-close series as the basis, so the difference between the
              two is not partly an artefact of mixing two price sources.
            </Hint>
          </div>
          <p className="num mt-0.5 text-3xl font-bold text-bone-dim">
            {money(summary.totalValueUsd)}
          </p>
          <p className="mt-0.5 text-xs text-faint">most recent daily close</p>
        </div>

        <div>
          <div className="flex items-center gap-1.5">
            <p className="text-xs text-faint">Unrealised, on paper</p>
            <Hint>
              Value now minus basis, for the lots where both are known. Nothing here has been
              sold, so none of it is realised.
            </Hint>
          </div>
          <p className={cn('num mt-0.5 text-3xl font-bold', deltaClass(summary.unrealizedUsd))}>
            {summary.unrealizedUsd >= 0 ? '+' : '−'}
            {money(Math.abs(summary.unrealizedUsd))}
          </p>
          <p className="mt-0.5 text-xs text-faint">not a realised gain or loss</p>
        </div>
      </div>

      <Coverage summary={summary} />
    </section>
  );
}

function Coverage({ summary }: { summary: BasisSummary }) {
  const items = [
    {
      label: 'lots with no basis',
      count: summary.lotsWithoutBasis,
      note: 'These arrived from outside anything we track and the token has no price we trust, so there is nothing to put in the cost column. A zero would overstate every future gain by the whole purchase price, so it is left blank instead.',
      tone: summary.lotsWithoutBasis > 0 ? 'text-loss' : 'text-mute',
    },
    {
      label: 'lots we cannot value today',
      count: summary.lotsWithoutPrice,
      note: 'The token has no price feed we trust, so its quantity is tracked but it contributes nothing to the value or the unrealised figure.',
      tone: 'text-mute',
    },
    {
      label: 'ledger rows read',
      count: summary.eventsRead,
      note: 'Every transaction replayed to build these lots, oldest first. Rows you marked as internal transfers between your own wallets are excluded before the replay starts.',
      tone: 'text-mute',
    },
    {
      label: 'rows not a basis event',
      count: summary.eventsIgnored,
      note: 'Approvals, delegations, contract calls and unclassified rows moved no tracked asset, or moved it without changing who owns it. They are skipped rather than counted as acquisitions or sales.',
      tone: 'text-mute',
    },
  ].filter((item) => item.count > 0);

  if (items.length === 0) return null;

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

/**
 * The three methods, on the same facts, with the switch and the comparison in
 * one place.
 *
 * Presenting them as a table rather than a dropdown with a single result is the
 * whole point: the spread between them is the most decision-relevant number on
 * the page, and it disappears the moment only one row is visible.
 */
function MethodPicker({
  method,
  onMethod,
  methods,
}: {
  method: BasisMethod;
  onMethod: (method: BasisMethod) => void;
  methods: BasisMethodResult[];
}) {
  const money = useMoney();
  const byMethod = new Map(methods.map((entry) => [entry.method, entry]));

  return (
    <section
      className="animate-rise flex flex-col gap-3 rounded-xl border border-line bg-navy p-4"
      style={{ animationDelay: '80ms' }}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-bone">Accounting method</h2>
        <p className="text-xs text-faint">
          Same transactions, different order of sale. Realised figures cover disposals already in
          your history.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {BASIS_METHODS.map((candidate) => {
          const available = COMPUTED_BASIS_METHODS.includes(candidate);
          return (
            <Tooltip key={candidate}>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    disabled={!available}
                    onClick={() => available && onMethod(candidate)}
                    aria-pressed={method === candidate}
                    className={cn(
                      'rounded-pill border px-3 py-1 text-xs transition-colors',
                      !available && 'cursor-not-allowed border-dashed border-line text-faint',
                      available && method === candidate
                        ? 'cursor-pointer border-gold bg-gold/10 text-gold'
                        : available &&
                            'cursor-pointer border-line text-mute hover:border-line-bright hover:text-bone'
                    )}
                  >
                    {BASIS_METHOD_LABELS[candidate]}
                    {!available && <span className="ml-1.5 text-[10px]">unavailable</span>}
                  </button>
                }
              />
              <TooltipContent className="max-w-xs">
                {BASIS_METHOD_NOTES[candidate]}
              </TooltipContent>
            </Tooltip>
          );
        })}
      </div>

      <div className="-mx-1 overflow-x-auto">
        <table className="w-full min-w-[620px] border-collapse text-xs">
          <thead>
            <tr className="text-left text-faint">
              <th className="px-1 pb-1.5 font-normal">Method</th>
              <th className="px-1 pb-1.5 text-right font-normal">Realised</th>
              <th className="px-1 pb-1.5 text-right font-normal">Proceeds</th>
              <th className="px-1 pb-1.5 text-right font-normal">Basis used</th>
              <th className="px-1 pb-1.5 text-right font-normal">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span className="cursor-help underline decoration-dotted underline-offset-2">
                        Short term
                      </span>
                    }
                  />
                  <TooltipContent className="max-w-xs">
                    Gain or loss on lots held a year or less at the time of sale.
                  </TooltipContent>
                </Tooltip>
              </th>
              <th className="px-1 pb-1.5 text-right font-normal">Long term</th>
              <th className="px-1 pb-1.5 text-right font-normal">
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span className="cursor-help underline decoration-dotted underline-offset-2">
                        Unmatched
                      </span>
                    }
                  />
                  <TooltipContent className="max-w-xs">
                    Proceeds from sales whose lots had no cost behind them, so no gain could be
                    computed. Shown apart from the realised figure rather than folded in — a gain
                    that silently covers only part of what you sold is worse than no gain at all.
                  </TooltipContent>
                </Tooltip>
              </th>
            </tr>
          </thead>
          <tbody>
            {BASIS_METHODS.map((candidate) => {
              const entry = byMethod.get(candidate);
              const selected = candidate === method;
              if (!entry?.available) {
                return (
                  <tr key={candidate} className="border-t border-line/60 text-faint">
                    <td className="px-1 py-2">{BASIS_METHOD_LABELS[candidate]}</td>
                    <td className="px-1 py-2 text-right" colSpan={6}>
                      Not computed — {BASIS_METHOD_NOTES[candidate].split(': ')[1] ?? 'unavailable'}
                    </td>
                  </tr>
                );
              }
              return (
                <tr
                  key={candidate}
                  className={cn(
                    'border-t border-line/60 transition-colors',
                    selected ? 'bg-navy-light' : 'hover:bg-navy-light/50'
                  )}
                >
                  <td className="px-1 py-2">
                    <span className={selected ? 'text-gold' : 'text-bone-dim'}>
                      {BASIS_METHOD_LABELS[candidate]}
                    </span>
                    <span className="num ml-2 text-[10px] text-faint">
                      {entry.disposalCount.toLocaleString()} sales
                    </span>
                  </td>
                  <td
                    className={cn(
                      'num px-1 py-2 text-right font-semibold',
                      deltaClass(entry.realizedUsd)
                    )}
                  >
                    {signed(money, entry.realizedUsd)}
                  </td>
                  <td className="num px-1 py-2 text-right text-bone-dim">
                    {money(entry.proceedsUsd)}
                  </td>
                  <td className="num px-1 py-2 text-right text-bone-dim">
                    {money(entry.costUsd)}
                  </td>
                  <td className={cn('num px-1 py-2 text-right', deltaClass(entry.shortTermUsd))}>
                    {signed(money, entry.shortTermUsd)}
                  </td>
                  <td className={cn('num px-1 py-2 text-right', deltaClass(entry.longTermUsd))}>
                    {signed(money, entry.longTermUsd)}
                  </td>
                  <td className="num px-1 py-2 text-right text-faint">
                    {money(entry.unmatchedProceedsUsd)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <p className="border-t border-line pt-2.5 text-[11px] leading-relaxed text-faint">
        The method is chosen here per view rather than saved as a preference, so a figure is never
        read under one method having last selected another. Whichever you use for filing, use it
        consistently — switching between years is generally not permitted.
      </p>
    </section>
  );
}

/**
 * Signed money, with an explicit sign so a gain is never mistaken for a total.
 *
 * Takes the formatter rather than calling `useMoney` itself: this is a plain
 * helper called from inside JSX, not a component, and a hook here would be a
 * rules-of-hooks violation that no type checker would catch.
 */
function signed(money: MoneyFormatter, value: number | null) {
  if (value === null) return '—';
  return `${value >= 0 ? '+' : '−'}${money(Math.abs(value))}`;
}

/**
 * The position, one line per token.
 *
 * `quantityWithoutBasis` is shown beside the cost rather than hidden, and the
 * unrealised column goes blank entirely when any part of the holding has no
 * basis — a partial gain figure on a full quantity is the most misleading number
 * this page could print.
 */
function AssetRollup({ groups }: { groups: BasisAssetGroup[] }) {
  const money = useMoney();
  return (
    <section
      className="animate-rise flex flex-col gap-2.5 rounded-xl border border-line bg-navy p-4"
      style={{ animationDelay: '120ms' }}
    >
      <h2 className="text-sm font-semibold text-bone">By token held</h2>
      <div className="-mx-1 overflow-x-auto">
        <table className="w-full min-w-[620px] border-collapse text-xs">
          <thead>
            <tr className="text-left text-faint">
              <th className="px-1 pb-1.5 font-normal">Token</th>
              <th className="px-1 pb-1.5 text-right font-normal">Quantity</th>
              <th className="px-1 pb-1.5 text-right font-normal">Basis</th>
              <th className="px-1 pb-1.5 text-right font-normal">Value now</th>
              <th className="px-1 pb-1.5 text-right font-normal">Unrealised</th>
              <th className="px-1 pb-1.5 text-right font-normal">Long term</th>
              <th className="px-1 pb-1.5 text-right font-normal">Lots</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((group) => {
              const longShare =
                group.quantity > 0 ? (group.longTermQuantity / group.quantity) * 100 : 0;
              return (
                <tr
                  key={`${group.symbol}-${group.address}`}
                  className="border-t border-line/60 transition-colors hover:bg-navy-light/50"
                >
                  <td className="px-1 py-2">
                    <span className="text-bone-dim">{group.symbol}</span>
                    <span className="num ml-2 text-[10px] text-faint">
                      since {group.firstAcquiredAt.slice(0, 10)}
                    </span>
                  </td>
                  <td className="num px-1 py-2 text-right text-bone-dim">
                    {formatQuantity(group.quantity)}
                  </td>
                  <td className="num px-1 py-2 text-right text-bone-dim">
                    {money(group.costUsd)}
                    {group.quantityWithoutBasis > 1e-9 && (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <span className="ml-1 cursor-help text-[10px] text-loss">
                              +{formatQuantity(group.quantityWithoutBasis)} unbased
                            </span>
                          }
                        />
                        <TooltipContent className="max-w-xs">
                          {formatQuantity(group.quantityWithoutBasis)} {group.symbol} has no cost
                          behind it, so the basis above covers only the rest of the position.
                        </TooltipContent>
                      </Tooltip>
                    )}
                  </td>
                  <td className="num px-1 py-2 text-right text-bone-dim">
                    {group.currentValueUsd === null ? (
                      <span className="text-faint">no price</span>
                    ) : (
                      money(group.currentValueUsd)
                    )}
                  </td>
                  <td
                    className={cn('num px-1 py-2 text-right', deltaClass(group.unrealizedUsd))}
                  >
                    {group.unrealizedUsd === null ? (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <span className="cursor-help text-faint underline decoration-dotted underline-offset-2">
                              incomplete
                            </span>
                          }
                        />
                        <TooltipContent className="max-w-xs">
                          Part of this holding has no basis or no current price, so any gain figure
                          would apply a partial cost to the full quantity. Left blank on purpose.
                        </TooltipContent>
                      </Tooltip>
                    ) : (
                      signed(money, group.unrealizedUsd)
                    )}
                  </td>
                  <td className="px-1 py-2 text-right">
                    <span className="num text-faint">{longShare.toFixed(0)}%</span>
                  </td>
                  <td className="num px-1 py-2 text-right text-faint">{group.lotCount}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/**
 * Every assumption, counted.
 *
 * The user asked to be able to review and edit the cost-basis assumptions, and
 * this is the entry point: each flag says how many lots depend on it, what it
 * means in full, and where the underlying row can be corrected.
 */
function FlagStrip({ summary }: { summary: BasisSummary }) {
  const fixable: BasisFlag[] = ['assumed_disposal', 'basis_estimated', 'basis_unknown'];

  return (
    <section
      className="animate-rise flex flex-col gap-2.5 rounded-xl border border-line bg-navy p-4"
      style={{ animationDelay: '160ms' }}
    >
      <div className="flex items-center gap-2">
        <TriangleAlert className="size-4 shrink-0 text-mute" aria-hidden="true" />
        <h2 className="text-sm font-semibold text-bone">What needs your judgement</h2>
      </div>
      <div className="flex flex-col gap-2">
        {summary.flags.map((entry) => (
          <div
            key={entry.flag}
            className="flex flex-col gap-0.5 border-b border-line/60 pb-2 last:border-0 last:pb-0"
          >
            <div className="flex items-baseline gap-2">
              <span className="num text-xs font-semibold text-bone-dim">
                {entry.count.toLocaleString()}
              </span>
              <span className="text-xs text-bone-dim">
                {entry.count === 1 ? 'lot' : 'lots'} · {BASIS_FLAG_LABELS[entry.flag]}
              </span>
            </div>
            <p className="max-w-3xl text-[11px] leading-relaxed text-faint">
              {BASIS_FLAG_NOTES[entry.flag]}
              {fixable.includes(entry.flag) && (
                <>
                  {' '}
                  <Link to="/history" className="text-mute transition-colors hover:text-bone">
                    Review these rows on the history page
                  </Link>
                  .
                </>
              )}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}

function Filters({
  filters,
  onChange,
  symbols,
  wallets,
  active,
}: {
  filters: FilterState;
  onChange: (patch: Partial<FilterState>) => void;
  symbols: string[];
  wallets: WalletSummary[];
  active: boolean;
}) {
  const [searchDraft, setSearchDraft] = useState(filters.search ?? '');
  /*
   * Wallets whose chain has an ingester — i.e. the ones that can contribute a
   * lot. Asked as its own question rather than inferred from having an explorer
   * link, which is what previously hid every XRP wallet from this filter.
   */
  const ingestable = wallets.filter((wallet) => hasLedger(wallet.chain));

  const submitSearch = (event: React.FormEvent) => {
    event.preventDefault();
    onChange({ search: searchDraft.trim() || null });
  };

  return (
    <section
      className="animate-rise flex flex-wrap items-end gap-3 rounded-xl border border-line bg-navy p-3.5"
      style={{ animationDelay: '200ms' }}
    >
      <form onSubmit={submitSearch} className="flex min-w-[200px] flex-1 flex-col gap-1.5">
        <Label htmlFor="basis-search" className="text-xs text-faint">
          Search
        </Label>
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-faint"
            aria-hidden="true"
          />
          <Input
            id="basis-search"
            value={searchDraft}
            onChange={(event) => setSearchDraft(event.target.value)}
            onBlur={submitSearch}
            placeholder="Token, wallet or how it was acquired"
            className="pl-8"
          />
        </div>
      </form>

      {symbols.length > 1 && (
        <div className="flex flex-col gap-1.5">
          <Label className="text-xs text-faint">Token</Label>
          <Select
            options={[
              { value: ANY, label: 'All tokens' },
              ...symbols.map((symbol) => ({ value: symbol, label: symbol })),
            ]}
            value={filters.symbol ?? ANY}
            onValueChange={(value) => onChange({ symbol: value === ANY ? null : value })}
            className="min-w-[140px]"
          />
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <Label className="text-xs text-faint">Holding period</Label>
        <Select
          options={[
            { value: ANY, label: 'Any length' },
            { value: 'long', label: 'Over a year' },
            { value: 'short', label: 'A year or less' },
          ]}
          value={filters.term ?? ANY}
          onValueChange={(value) =>
            onChange({ term: value === ANY ? null : (value as 'long' | 'short') })
          }
          className="min-w-[150px]"
        />
      </div>

      {ingestable.length > 1 && (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-1.5">
            <Label className="text-xs text-faint">Acquired in</Label>
            <Hint>
              Lots are pooled per token across all your wallets, so this filters by where a lot was
              acquired — not by where the tokens sit now.
            </Hint>
          </div>
          <Select
            options={[
              { value: ANY, label: 'Any wallet' },
              ...ingestable.map((wallet) => ({ value: wallet.id, label: wallet.label })),
            ]}
            value={filters.walletId ?? ANY}
            onValueChange={(value) => onChange({ walletId: value === ANY ? null : value })}
            className="min-w-[150px]"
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
    </section>
  );
}

function LotHeader() {
  return (
    <div className="hidden items-center gap-3 px-3.5 text-[11px] text-faint lg:flex">
      <span className="w-[84px] shrink-0">Acquired</span>
      <span className="w-[64px] shrink-0 text-right">Held</span>
      <span className="min-w-0 flex-1">Token · how it arrived</span>
      <span className="w-[110px] shrink-0 text-right">Quantity</span>
      <span className="w-[96px] shrink-0 text-right">Basis</span>
      <span className="w-[96px] shrink-0 text-right">Value now</span>
      <span className="w-[104px] shrink-0 text-right">Unrealised</span>
      <span className="w-[14px] shrink-0" />
    </div>
  );
}

/**
 * One lot.
 *
 * Nothing here is editable, by design: a lot is derived, and the thing to
 * correct is the ledger row that produced it. The tx link and the origin label
 * are both here so the trail back is one click.
 */
function LotRow({ lot, index }: { lot: BasisLot; index: number }) {
  const money = useMoney();
  const explorer = explorerTxUrl(lot.chain, lot.txHash);
  const partial = lot.quantity < lot.originalQuantity - 1e-9;

  return (
    <div
      className="animate-tile-in flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-line bg-navy px-3.5 py-2.5 transition-colors hover:border-line-bright lg:flex-nowrap"
      style={{ animationDelay: `${Math.min(index, 12) * 25}ms` }}
    >
      <div className="w-[84px] shrink-0">
        <span className="num text-xs text-bone-dim">{lot.acquiredAt.slice(0, 10)}</span>
      </div>

      <div className="w-[64px] shrink-0 text-right">
        <Tooltip>
          <TooltipTrigger
            render={
              <span
                className={cn(
                  'num cursor-help text-[11px]',
                  lot.longTerm ? 'text-gain' : 'text-faint'
                )}
              >
                {lot.holdingDays.toLocaleString()}d
              </span>
            }
          />
          <TooltipContent className="max-w-xs">
            {lot.longTerm
              ? 'Held over a year. In the US this is normally the long-term threshold.'
              : 'Held a year or less, so normally short-term treatment.'}
            {lot.carriedFrom
              ? ` The clock runs from the original acquisition as ${lot.carriedFrom}, not from the conversion.`
              : ''}
          </TooltipContent>
        </Tooltip>
      </div>

      <div className="min-w-0 flex-1">
        <p className="truncate text-sm text-bone">
          {lot.symbol}
          {lot.carriedFrom && (
            <span className="ml-1.5 text-[11px] text-faint">from {lot.carriedFrom}</span>
          )}
        </p>
        <p className="truncate text-[11px] text-faint">
          {lot.originLabel}
          {' · '}
          {lot.walletLabel}
          {partial && ` · ${formatQuantity(lot.originalQuantity)} originally`}
        </p>
      </div>

      <div className="w-[110px] shrink-0 text-right">
        <span className="num text-xs text-bone-dim">{formatQuantity(lot.quantity)}</span>
        {partial && (
          <Tooltip>
            <TooltipTrigger
              render={
                <span className="num block cursor-help text-[10px] text-faint">part sold</span>
              }
            />
            <TooltipContent className="max-w-xs">
              {formatQuantity(lot.originalQuantity)} arrived; the rest has already been disposed of
              under this method.
            </TooltipContent>
          </Tooltip>
        )}
      </div>

      <div className="w-[96px] shrink-0 text-right">
        {lot.costUsd === null ? (
          <FlagCell flags={lot.flags} fallback="no basis" />
        ) : (
          <Tooltip>
            <TooltipTrigger
              render={<span className="num cursor-help text-xs text-bone">{money(lot.costUsd)}</span>}
            />
            <TooltipContent className="max-w-xs">
              {formatQuantity(lot.quantity)} × ${(lot.costPerUnit ?? 0).toPrecision(6)}
              {lot.priceDate ? ` · daily close for ${lot.priceDate}` : ''}
            </TooltipContent>
          </Tooltip>
        )}
      </div>

      <div className="w-[96px] shrink-0 text-right">
        {lot.currentValueUsd === null ? (
          <span className="text-[11px] text-faint">no price</span>
        ) : (
          <span className="num text-xs text-bone-dim">{money(lot.currentValueUsd)}</span>
        )}
      </div>

      <div className="w-[104px] shrink-0 text-right">
        {lot.unrealizedUsd === null ? (
          <FlagCell flags={lot.flags} fallback="—" />
        ) : (
          <span className={cn('num text-xs', deltaClass(lot.unrealizedUsd))}>
            {signed(money, lot.unrealizedUsd)}
          </span>
        )}
      </div>

      {explorer ? (
        <a
          href={explorer}
          target="_blank"
          rel="noreferrer noopener"
          className="shrink-0 text-faint transition-colors hover:text-gold"
          aria-label="View the acquiring transaction on the explorer"
        >
          <ExternalLink className="size-3.5" aria-hidden="true" />
        </a>
      ) : (
        <span className="w-[14px] shrink-0" />
      )}
    </div>
  );
}

/** Why a cell has no number, said in the cell rather than in a legend. */
function FlagCell({ flags, fallback }: { flags: BasisFlag[]; fallback: string }) {
  const primary = flags.find(
    (flag) => flag === 'basis_unknown' || flag === 'basis_unpriced' || flag === 'basis_estimated'
  );

  if (!primary) return <span className="text-[11px] text-faint">{fallback}</span>;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="cursor-help text-[11px] text-faint underline decoration-dotted underline-offset-2">
            {BASIS_FLAG_LABELS[primary].toLowerCase()}
          </span>
        }
      />
      <TooltipContent className="max-w-xs">{BASIS_FLAG_NOTES[primary]}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The one structural assumption a reader would otherwise have to infer: lots
 * belong to the taxpayer, not to a wallet.
 */
function PoolingNote({ summary }: { summary: BasisSummary }) {
  return (
    <section className="animate-fade-in flex items-start gap-3 rounded-lg border border-line bg-navy/60 px-4 py-3">
      <Layers className="mt-0.5 size-4 shrink-0 text-faint" aria-hidden="true" />
      <p className="max-w-3xl text-[11px] leading-relaxed text-faint">
        Lots are pooled per token across every wallet you have added, because moving your own
        tokens between your own addresses is not a sale — the wallet column records where a lot was
        acquired, not where it sits today. Rows marked as internal transfers are removed before the
        replay, so mark them on the{' '}
        <Link to="/history" className="text-mute transition-colors hover:text-bone">
          history page
        </Link>{' '}
        and the phantom gains disappear. Wraps, stakes and unwraps carry the original basis and the
        original acquisition date across, so the holding-period clock is never reset by a change of
        container. Pool deposits and withdrawals are treated the same way and flagged as contested,
        because whether they are disposals is genuinely unsettled. {summary.eventsRead.toLocaleString()}{' '}
        rows were replayed to produce this.
      </p>
    </section>
  );
}

function Hint({ children }: { children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<CircleHelp className="size-3 text-faint" aria-hidden="true" />} />
      <TooltipContent className="max-w-xs">{children}</TooltipContent>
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
        Showing {page * PAGE_SIZE + 1}–{page * PAGE_SIZE + shown} of {total.toLocaleString()} open
        lots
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
        {filtered ? 'No open lots match these filters.' : 'No open lots yet.'}
      </p>
      {!filtered && (
        <p className="mx-auto mt-1.5 max-w-md text-xs text-faint">
          Add an Ethereum, Flare or XRP Ledger address on the wallets page and run a sync from the history
          page. Lots are built by replaying every transaction, so they appear as soon as there is
          history to read.
        </p>
      )}
    </div>
  );
}
