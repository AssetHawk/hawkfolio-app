/**
 * Gains and income — what the ledger adds up to.
 *
 * `/history` says what happened, `/claims` says what arrived for free, `/basis`
 * says what is still held and what it cost. This page is the arithmetic on top:
 * the gains already realised, the gains still on paper, and the income, in the
 * three columns a tax preparer actually asks for.
 *
 * Four layout decisions, each of them a claim about honesty rather than taste.
 *
 * **Three separate headlines, never a single total.** Realised, unrealised and
 * income sit in three tiles with nothing summing them. A realised gain is settled
 * once a method is chosen; an unrealised one is a mark against today's close and
 * will differ tomorrow; income is neither, and lands on a different line of a
 * return. One combined number would invite all three to be read as the same kind
 * of fact.
 *
 * **The period picker does not touch open positions, and the page says so.**
 * "Unrealised gain in 2024" is not a quantity. The open-position section carries
 * an "as of now" marker so a user who has just selected 2023 does not read the
 * figure beside it as a year-end statement.
 *
 * **Short and long term are always shown apart.** A net −$40 can be a $5,000
 * long-term gain inside a $5,040 short-term loss, and those are taxed
 * differently everywhere. The net is the big number; the split is on the line
 * below it, not in a tooltip.
 *
 * **A position with no basis is excluded from "at a loss", loudly.** It has no
 * loss — it has an unknown. Letting it in would put the least-understood
 * positions at the top of the list a user is most likely to act on, so they are
 * held out and counted in plain sight.
 */

import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { modelenceQuery } from '@modelence/react-query';
import { CircleHelp, ShieldAlert, TrendingDown } from 'lucide-react';
import Page from '@/client/components/Page';
import { Select } from '@/client/components/ui/Select';
import { Switch } from '@/client/components/ui/Switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/client/components/ui/Tooltip';
import { deltaClass, formatAgo, formatPct, formatQuantity } from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import { cn } from '@/client/lib/utils';
import {
  BASIS_FLAG_LABELS,
  BASIS_METHODS,
  BASIS_METHOD_LABELS,
  COMPUTED_BASIS_METHODS,
  type BasisAssetGroup,
  type BasisMethod,
  type BasisMethodResult,
} from '@/shared/costBasis';
import { LEDGER_DISCLAIMER, LEDGER_DISCLAIMER_SHORT } from '@/shared/ledger';
import type {
  IncomeAsset,
  PnlPage as PnlPageData,
  PnlSummary,
  RealizedAsset,
  RealizedPeriod,
} from '@/shared/pnl';

/** See `HistoryPage` — Base UI's select treats a falsy value as unset. */
const ALL_TIME = '__all__';

export default function PnlPage() {
  const [year, setYear] = useState<number | null>(null);
  const [method, setMethod] = useState<BasisMethod>('fifo');
  const [losersOnly, setLosersOnly] = useState(false);

  const args = useMemo(() => ({ year, method, losersOnly }), [year, method, losersOnly]);

  const { data, isLoading, isFetching, error } = useQuery({
    ...modelenceQuery<PnlPageData>('portfolio.getPnl', args),
    placeholderData: (previous) => previous,
  });

  return (
    <Page seo={{ title: 'Gains and income' }}>
      <div className="flex flex-col gap-5">
        <div className="animate-rise flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-bone sm:text-[28px]">Gains and income</h1>
            <p className="mt-1 max-w-2xl text-sm text-mute">
              What your history comes to: gains already realised, gains still on paper, and reward
              income — each kept separate, because they are three different kinds of number.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Link
              to="/basis"
              className="rounded-md border border-line px-3 py-1.5 text-sm text-mute transition-colors hover:border-line-bright hover:text-bone"
            >
              Lots and basis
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
          <div className={cn('flex flex-col gap-5 transition-opacity', isFetching && 'opacity-60')}>
            <Controls
              year={year}
              onYear={setYear}
              years={data.years}
              method={method}
              onMethod={setMethod}
              methods={data.methods}
            />

            <Headline summary={data.summary} year={data.year} fmvNote={data.fmvNote} />

            <RealizedSection
              summary={data.summary}
              periods={data.realizedByPeriod}
              assets={data.realizedByAsset}
              granularity={data.granularity}
              method={data.method}
              year={data.year}
            />

            <PositionsSection
              summary={data.summary}
              positions={data.positions}
              losersOnly={losersOnly}
              onLosersOnly={setLosersOnly}
            />

            <IncomeSection summary={data.summary} assets={data.incomeByAsset} year={data.year} />
          </div>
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
      <div className="h-12 animate-pulse rounded-xl border border-line bg-navy" />
      <div className="h-36 animate-pulse rounded-xl border border-line bg-navy" />
      <div className="h-48 animate-pulse rounded-xl border border-line bg-navy" />
      <div className="h-40 animate-pulse rounded-xl border border-line bg-navy" />
    </div>
  );
}

