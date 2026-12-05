/**
 * Position history — where your money went, and whether it came back.
 *
 * The other ledger pages are lists of moments. This one is the only place that
 * treats a position as a *thing with a life*: opened on a date, added to, partly
 * withdrawn, finally closed. A pool you exited eighteen months ago has no row
 * anywhere else in the app, and it is exactly the row a tax reader needs.
 *
 * Three decisions shape the layout, and each is a refusal:
 *
 * **Quantity leads, dollars follow.** Many of an account's position events
 * cannot be valued at all — an LP token has no price feed, and a two-token
 * deposit where one side is unpriced is unvaluable by rule 1. A page built around
 * a dollar column would be mostly blank and would read as broken. So the primary
 * content of every row is the token amounts and the dates, and money is a
 * secondary column that is often, legitimately, absent.
 *
 * **The status pill is the loudest thing on the row**, because "am I still in
 * this?" is the question people actually arrive with, and because `unknown` is a
 * real answer here rather than a failure — seven positions are in that state and
 * flattening them into "open" would invent holdings.
 *
 * **A net result appears on three rows out of forty-six, and nowhere else.**
 * Withdrawn minus contributed is only a result once a position is finished and
 * every event in it was priced. Everywhere else the two figures are shown side by
 * side and deliberately not subtracted, so the reader can see there is a term
 * missing rather than be handed a number that hides it.
 */