function Hint({ children }: { children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            className="text-faint transition-colors hover:text-mute"
            aria-label="What this means"
          >
            <CircleHelp className="size-3.5" aria-hidden="true" />
          </button>
        }
      />
      <TooltipContent className="max-w-xs">{children}</TooltipContent>
    </Tooltip>
  );
}

/** Signed dollars, with the minus rendered as a proper minus sign. */
function Signed({ value, className }: { value: number | null; className?: string }) {
  const money = useMoney();
  if (value === null) return <span className={cn('num text-mute', className)}>—</span>;
  return (
    <span className={cn('num', deltaClass(value), className)}>
      {value >= 0 ? '+' : '−'}
      {money(Math.abs(value))}
    </span>
  );
}

/* ----------------------------------------------------------------- controls --- */

function Controls({
  year,
  onYear,
  years,
  method,
  onMethod,
  methods,
}: {
  year: number | null;
  onYear: (year: number | null) => void;
  years: number[];
  method: BasisMethod;
  onMethod: (method: BasisMethod) => void;
  methods: BasisMethodResult[];
}) {
  const available = new Map(methods.map((entry) => [entry.method, entry]));

  return (
    <section
      className="animate-rise flex flex-wrap items-end gap-4 rounded-xl border border-line bg-navy px-4 py-3"
      style={{ animationDelay: '20ms' }}
    >
      <div className="flex flex-col gap-1">
        <span className="text-xs text-faint">Period</span>
        <Select
          size="sm"
          className="w-36"
          value={year === null ? ALL_TIME : String(year)}
          onValueChange={(next) => onYear(next === ALL_TIME ? null : Number(next))}
          options={[
            { label: 'All time', value: ALL_TIME },
            ...years.map((entry) => ({ label: String(entry), value: String(entry) })),
          ]}
        />
      </div>

      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-1.5">
          <span className="text-xs text-faint">Cost-basis method</span>
          <Hint>
            Which lots a sale is taken from, which decides every realised figure on this page. The
            three computed methods are compared side by side on the basis page — on the same facts
            they can differ by more than the gain itself.
          </Hint>
        </div>
        <Select
          size="sm"
          className="w-40"
          value={method}
          onValueChange={(next) => onMethod(next as BasisMethod)}
          options={BASIS_METHODS.map((entry) => ({
            label: BASIS_METHOD_LABELS[entry],
            value: entry,
            // Specific ID is listed and disabled rather than hidden: a user
            // looking for it should learn it is not computed, not conclude the
            // app has never heard of it.
            disabled: !COMPUTED_BASIS_METHODS.includes(entry) || !available.get(entry)?.available,
          }))}
        />
      </div>

      <p className="ml-auto max-w-xs text-[11px] leading-relaxed text-faint">
        The period applies to realised gains and income. Open positions are always as of now.
      </p>
    </section>
  );
}

/* ----------------------------------------------------------------- headline --- */

function Headline({
  summary,
  year,
  fmvNote,
}: {
  summary: PnlSummary;
  year: number | null;
  fmvNote: string;
}) {
  const money = useMoney();
  const period = year === null ? 'all time' : String(year);

  return (
    <section
      className="animate-rise grid gap-4 rounded-xl border border-line bg-navy p-4 sm:grid-cols-3"
      style={{ animationDelay: '60ms' }}
    >
      <div>
        <div className="flex items-center gap-1.5">
          <p className="text-xs text-faint">Realised, {period}</p>
          <Hint>
            Proceeds minus basis on everything sold, swapped or otherwise disposed of in the period.
            Settled: it does not move with the market. Only disposals with a known basis behind them
            are included.
          </Hint>
        </div>
        <Signed value={summary.realizedUsd} className="mt-0.5 block text-3xl font-bold" />
        <p className="mt-0.5 text-xs text-faint">
          {summary.disposalCount.toLocaleString()}{' '}
          {summary.disposalCount === 1 ? 'closed lot' : 'closed lots'} ·{' '}
          <span className={deltaClass(summary.shortTermUsd)}>
            {money(summary.shortTermUsd)} short
          </span>{' '}
          ·{' '}
          <span className={deltaClass(summary.longTermUsd)}>
            {money(summary.longTermUsd)} long
          </span>
        </p>
      </div>

      <div>
        <div className="flex items-center gap-1.5">
          <p className="text-xs text-faint">Unrealised, now</p>
          <Hint>{fmvNote}</Hint>
        </div>
        <Signed value={summary.unrealizedUsd} className="mt-0.5 block text-3xl font-bold" />
        <p className="mt-0.5 text-xs text-faint">
          {money(summary.openValueUsd)} against {money(summary.openCostUsd)} paid · nothing
          here is sold
        </p>
      </div>

      <div>
        <div className="flex items-center gap-1.5">
          <p className="text-xs text-faint">Reward income, {period}</p>
          <Hint>
            The market value of rewards at the moment they arrived. This is income, not a gain — and
            the same value becomes the cost basis of those tokens, so selling them later is measured
            from here rather than from zero.
          </Hint>
        </div>
        <p className="num mt-0.5 text-3xl font-bold text-bone">{money(summary.incomeUsd)}</p>
        <p className="mt-0.5 text-xs text-faint">
          {summary.incomeEvents.toLocaleString()} valued{' '}
          {summary.incomeEvents === 1 ? 'receipt' : 'receipts'} ·{' '}
          <Link to="/claims" className="transition-colors hover:text-mute">
            see every claim
          </Link>
        </p>
      </div>

      {/*
        The three tiles above are deliberately not summed anywhere on this page.
        Said out loud, because a reader who wants one number will otherwise add
        them together themselves and get something that means nothing.
      */}
      <p className="text-[11px] leading-relaxed text-faint sm:col-span-3">
        These three are not added together. A realised gain is settled, an unrealised one moves with
        the market, and income is neither — they belong on different lines and are reported apart.
      </p>
    </section>
  );
}

/* ----------------------------------------------------------------- realised --- */

function RealizedSection({
  summary,
  periods,
  assets,
  granularity,
  method,
  year,
}: {
  summary: PnlSummary;
  periods: RealizedPeriod[];
  assets: RealizedAsset[];
  granularity: 'year' | 'month';
  method: BasisMethod;
  year: number | null;
}) {
  const money = useMoney();
  return (
    <section
      className="animate-rise flex flex-col gap-4 rounded-xl border border-line bg-navy p-4"
      style={{ animationDelay: '100ms' }}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-bone">
          Realised gains · {BASIS_METHOD_LABELS[method]}
        </h2>
        <p className="text-xs text-faint">
          {granularity === 'month' ? 'by month' : 'by year'} · proceeds{' '}
          {money(summary.realizedProceedsUsd)} · basis {money(summary.realizedCostUsd)}
        </p>
      </div>

      {summary.disposalCount === 0 ? (
        <p className="py-6 text-center text-sm text-mute">
          Nothing was disposed of {year === null ? 'in your history' : `in ${year}`}, so there is no
          realised gain to report.
        </p>
      ) : (
        <>
          <PeriodBars periods={periods} />
          <AssetTable assets={assets} />
        </>
      )}

      {summary.unmatchedCount > 0 && <UnmatchedNote summary={summary} year={year} />}
    </section>
  );
}

/**
 * Gains by period, above and below a zero line.
 *
 * Bars rather than a line, and a real axis at zero rather than a baseline at the
 * minimum: a loss has to hang below the line to read as a loss. Scaled by the
 * largest absolute value in either direction so a $5 gain does not look the same
 * height as a $5,000 one.
 */