import { useCallback, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { modelenceQuery } from '@modelence/react-query';
import {
  ArrowDownLeft,
  ArrowUpRight,
  ChevronRight,
  CircleHelp,
  ExternalLink,
  Layers,
  ShieldAlert,
  X,
} from 'lucide-react';
import { EmptyState } from '@/client/components/EmptyState';
import Page from '@/client/components/Page';
import { Button } from '@/client/components/ui/Button';
import { Label } from '@/client/components/ui/Label';
import { Select } from '@/client/components/ui/Select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/client/components/ui/Tooltip';
import { formatAgo, formatQuantity } from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import { cn } from '@/client/lib/utils';
import {
  LEDGER_DISCLAIMER,
  LEDGER_DISCLAIMER_SHORT,
  ledgerChainMeta,
} from '@/shared/ledger';
import {
  POSITION_CATEGORIES,
  POSITION_CATEGORY_LABELS,
  POSITION_CATEGORY_NOTES,
  POSITION_STATUSES,
  POSITION_STATUS_LABELS,
  type Position,
  type PositionCategory,
  type PositionEvent,
  type PositionStatus,
  type PositionsPage as PositionsPageData,
  type PositionsSummary,
} from '@/shared/positions';

/** See `HistoryPage` — Base UI's select reads a falsy value as "nothing chosen". */
const ANY = '__any__';

function chainLabel(chain: string): string {
  return ledgerChainMeta(chain)?.label ?? chain;
}

/**
 * Status colour. Gold is reserved for interactive elements, so status is carried
 * by weight and by the neutral/gain/loss palette instead of a fourth accent.
 */
const STATUS_STYLE: Record<PositionStatus, string> = {
  open: 'border-gain/40 bg-gain/10 text-gain',
  partial: 'border-line-bright bg-navy-lift text-bone',
  closed: 'border-line bg-navy-light text-mute',
  unknown: 'border-line-bright bg-navy-light text-bone-dim',
};

const STATUS_NOTE: Record<PositionStatus, string> = {
  open: 'Nothing has been withdrawn from this yet.',
  partial: 'Some of it has been withdrawn and some is still in.',
  closed: 'Everything that identifies this position has come back out.',
  unknown:
    'We cannot say. Either the venue issues a receipt this app cannot read, or the deposit that opened it is not in your history — only the withdrawal is.',
};

/*
 * A type alias rather than an interface, deliberately: these fields are passed
 * straight to the query as its arguments, and only an alias picks up TypeScript's
 * implicit index signature. An interface here fails to satisfy the call's `Args`.
 */
type FilterState = {
  status: PositionStatus | null;
  category: PositionCategory | null;
  chain: string | null;
};

const EMPTY_FILTERS: FilterState = { status: null, category: null, chain: null };

export default function PositionsPage() {
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTERS);
  const [expanded, setExpanded] = useState<string | null>(null);

  const { data, isLoading, isFetching, error } = useQuery({
    ...modelenceQuery<PositionsPageData>('portfolio.getPositions', filters),
    placeholderData: (previous) => previous,
  });

  const update = useCallback((patch: Partial<FilterState>) => {
    setFilters((current) => ({ ...current, ...patch }));
  }, []);

  const active = Object.values(filters).some((value) => value !== null);
  const positions = data?.positions ?? [];

  return (
    <Page seo={{ title: 'Position history' }}>
      <div className="flex flex-col gap-5">
        <div className="animate-rise flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-bone sm:text-[28px]">Position history</h1>
            <p className="mt-1 max-w-2xl text-sm text-mute">
              Every pool, farm, loan and FAsset mint you have entered — the ones you are still in
              and the ones you left. Each carries its own entry and exit events, so a pool you
              exited two years ago still has a record here.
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
              Positions are grouped events; lots are the tax consequence of the
              same events. Linking rather than restating means the basis rules
              have exactly one home.
            */}
            <Link
              to="/basis"
              className="rounded-md border border-line px-3 py-1.5 text-sm text-mute transition-colors hover:border-line-bright hover:text-bone"
            >
              Cost basis
            </Link>
            <Link
              to="/export"
              className="rounded-md border border-gold-deep px-3 py-1.5 text-sm text-gold transition-colors hover:bg-gold/10"
            >
              Export
            </Link>
          </div>
        </div>

        <div
          className="animate-fade-in flex items-start gap-3 rounded-lg border border-line-bright bg-navy-light px-4 py-3"
          role="note"
        >
          <ShieldAlert className="mt-0.5 size-4 shrink-0 text-mute" aria-hidden="true" />
          <p className="text-xs leading-relaxed text-bone-dim">{LEDGER_DISCLAIMER}</p>
        </div>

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

            <Filters
              filters={filters}
              onChange={update}
              chains={data.chains}
              categories={data.categories}
              active={active}
              onReset={() => setFilters(EMPTY_FILTERS)}
            />

            {positions.length === 0 ? (
              <PositionsEmpty filtered={active} />
            ) : (
              <section className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between gap-3">
                  <h2 className="text-sm font-semibold text-bone">
                    {positions.length} {positions.length === 1 ? 'position' : 'positions'}
                  </h2>
                  {/* Not the FMV note again — that is on the headline. Order is
                      the thing a reader needs to know before scanning a list. */}
                  <p className="text-xs text-faint">
                    Still-live first, then most recent activity
                  </p>
                </div>
                <div
                  className={cn(
                    'flex flex-col gap-1.5 transition-opacity',
                    isFetching && 'opacity-60'
                  )}
                >
                  {positions.map((position, index) => (
                    <PositionCard
                      key={position.id}
                      position={position}
                      index={index}
                      open={expanded === position.id}
                      onToggle={() =>
                        setExpanded((current) => (current === position.id ? null : position.id))
                      }
                    />
                  ))}
                </div>
              </section>
            )}

            <Caveats caveats={data.caveats} />
          </>
        )}

        <p className="pb-2 text-center text-xs text-faint">{LEDGER_DISCLAIMER_SHORT}</p>
      </div>
    </Page>
  );
}

/* ---------------------------------------------------------------- headline */

/**
 * The four status counts, then the two cash-flow figures.
 *
 * Contributed and withdrawn sit side by side and are never subtracted, because
 * the difference between them is not a result while anything is still open. The
 * one figure that *is* a result — the closed net — is separated out and states
 * how many positions it covers and how many it had to leave out.
 */
function Headline({ summary, fmvNote }: { summary: PositionsSummary; fmvNote: string }) {
  const money = useMoney();
  return (
    <section className="animate-tile-in flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {POSITION_STATUSES.map((status) => (
          <div
            key={status}
            className={cn('rounded-lg border px-3 py-2.5', STATUS_STYLE[status])}
          >
            <p className="num text-xl font-bold tabular-nums">{summary[status]}</p>
            <p className="mt-0.5 flex items-center gap-1 text-xs opacity-90">
              {POSITION_STATUS_LABELS[status]}
              <Hint text={STATUS_NOTE[status]} />
            </p>
          </div>
        ))}
      </div>

      <div className="grid gap-2 sm:grid-cols-3">
        <div className="rounded-lg border border-line bg-navy-light px-4 py-3">
          <p className="text-xs text-mute">Value put in</p>
          <p className="num mt-1 text-2xl font-bold text-bone">
            {money(summary.contributedUsd)}
          </p>
          <p className="mt-1 text-xs leading-relaxed text-faint">
            Across every event we could price, open and closed alike.
          </p>
        </div>
        <div className="rounded-lg border border-line bg-navy-light px-4 py-3">
          <p className="text-xs text-mute">Value taken out</p>
          <p className="num mt-1 text-2xl font-bold text-bone">
            {money(summary.withdrawnUsd)}
          </p>
          <p className="mt-1 text-xs leading-relaxed text-faint">
            Not subtracted from the figure beside it — anything still open is missing from both.
          </p>
        </div>
        <div className="rounded-lg border border-line bg-navy-light px-4 py-3">
          <p className="flex items-center gap-1 text-xs text-mute">
            Result on closed positions
            <Hint
              text="Withdrawn minus contributed, over the closed positions where every single event could be valued. A closed position with one unpriced event is left out entirely rather than counted short."
            />
          </p>
          <p
            className={cn(
              'num mt-1 text-2xl font-bold',
              summary.closedValuedCount === 0
                ? 'text-mute'
                : summary.closedNetUsd > 0
                  ? 'text-gain'
                  : summary.closedNetUsd < 0
                    ? 'text-loss'
                    : 'text-bone'
            )}
          >
            {summary.closedValuedCount === 0 ? '—' : money(summary.closedNetUsd)}
          </p>
          <p className="mt-1 text-xs leading-relaxed text-faint">
            {summary.closedValuedCount} of {summary.closedValuedCount + summary.closedUnvaluedCount}{' '}
            closed positions. {summary.closedUnvaluedCount} could not be valued end to end.
          </p>
        </div>
      </div>

      <p className="text-xs leading-relaxed text-faint">
        {summary.eventCount} events, {summary.unpricedEvents} of which have no dollar figure. Fees
        across all of them total {formatQuantity(summary.feeTotal)} in each chain's own token.{' '}
        {fmvNote}
      </p>
    </section>
  );
}

function Hint({ text }: { text: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            className="text-faint transition-colors hover:text-bone"
            aria-label="What this means"
          >
            <CircleHelp className="size-3" aria-hidden="true" />
          </button>
        }
      />
      <TooltipContent className="max-w-xs text-xs leading-relaxed">{text}</TooltipContent>
    </Tooltip>
  );
}

/* ----------------------------------------------------------------- filters */

function Filters({
  filters,
  onChange,
  chains,
  categories,
  active,
  onReset,
}: {
  filters: FilterState;
  onChange: (patch: Partial<FilterState>) => void;
  chains: string[];
  categories: PositionCategory[];
  active: boolean;
  onReset: () => void;
}) {
  return (
    <section className="animate-fade-in flex flex-wrap items-end gap-3 rounded-lg border border-line bg-navy-light px-4 py-3">
      <div className="flex flex-col gap-1">
        <Label className="text-xs text-mute">Status</Label>
        <Select
          value={filters.status ?? ANY}
          onValueChange={(value) =>
            onChange({ status: value === ANY ? null : (value as PositionStatus) })
          }
          size="sm"
          className="w-44"
          options={[
            { label: 'Any status', value: ANY },
            ...POSITION_STATUSES.map((status) => ({
              label: POSITION_STATUS_LABELS[status],
              value: status,
            })),
          ]}
        />
      </div>

      <div className="flex flex-col gap-1">
        <Label className="text-xs text-mute">Kind</Label>
        <Select
          value={filters.category ?? ANY}
          onValueChange={(value) =>
            onChange({ category: value === ANY ? null : (value as PositionCategory) })
          }
          size="sm"
          className="w-48"
          options={[
            { label: 'Any kind', value: ANY },
            ...POSITION_CATEGORIES.filter((category) => categories.includes(category)).map(
              (category) => ({ label: POSITION_CATEGORY_LABELS[category], value: category })
            ),
          ]}
        />
      </div>

      <div className="flex flex-col gap-1">
        <Label className="text-xs text-mute">Chain</Label>
        <Select
          value={filters.chain ?? ANY}
          onValueChange={(value) => onChange({ chain: value === ANY ? null : value })}
          size="sm"
          className="w-40"
          options={[
            { label: 'Any chain', value: ANY },
            ...chains.map((chain) => ({ label: chainLabel(chain), value: chain })),
          ]}
        />
      </div>

      {active && (
        <Button variant="ghost" size="sm" onClick={onReset} className="mb-0.5">
          <X className="mr-1 size-3.5" aria-hidden="true" />
          Clear
        </Button>
      )}
    </section>
  );
}