function PeriodBars({ periods }: { periods: RealizedPeriod[] }) {
  const money = useMoney();
  const peak = Math.max(...periods.map((entry) => Math.abs(entry.gainUsd)), 0);
  if (peak === 0) return null;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex h-32 items-stretch gap-[3px] overflow-x-auto">
        {periods.map((entry, index) => {
          const share = Math.abs(entry.gainUsd) / peak;
          const up = entry.gainUsd >= 0;
          return (
            <Tooltip key={entry.period}>
              <TooltipTrigger
                render={
                  <div className="group flex min-w-[10px] flex-1 cursor-help flex-col">
                    {/* Top half holds gains, bottom half losses; the shared
                        border between them is the zero axis. */}
                    <div className="flex flex-1 items-end">
                      {up && entry.disposals > 0 && (
                        <div
                          className="animate-bar-grow w-full origin-bottom rounded-t-[2px] bg-gain/70 transition-colors group-hover:bg-gain"
                          style={{
                            height: `max(2px, ${share * 100}%)`,
                            animationDelay: `${Math.min(index, 24) * 18}ms`,
                          }}
                        />
                      )}
                    </div>
                    <div className="h-px w-full bg-line-bright" aria-hidden="true" />
                    <div className="flex flex-1 items-start">
                      {!up && entry.disposals > 0 && (
                        <div
                          className="animate-bar-grow w-full origin-top rounded-b-[2px] bg-loss/70 transition-colors group-hover:bg-loss"
                          style={{
                            height: `max(2px, ${share * 100}%)`,
                            animationDelay: `${Math.min(index, 24) * 18}ms`,
                          }}
                        />
                      )}
                    </div>
                  </div>
                }
              />
              <TooltipContent>
                <span className="block font-semibold">{entry.label}</span>
                {entry.disposals === 0 ? (
                  'nothing disposed of'
                ) : (
                  <>
                    {entry.gainUsd >= 0 ? '+' : '−'}
                    {money(Math.abs(entry.gainUsd))} · {entry.disposals}{' '}
                    {entry.disposals === 1 ? 'lot' : 'lots'}
                    <span className="mt-0.5 block text-faint">
                      short {money(entry.shortTermUsd)} · long {money(entry.longTermUsd)}
                    </span>
                  </>
                )}
              </TooltipContent>
            </Tooltip>
          );
        })}
      </div>
      <div className="flex justify-between text-[11px] text-faint">
        <span className="num">{periods[0]?.label}</span>
        <span className="num">{periods[periods.length - 1]?.label}</span>
      </div>
    </div>
  );
}