/* ---------------------------------------------------------------- the rows */

function PositionCard({
  position,
  index,
  open,
  onToggle,
}: {
  position: Position;
  index: number;
  open: boolean;
  onToggle: () => void;
}) {
  const money = useMoney();
  const category = POSITION_CATEGORY_LABELS[position.category];

  return (
    <article
      className="animate-fade-in overflow-hidden rounded-lg border border-line bg-navy-light transition-colors hover:border-line-bright"
      style={{ animationDelay: `${Math.min(index, 12) * 22}ms` }}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-start gap-3 px-4 py-3 text-left"
      >
        <ChevronRight
          className={cn(
            'mt-1 size-4 shrink-0 text-faint transition-transform',
            open && 'rotate-90'
          )}
          aria-hidden="true"
        />

        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={cn(
                'rounded-pill border px-2 py-0.5 text-[11px] font-semibold',
                STATUS_STYLE[position.status]
              )}
            >
              {POSITION_STATUS_LABELS[position.status]}
            </span>
            <h3 className="truncate text-sm font-semibold text-bone">{position.title}</h3>
            {/*
              The size asset is what tells four separate FXRP farms apart —
              MXRPY, earnXRP, stXRP, and one unnamed receipt all show a title of
              "FXRP". Without this the rows are indistinguishable.
            */}
            {position.sizeSymbol && position.sizeSymbol !== position.title && (
              <span className="truncate text-xs text-faint">via {position.sizeSymbol}</span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-mute">
            <Tooltip>
              <TooltipTrigger
                render={<span className="cursor-help border-b border-dotted border-line-bright">{category}</span>}
              />
              <TooltipContent className="max-w-xs text-xs leading-relaxed">
                {POSITION_CATEGORY_NOTES[position.category]}
              </TooltipContent>
            </Tooltip>
            <span className="text-faint">·</span>
            <span>{chainLabel(position.chain)}</span>
            <span className="text-faint">·</span>
            <span className="truncate">{position.venue}</span>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-faint">
            <span>
              Opened {new Date(position.openedAt).toLocaleDateString()}
              {position.closedAt
                ? ` · closed ${new Date(position.closedAt).toLocaleDateString()} · held ${position.heldDays} days`
                : ` · ${position.heldDays} days ago`}
            </span>
            <span>
              {position.entryCount} in, {position.exitCount} out
            </span>
            {position.sizeRemaining !== null && position.sizeRemaining > 0 && (
              <span>
                {formatQuantity(position.sizeRemaining)} {position.sizeSymbol ?? ''} still committed
              </span>
            )}
            {position.openingMissing && (
              <span className="text-bone-dim">no deposit on file, only a withdrawal</span>
            )}
            {!position.sizeConfident && position.status !== 'unknown' && (
              <span className="flex items-center gap-1 text-bone-dim">
                size asset inferred
                <Hint text="Two tokens both fitted the pattern of the asset that measures this position, and there is no exit yet to break the tie. The status is a best reading, not a certainty." />
              </span>
            )}
          </div>
        </div>

        <div className="shrink-0 text-right">
          <div className="flex items-baseline justify-end gap-3">
            <div>
              <p className="text-[10px] uppercase tracking-wide text-faint">In</p>
              <p className="num text-sm text-bone-dim">
                {position.contributedUsd > 0 ? money(position.contributedUsd) : '—'}
              </p>
            </div>
            <div>
              <p className="text-[10px] uppercase tracking-wide text-faint">Out</p>
              <p className="num text-sm text-bone-dim">
                {position.withdrawnUsd > 0 ? money(position.withdrawnUsd) : '—'}
              </p>
            </div>
          </div>
          {position.netUsd !== null ? (
            <p
              className={cn(
                'num mt-1 text-sm font-semibold',
                position.netUsd > 0 ? 'text-gain' : position.netUsd < 0 ? 'text-loss' : 'text-mute'
              )}
            >
              {position.netUsd > 0 ? '+' : ''}
              {money(position.netUsd)}
            </p>
          ) : (
            <p className="mt-1 flex items-center justify-end gap-1 text-xs text-faint">
              no result yet
              <Hint
                text={
                  position.status === 'closed'
                    ? `This position is closed, but ${position.unpricedEvents} of its events could not be priced, so the difference would be missing a term.`
                    : 'A result exists only once a position is finished. Until then, what is still in it is not counted anywhere.'
                }
              />
            </p>
          )}
        </div>
      </button>

      {open && <EventLog position={position} />}
    </article>
  );
}

/* ------------------------------------------------------------- event log */

function EventLog({ position }: { position: Position }) {
  // The base URL, not a finished link: each event in the log has its own hash.
  const explorer = ledgerChainMeta(position.chain)?.explorerTx;

  /* Oldest first: this is a life story, and it reads forwards. */
  const events = useMemo(
    () => [...position.events].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)),
    [position.events]
  );

  return (
    <div className="animate-slide-down border-t border-line bg-navy-deep/40 px-4 py-3">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="text-xs font-semibold text-bone">
          {events.length} {events.length === 1 ? 'event' : 'events'}
        </h4>
        {position.sizeOpened !== null && position.sizeSymbol && (
          <p className="text-xs text-faint">
            Largest this position ever was: {formatQuantity(position.sizeOpened)}{' '}
            {position.sizeSymbol}
            {position.shape === 'receipt'
              ? ' held as a receipt'
              : position.shape === 'committed'
                ? ' handed to the venue'
                : ''}
          </p>
        )}
      </div>

      <ol className="flex flex-col gap-1">
        {events.map((event) => (
          <EventRow key={event.id} event={event} explorer={explorer} chain={position.chain} />
        ))}
      </ol>
    </div>
  );
}