function AssetTable({ assets }: { assets: RealizedAsset[] }) {
  const money = useMoney();
  return (
    <div className="flex flex-col gap-1.5">
      <div className="hidden grid-cols-[1.4fr_repeat(4,minmax(0,1fr))] gap-3 px-3 text-[11px] uppercase tracking-wide text-faint sm:grid">
        <span>Token</span>
        <span className="text-right">Proceeds</span>
        <span className="text-right">Basis</span>
        <span className="text-right">Short term</span>
        <span className="text-right">Gain</span>
      </div>
      {assets.map((asset, index) => (
        <div
          key={`${asset.chain}:${asset.address}`}
          className="animate-tile-in grid grid-cols-2 gap-3 rounded-lg border border-line bg-navy-light px-3 py-2 text-sm transition-colors hover:border-line-bright sm:grid-cols-[1.4fr_repeat(4,minmax(0,1fr))]"
          style={{ animationDelay: `${Math.min(index, 20) * 20}ms` }}
        >
          <div className="min-w-0">
            <p className="truncate font-medium text-bone">{asset.symbol}</p>
            <p className="truncate text-[11px] text-faint">
              {formatQuantity(asset.quantity)} · {asset.disposals}{' '}
              {asset.disposals === 1 ? 'lot' : 'lots'}
              {asset.flags.length > 0 && (
                <>
                  {' · '}
                  <span className="text-loss">
                    {asset.flags.map((flag) => BASIS_FLAG_LABELS[flag]).join(', ').toLowerCase()}
                  </span>
                </>
              )}
            </p>
          </div>
          <span className="num self-center text-right text-bone-dim">
            {money(asset.proceedsUsd)}
          </span>
          <span className="num hidden self-center text-right text-mute sm:block">
            {money(asset.costUsd)}
          </span>
          <span className="hidden self-center text-right sm:block">
            <Signed value={asset.shortTermUsd} className="text-xs" />
          </span>
          <span className="col-span-2 self-center text-right font-semibold sm:col-span-1">
            <Signed value={asset.gainUsd} />
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * Sales with no basis behind them.
 *
 * Given its own box rather than a footnote because it is the one number on the
 * page that makes the headline incomplete rather than merely uncertain: these
 * proceeds are real and their gain is unknown, so the realised figure above
 * covers less than everything that was sold.
 */
function UnmatchedNote({ summary, year }: { summary: PnlSummary; year: number | null }) {
  const money = useMoney();
  return (
    <div className="flex items-start gap-3 rounded-lg border border-loss-deep bg-loss/5 px-3 py-2.5">
      <TrendingDown className="mt-0.5 size-4 shrink-0 text-loss" aria-hidden="true" />
      <div className="text-xs leading-relaxed text-bone-dim">
        <span className="text-loss">
          {money(summary.unmatchedProceedsUsd)} of proceeds across{' '}
          {summary.unmatchedCount.toLocaleString()}{' '}
          {summary.unmatchedCount === 1 ? 'disposal' : 'disposals'} has no cost basis behind it.
        </span>{' '}
        Those sales are excluded from the realised figure above rather than counted as pure gain —
        usually it means the tokens arrived before your first tracked transaction, or from a wallet
        you have not added.{' '}
        <Link to="/basis" className="text-gold transition-colors hover:text-gold-glow">
          See which lots are missing a basis
        </Link>
        .
        {year !== null && (
          <span className="mt-1 block text-faint">
            This count covers all time, not just {year} — the replay does not date the disposals it
            could not match.
          </span>
        )}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- positions --- */

function PositionsSection({
  summary,
  positions,
  losersOnly,
  onLosersOnly,
}: {
  summary: PnlSummary;
  positions: BasisAssetGroup[];
  losersOnly: boolean;
  onLosersOnly: (value: boolean) => void;
}) {
  return (
    <section
      className="animate-rise flex flex-col gap-4 rounded-xl border border-line bg-navy p-4"
      style={{ animationDelay: '140ms' }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-bone">Open positions · as of now</h2>
          <p className="mt-0.5 text-xs text-faint">
            {summary.positionCount.toLocaleString()} tokens ·{' '}
            <span className="text-gain">{summary.positionsAtGain} up</span> ·{' '}
            <span className="text-loss">{summary.positionsAtLoss} down</span>
            {summary.positionsUnvalued > 0 && (
              <> · {summary.positionsUnvalued} with no figure either way</>
            )}
          </p>
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-xs text-mute">
          <Switch checked={losersOnly} onCheckedChange={onLosersOnly} />
          Only positions at a loss
        </label>
      </div>

      {positions.length === 0 ? (
        <p className="py-6 text-center text-sm text-mute">
          {losersOnly
            ? 'No open position is currently worth less than it cost — at least none where both the cost and today’s price are known.'
            : 'No open positions. Sync a wallet on the history page to build them.'}
        </p>
      ) : (
        <div className="flex flex-col gap-1.5">
          <div className="hidden grid-cols-[1.4fr_repeat(4,minmax(0,1fr))] gap-3 px-3 text-[11px] uppercase tracking-wide text-faint sm:grid">
            <span>Token</span>
            <span className="text-right">Quantity</span>
            <span className="text-right">Basis</span>
            <span className="text-right">Value now</span>
            <span className="text-right">Unrealised</span>
          </div>
          {positions.map((position, index) => (
            <PositionRow
              key={`${position.chain}:${position.address}`}
              position={position}
              index={index}
            />
          ))}
        </div>
      )}

      {losersOnly && summary.positionsUnvalued > 0 && (
        <p className="text-[11px] leading-relaxed text-faint">
          {summary.positionsUnvalued}{' '}
          {summary.positionsUnvalued === 1 ? 'position is' : 'positions are'} not in this list
          because {summary.positionsUnvalued === 1 ? 'it has' : 'they have'} no basis or no current
          price. A position with an unknown cost is not at a loss — it is unknown, and showing it
          here would put the least certain figures at the top of the list.
        </p>
      )}
    </section>
  );
}

function PositionRow({ position, index }: { position: BasisAssetGroup; index: number }) {
  const money = useMoney();
  /*
   * Return is only stated where the basis is real. `costUsd` starts at zero and
   * only grows from valued lots, so an entirely unpriced position has a basis of
   * exactly 0 — dividing by it would produce Infinity and render as a spectacular
   * percentage gain on a position we know nothing about.
   */
  const returnPct =
    position.unrealizedUsd !== null && position.costUsd > 0
      ? (position.unrealizedUsd / position.costUsd) * 100
      : null;

  return (
    <div
      className="animate-tile-in grid grid-cols-2 gap-3 rounded-lg border border-line bg-navy-light px-3 py-2 text-sm transition-colors hover:border-line-bright sm:grid-cols-[1.4fr_repeat(4,minmax(0,1fr))]"
      style={{ animationDelay: `${Math.min(index, 20) * 20}ms` }}
    >
      <div className="min-w-0">
        <p className="truncate font-medium text-bone">{position.symbol}</p>
        <p className="truncate text-[11px] text-faint">
          {position.chain} · {position.lotCount} {position.lotCount === 1 ? 'lot' : 'lots'}
          {position.quantityWithoutBasis > 0 && (
            <>
              {' · '}
              <span className="text-loss">
                {formatQuantity(position.quantityWithoutBasis)} without basis
              </span>
            </>
          )}
        </p>
      </div>
      <span className="num self-center text-right text-bone-dim">
        {formatQuantity(position.quantity)}
      </span>
      <span className="num hidden self-center text-right text-mute sm:block">
        {position.costUsd > 0 ? money(position.costUsd) : '—'}
      </span>
      <span className="num hidden self-center text-right text-bone-dim sm:block">
        {money(position.currentValueUsd)}
      </span>
      <span className="col-span-2 self-center text-right font-semibold sm:col-span-1">
        <Signed value={position.unrealizedUsd} />
        {returnPct !== null && (
          <span className={cn('num ml-1.5 text-[11px] font-normal', deltaClass(returnPct))}>
            {formatPct(returnPct, { signed: true })}
          </span>
        )}
      </span>
    </div>
  );
}

/* ------------------------------------------------------------------- income --- */

function IncomeSection({
  summary,
  assets,
  year,
}: {
  summary: PnlSummary;
  assets: IncomeAsset[];
  year: number | null;
}) {
  const money = useMoney();
  return (
    <section
      className="animate-rise flex flex-col gap-4 rounded-xl border border-line bg-navy p-4"
      style={{ animationDelay: '180ms' }}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-bone">
          Reward income · {year === null ? 'all time' : year}
        </h2>
        <p className="text-xs text-faint">
          <span className="text-bone-dim">{money(summary.incomeAutomaticUsd)}</span> arrived
          automatically ·{' '}
          <span className="text-bone-dim">{money(summary.incomeManualUsd)}</span> you claimed
        </p>
      </div>

      {assets.length === 0 ? (
        <p className="py-6 text-center text-sm text-mute">
          No rewards {year === null ? 'in your history' : `in ${year}`}.
        </p>
      ) : (
        <div className="flex flex-col gap-1.5">
          {assets.map((asset, index) => (
            <div
              key={asset.symbol}
              className="animate-tile-in grid grid-cols-[1.4fr_1fr_1fr] gap-3 rounded-lg border border-line bg-navy-light px-3 py-2 text-sm"
              style={{ animationDelay: `${Math.min(index, 20) * 20}ms` }}
            >
              <div className="min-w-0">
                <p className="truncate font-medium text-bone">{asset.symbol}</p>
                <p className="truncate text-[11px] text-faint">
                  {asset.count} {asset.count === 1 ? 'receipt' : 'receipts'}
                  {asset.unvaluedAmount > 0 && (
                    <>
                      {' · '}
                      <span className="text-loss">
                        {formatQuantity(asset.unvaluedAmount)} unpriced
                      </span>
                    </>
                  )}
                </p>
              </div>
              <span className="num self-center text-right text-bone-dim">
                {formatQuantity(asset.amount)}
              </span>
              <span className="num self-center text-right font-semibold text-bone">
                {asset.priced ? money(asset.usd) : '—'}
              </span>
            </div>
          ))}
        </div>
      )}

      {summary.incomeUnvaluedEvents > 0 && (
        <p className="text-[11px] leading-relaxed text-faint">
          {summary.incomeUnvaluedEvents.toLocaleString()} reward{' '}
          {summary.incomeUnvaluedEvents === 1 ? 'event carries' : 'events carry'} no dollar figure —
          the amount never appeared on chain, the token has no price we trust, or it was a
          conversion of a reward already counted when it was granted.{' '}
          <Link to="/claims" className="text-gold transition-colors hover:text-gold-glow">
            Each one is listed and explained on the claims page
          </Link>
          .
        </p>
      )}
    </section>
  );
}