function EventRow({
  event,
  explorer,
  chain,
}: {
  event: PositionEvent;
  explorer: string | undefined;
  chain: string;
}) {
  const money = useMoney();
  const ins = event.legs.filter((leg) => leg.direction === 'in');
  const outs = event.legs.filter((leg) => leg.direction === 'out');

  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-1 rounded-md border border-line/60 bg-navy-light/60 px-3 py-2">
      <span
        className={cn(
          'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full',
          event.role === 'entry' ? 'bg-navy-lift text-bone-dim' : 'bg-navy-lift text-gold'
        )}
        title={event.role === 'entry' ? 'Value went in' : 'Value came out'}
      >
        {event.role === 'entry' ? (
          <ArrowUpRight className="size-3" aria-hidden="true" />
        ) : (
          <ArrowDownLeft className="size-3" aria-hidden="true" />
        )}
      </span>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="num text-xs text-bone-dim">
            {new Date(event.timestamp).toLocaleDateString()}
          </span>
          <span className="text-xs font-medium text-bone">{event.label}</span>
          {event.label !== event.kindLabel && (
            <span className="text-[11px] text-faint">{event.kindLabel}</span>
          )}
        </div>

        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
          {outs.length > 0 && (
            <LegGroup legs={outs} prefix="−" className="text-loss" />
          )}
          {ins.length > 0 && <LegGroup legs={ins} prefix="+" className="text-gain" />}
          {event.legs.length === 0 && (
            <span className="text-xs text-faint">
              No token movement the explorer reports — the venue moved it internally.
            </span>
          )}
        </div>
      </div>

      <div className="shrink-0 text-right">
        <p className="num text-xs text-bone-dim">
          {event.valueUsd !== null ? money(event.valueUsd) : 'not priced'}
        </p>
        {event.fee > 0 && (
          <p className="num text-[11px] text-faint">
            fee {formatQuantity(event.fee)} {ledgerChainMeta(chain)?.feeSymbol ?? ''}
          </p>
        )}
      </div>

      {explorer && (
        <a
          href={`${explorer}${event.txHash}`}
          target="_blank"
          rel="noreferrer noopener"
          className="mt-0.5 shrink-0 text-faint transition-colors hover:text-gold"
          aria-label="View this transaction on the explorer"
        >
          <ExternalLink className="size-3.5" aria-hidden="true" />
        </a>
      )}
    </li>
  );
}

function LegGroup({
  legs,
  prefix,
  className,
}: {
  legs: PositionEvent['legs'];
  prefix: string;
  className: string;
}) {
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
      {legs.map((leg, index) => (
        <span key={`${leg.address}-${index}`} className={cn('num text-xs', className)}>
          {prefix}
          {formatQuantity(leg.amount)}{' '}
          <span className="text-bone-dim">{leg.symbol ?? 'unknown token'}</span>
        </span>
      ))}
    </span>
  );
}

/* ------------------------------------------------------------- furniture */

/**
 * What this page knowingly cannot do, in prose, on the page.
 *
 * These are not disclaimers in the legal sense — they are the specific reasons a
 * figure above may look wrong. A reader who spots that a single-sided withdrawal
 * appears as its own position needs this paragraph, not a support email.
 */
function Caveats({ caveats }: { caveats: string[] }) {
  return (
    <section className="animate-fade-in rounded-lg border border-line bg-navy-light px-4 py-3">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-bone">
        <Layers className="size-4 text-mute" aria-hidden="true" />
        How these positions were worked out
      </h2>
      <ul className="mt-2 flex flex-col gap-1.5">
        {caveats.map((caveat) => (
          <li key={caveat} className="flex gap-2 text-xs leading-relaxed text-mute">
            <span className="mt-1.5 size-1 shrink-0 rounded-full bg-faint" aria-hidden="true" />
            {caveat}
          </li>
        ))}
      </ul>
    </section>
  );
}

/*
 * Two different zero states wearing one component. The distinction matters: a
 * filtered-out list is the reader's own doing and needs no onboarding, so it
 * gets no route away from the page it just asked a question of.
 */
function PositionsEmpty({ filtered }: { filtered: boolean }) {
  if (filtered) {
    return (
      <EmptyState title="No position matches these filters" icon={Layers}>
        Clear the filters to see everything that was found.
      </EmptyState>
    );
  }

  return (
    <EmptyState
      title="No positions found yet"
      icon={Layers}
      action={
        <Link
          to="/history"
          className="rounded-md border border-gold-deep px-3.5 py-1.5 text-sm text-gold transition-colors duration-[var(--duration-control)] hover:bg-gold/10"
        >
          Go to history
        </Link>
      }
    >
      Positions are built from your transaction history. Add an Ethereum, Flare or XRP Ledger wallet and sync
      it, and any pool, farm, loan or FAsset mint it finds shows up here.
    </EmptyState>
  );
}

function Skeleton() {
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {Array.from({ length: 4 }).map((_, index) => (
          <div
            key={index}
            className="animate-breathe h-16 rounded-lg border border-line bg-navy-light"
          />
        ))}
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        {Array.from({ length: 3 }).map((_, index) => (
          <div
            key={index}
            className="animate-breathe h-24 rounded-lg border border-line bg-navy-light"
          />
        ))}
      </div>
      <div className="flex flex-col gap-1.5">
        {Array.from({ length: 6 }).map((_, index) => (
          <div
            key={index}
            className="animate-breathe h-20 rounded-lg border border-line bg-navy-light"
            style={{ animationDelay: `${index * 60}ms` }}
          />
        ))}
      </div>
    </div>
  );
}
