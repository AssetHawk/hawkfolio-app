/**
 * Transaction history — the first surface built on the ledger.
 *
 * Everything else in Hawkfolio answers "what do I hold". This answers "what
 * happened", which is the question cost basis, income summaries and realized
 * P&L are all downstream of. Those views will read the same rows this page
 * shows, so the classification the user sees here is the classification those
 * numbers will be built from — which is why every row is editable and why the
 * page says out loud how confident it is.
 *
 * Three rules shape the layout.
 *
 * **The disclaimer is part of the page, not an afterthought.** It sits above
 * the data, before anything numeric, and repeats at the foot of the list. This
 * page exists to help someone prepare for a tax conversation, and the single
 * most damaging way it could fail is by being mistaken for the answer.
 *
 * **Nothing is hidden for being ugly.** Unclassified rows, rows with no visible
 * amount, and rows from contracts we cannot name all appear. A history that
 * quietly drops what it does not understand is worse than useless for its
 * purpose, because the gaps are invisible exactly where they matter.
 *
 * **Filtering is server-side.** An active account can have thousands of Flare rows and a
 * ledger only grows. Every control here becomes a database predicate — see
 * `readLedger` — rather than a `.filter()` over a fetched array.
 */

import { useCallback, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { modelenceMutation, modelenceQuery } from '@modelence/react-query';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  ExternalLink,
  Info,
  Pencil,
  RefreshCw,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import Page from '@/client/components/Page';
import { Button } from '@/client/components/ui/Button';
import { Input } from '@/client/components/ui/Input';
import { Label } from '@/client/components/ui/Label';
import { Select } from '@/client/components/ui/Select';
import { Switch } from '@/client/components/ui/Switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/client/components/ui/Tooltip';
import { formatAgo, formatQuantity } from '@/client/lib/format';
import { cn } from '@/client/lib/utils';
import {
  LEDGER_DISCLAIMER,
  LEDGER_DISCLAIMER_SHORT,
  LEDGER_KINDS,
  LEDGER_KIND_LABELS,
  hasLedger,
  isIncomeKind,
  ledgerChainMeta,
  type LedgerAsset,
  type LedgerEntry,
  type LedgerKind,
  type LedgerPage,
} from '@/shared/ledger';
import type { WalletSummary } from '@/shared/portfolio';

/** How many rows one fetch brings back. */
const PAGE_SIZE = 50;

/**
 * The "no filter" option value.
 *
 * An explicit sentinel rather than the empty string, because Base UI's select
 * treats a falsy value as *unset* and falls back to the placeholder — the
 * trigger would read blank instead of "All types", which looks like a bug and
 * hides which filter is in force.
 */
const ANY = '__any__';

interface FilterState {
  chain: string | null;
  walletId: string | null;
  kind: LedgerKind | null;
  search: string | null;
  from: string | null;
  to: string | null;
}

const EMPTY_FILTERS: FilterState = {
  chain: null,
  walletId: null,
  kind: null,
  search: null,
  from: null,
  to: null,
};

export default function HistoryPage() {
  const queryClient = useQueryClient();
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTERS);
  const [page, setPage] = useState(0);

  const args = useMemo(
    () => ({ ...filters, limit: PAGE_SIZE, offset: page * PAGE_SIZE }),
    [filters, page]
  );

  const { data, isLoading, isFetching, error } = useQuery({
    ...modelenceQuery<LedgerPage>('portfolio.getLedger', args),
    // Keeps the previous page on screen while the next one loads, so paging
    // and filtering do not blank the list out from under the reader.
    placeholderData: (previous) => previous,
  });

  const { data: wallets } = useQuery(
    modelenceQuery<WalletSummary[]>('portfolio.getWallets', {})
  );

  const invalidate = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['portfolio.getLedger'] });
  }, [queryClient]);

  /** Any filter change resets to the first page — page 4 of a new filter is meaningless. */
  const update = useCallback((patch: Partial<FilterState>) => {
    setFilters((current) => ({ ...current, ...patch }));
    setPage(0);
  }, []);

  const entries = data?.entries ?? [];
  const total = data?.total ?? 0;
  const pages = Math.ceil(total / PAGE_SIZE);

  return (
    <Page seo={{ title: 'History' }}>
      <div className="flex flex-col gap-5">
        <div className="animate-rise flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-bone sm:text-[28px]">History</h1>
            <p className="mt-1 max-w-2xl text-sm text-mute">
              Every transaction on your connected chains, read from the public explorer and
              classified into plain language. Correct anything we got wrong — your edits survive
              the next sync.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {/*
              After Sync, not before: an export taken before the latest rows are
              in would be quietly incomplete, and the order of the two buttons is
              the order they should be pressed in.
            */}
            <SyncButton onDone={invalidate} />
            <Link
              to="/export"
              className="rounded-md border border-gold-deep px-3 py-1.5 text-sm text-gold transition-colors hover:bg-gold/10"
            >
              Export
            </Link>
          </div>
        </div>

        <Disclaimer />

        <Freshness
          lastSyncedAt={data?.lastSyncedAt ?? null}
          unsyncedWallets={data?.unsyncedWallets ?? 0}
        />

        <Filters
          filters={filters}
          onChange={update}
          wallets={wallets ?? []}
          countsByKind={data?.countsByKind ?? {}}
        />

        {error && (
          <div className="animate-fade-in rounded-lg border border-loss-deep bg-loss/10 px-4 py-3 text-sm text-loss">
            {(error as Error).message}
          </div>
        )}

        {isLoading && (
          <div className="flex flex-col gap-2">
            {Array.from({ length: 6 }).map((_, index) => (
              <div
                key={index}
                className="h-16 animate-pulse rounded-lg border border-line bg-navy"
                style={{ animationDelay: `${index * 60}ms` }}
              />
            ))}
          </div>
        )}

        {!isLoading && entries.length === 0 && <EmptyState hasFilters={hasFilters(filters)} />}

        {entries.length > 0 && (
          <>
            <div
              className={cn(
                'flex flex-col gap-1.5 transition-opacity',
                isFetching && 'opacity-60'
              )}
            >
              {entries.map((entry, index) => (
                <EntryRow key={entry.id} entry={entry} index={index} onSaved={invalidate} />
              ))}
            </div>

            <Pagination
              page={page}
              pages={pages}
              total={total}
              shown={entries.length}
              onPage={setPage}
            />
          </>
        )}

        <p className="pb-2 text-center text-xs text-faint">{LEDGER_DISCLAIMER_SHORT}</p>
      </div>
    </Page>
  );
}

function hasFilters(filters: FilterState): boolean {
  return Object.values(filters).some((value) => value !== null && value !== '');
}

/**
 * The mandated notice, verbatim and unmissable.
 *
 * Given its own bordered band rather than a line of small print: the whole
 * page invites someone to treat these numbers as their tax position, and the
 * correction has to carry the same visual weight as the invitation.
 */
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

/** When we last looked at the chain, and whether any wallet has never been read. */
function Freshness({
  lastSyncedAt,
  unsyncedWallets,
}: {
  lastSyncedAt: string | null;
  unsyncedWallets: number;
}) {
  if (!lastSyncedAt && unsyncedWallets === 0) return null;

  return (
    <div className="animate-fade-in flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-faint">
      {lastSyncedAt && <span>Last read from the chain {formatAgo(lastSyncedAt)}</span>}
      {unsyncedWallets > 0 && (
        <span className="text-mute">
          {unsyncedWallets} {unsyncedWallets === 1 ? 'wallet has' : 'wallets have'} no history yet —
          run a sync
        </span>
      )}
    </div>
  );
}

function SyncButton({ onDone }: { onDone: () => void }) {
  const { mutate, isPending } = useMutation({
    ...modelenceMutation('portfolio.syncLedger'),
    onSuccess: (result: unknown) => {
      const { entries, errors, truncated } = result as {
        entries: number;
        errors: string[];
        truncated?: string[];
      };
      if (errors.length > 0) {
        // Surfaced, not swallowed: a partial read is the case where a silent
        // success would leave the user reconciling against missing rows.
        toast.error(`Read ${entries} transactions, ${errors.length} address(es) failed`);
      } else if (truncated && truncated.length > 0) {
        /*
         * Read cleanly but stopped at the page ceiling. Not an error — the rows
         * that arrived are correct — but the oldest history is missing, and a
         * cost-basis figure built on a partial history looks complete and is
         * not. Warned rather than celebrated.
         */
        toast.error(
          `Read ${entries} transactions — ${truncated.length} address(es) have more history than we could fetch`
        );
      } else {
        toast.success(`Read ${entries} transactions`);
      }
      onDone();
    },
    onError: (err: unknown) => toast.error((err as Error).message),
  });

  return (
    <Button
      variant="outline"
      color="primary"
      onClick={() => mutate({})}
      disabled={isPending}
      loading={isPending}
    >
      <RefreshCw className={cn('size-4', isPending && 'animate-spin')} aria-hidden="true" />
      {isPending ? 'Reading the chain…' : 'Sync history'}
    </Button>
  );
}

function Filters({
  filters,
  onChange,
  wallets,
  countsByKind,
}: {
  filters: FilterState;
  onChange: (patch: Partial<FilterState>) => void;
  wallets: WalletSummary[];
  countsByKind: Record<string, number>;
}) {
  const [searchDraft, setSearchDraft] = useState(filters.search ?? '');

  /**
   * Only wallets on a chain we can ingest. Offering a Bitcoin address in a
   * filter that can only ever return zero rows is a dead end dressed as a
   * feature.
   */
  const ingestable = wallets.filter((wallet) => hasLedger(wallet.chain));

  /**
   * Kinds that actually occur, with their counts. Built from the counts the
   * server computes over the filtered set *minus* the kind clause, so the menu
   * stays a way to navigate rather than collapsing to one non-zero row.
   */
  const kindOptions = useMemo(() => {
    const present = LEDGER_KINDS.filter((kind) => (countsByKind[kind] ?? 0) > 0);
    return [
      { value: ANY, label: 'All types' },
      ...present.map((kind) => ({
        value: kind,
        label: `${LEDGER_KIND_LABELS[kind]} · ${countsByKind[kind]}`,
      })),
    ];
  }, [countsByKind]);

  const submitSearch = (event: React.FormEvent) => {
    event.preventDefault();
    onChange({ search: searchDraft.trim() || null });
  };

  const active = hasFilters(filters);

  return (
    <section
      className="animate-rise flex flex-col gap-3 rounded-xl border border-line bg-navy p-3.5"
      style={{ animationDelay: '60ms' }}
    >
      <div className="flex flex-wrap items-end gap-3">
        <form onSubmit={submitSearch} className="flex min-w-[220px] flex-1 flex-col gap-1.5">
          <Label htmlFor="ledger-search" className="text-xs text-faint">
            Search
          </Label>
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-faint"
              aria-hidden="true"
            />
            <Input
              id="ledger-search"
              value={searchDraft}
              onChange={(event) => setSearchDraft(event.target.value)}
              onBlur={submitSearch}
              placeholder="Label, token, protocol or tx hash"
              className="pl-8"
            />
          </div>
        </form>

        <div className="flex flex-col gap-1.5">
          <Label className="text-xs text-faint">Type</Label>
          <Select
            options={kindOptions}
            value={filters.kind ?? ANY}
            onValueChange={(value) =>
              onChange({ kind: value === ANY ? null : (value as LedgerKind) })
            }
            className="min-w-[180px]"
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

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ledger-from" className="text-xs text-faint">
            From
          </Label>
          <Input
            id="ledger-from"
            type="date"
            value={filters.from ?? ''}
            onChange={(event) => onChange({ from: event.target.value || null })}
            className="w-[150px]"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ledger-to" className="text-xs text-faint">
            To
          </Label>
          <Input
            id="ledger-to"
            type="date"
            value={filters.to ?? ''}
            onChange={(event) => onChange({ to: event.target.value || null })}
            className="w-[150px]"
          />
        </div>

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

/**
 * One transaction.
 *
 * Collapsed it is a single scannable line; expanded it becomes the editor.
 * Kept as one component rather than a row plus a dialog because correcting a
 * classification is something a user does to a *run* of similar rows, and a
 * modal that has to be dismissed between each one turns a two-minute pass into
 * a chore.
 */
function EntryRow({
  entry,
  index,
  onSaved,
}: {
  entry: LedgerEntry;
  index: number;
  onSaved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const chain = ledgerChainMeta(entry.chain);
  const income = isIncomeKind(entry.kind);

  const inbound = entry.assets.filter((asset) => asset.direction === 'in');
  const outbound = entry.assets.filter((asset) => asset.direction === 'out');

  return (
    <div
      className={cn(
        'animate-tile-in rounded-lg border bg-navy transition-colors',
        open ? 'border-line-bright' : 'border-line hover:border-line-bright'
      )}
      style={{ animationDelay: `${Math.min(index, 12) * 30}ms` }}
    >
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full cursor-pointer items-center gap-3 px-3.5 py-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold"
      >
        <div className="flex w-[92px] shrink-0 flex-col">
          <span className="num text-xs text-bone-dim">
            {new Date(entry.timestamp).toISOString().slice(0, 10)}
          </span>
          <span className="num text-[11px] text-faint">
            {new Date(entry.timestamp).toISOString().slice(11, 16)}
          </span>
        </div>

        <KindChip kind={entry.kind} confidence={entry.confidence} income={income} />

        <div className="min-w-0 flex-1">
          <p className="truncate text-sm text-bone">{entry.userLabel ?? entry.autoLabel}</p>
          <p className="truncate text-[11px] text-faint">
            {[chain?.label ?? entry.chain, entry.walletLabel, entry.protocol]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>

        <div className="hidden shrink-0 flex-col items-end gap-0.5 sm:flex">
          {inbound.map((asset, i) => (
            <AmountLine key={`in-${i}`} asset={asset} />
          ))}
          {outbound.map((asset, i) => (
            <AmountLine key={`out-${i}`} asset={asset} />
          ))}
          {entry.assets.length === 0 && (
            <span className="text-[11px] text-faint">no visible amount</span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {entry.internalTransfer && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span className="rounded-pill border border-line-bright px-1.5 py-0.5 text-[10px] text-mute">
                    internal
                  </span>
                }
              />
              <TooltipContent>Marked as a move between your own wallets</TooltipContent>
            </Tooltip>
          )}
          {entry.edited && (
            <Tooltip>
              <TooltipTrigger
                render={<Pencil className="size-3 text-mute" aria-hidden="true" />}
              />
              <TooltipContent>You edited this entry</TooltipContent>
            </Tooltip>
          )}
          <ChevronDown
            className={cn(
              'size-4 text-faint transition-transform',
              open && 'rotate-180'
            )}
            aria-hidden="true"
          />
        </div>
      </button>

      {open && (
        /*
         * Keyed on the saved values so the editor remounts whenever the server
         * copy changes. Without this its local state would survive a save: the
         * "Reset to ours" case is the visible one — the row reverts to our
         * classification while the select still shows the discarded override.
         */
        <EntryEditor
          key={`${entry.userLabel}|${entry.kind}|${entry.internalTransfer}`}
          entry={entry}
          onSaved={onSaved}
        />
      )}
    </div>
  );
}

function AmountLine({ asset }: { asset: LedgerAsset }) {
  const inbound = asset.direction === 'in';
  const Icon = inbound ? ArrowDownLeft : ArrowUpRight;

  /**
   * A rejected symbol shows as a shortened address rather than a guess. See
   * `sanitizeSymbol` — a token's symbol is a string its deployer chose, and a
   * plausible-looking cleanup of a hostile string is worse than showing none.
   */
  const label = asset.symbol ?? `${asset.address.slice(0, 6)}…${asset.address.slice(-4)}`;

  return (
    <span className="flex items-center gap-1 whitespace-nowrap text-xs">
      <Icon
        className={cn('size-3', inbound ? 'text-gain' : 'text-mute')}
        aria-hidden="true"
      />
      <span className={cn('num', inbound ? 'text-gain' : 'text-bone-dim')}>
        {formatQuantity(asset.amount)}
      </span>
      <span className={cn('text-[11px]', asset.symbol ? 'text-mute' : 'text-faint')}>{label}</span>
    </span>
  );
}

/**
 * The kind, with its confidence attached.
 *
 * A dotted underline on anything below `high` is the whole point: presenting a
 * guess with the same authority as a fact is the failure mode a tax-prep tool
 * cannot afford, and this is the cheapest honest signal available.
 */
function KindChip({
  kind,
  confidence,
  income,
}: {
  kind: LedgerKind;
  confidence: string;
  income: boolean;
}) {
  const uncertain = confidence !== 'high';

  const chip = (
    <span
      className={cn(
        'w-[112px] shrink-0 truncate rounded-pill border px-2 py-0.5 text-center text-[11px]',
        income ? 'border-gain/40 text-gain' : 'border-line-bright text-bone-dim',
        uncertain && 'border-dashed'
      )}
    >
      {LEDGER_KIND_LABELS[kind]}
    </span>
  );

  if (!uncertain) return chip;

  return (
    <Tooltip>
      <TooltipTrigger render={chip} />
      <TooltipContent>
        {confidence === 'low'
          ? 'Guessed from token movement alone — worth checking'
          : 'The shape is clear but the protocol is not one we recognise'}
      </TooltipContent>
    </Tooltip>
  );
}

/** The expanded panel: raw facts on the left, the correction form on the right. */
function EntryEditor({ entry, onSaved }: { entry: LedgerEntry; onSaved: () => void }) {
  const [label, setLabel] = useState(entry.userLabel ?? '');
  const [kind, setKind] = useState<LedgerKind>(entry.kind);
  const [internal, setInternal] = useState(entry.internalTransfer);

  const { mutate, isPending } = useMutation({
    ...modelenceMutation('portfolio.updateLedgerEntry'),
    onSuccess: () => {
      toast.success('Entry updated');
      onSaved();
    },
    onError: (error: unknown) => toast.error((error as Error).message),
  });

  const dirty =
    label !== (entry.userLabel ?? '') ||
    kind !== entry.kind ||
    internal !== entry.internalTransfer;

  const chain = ledgerChainMeta(entry.chain);

  return (
    <div className="animate-slide-down grid gap-5 border-t border-line px-3.5 py-3.5 lg:grid-cols-2">
      <dl className="flex flex-col gap-1.5 text-xs">
        <Fact term="Transaction">
          {chain ? (
            <a
              href={`${chain.explorerTx}${entry.txHash}`}
              target="_blank"
              rel="noreferrer noopener"
              className="num inline-flex items-center gap-1 text-gold hover:underline"
            >
              {entry.txHash.slice(0, 10)}…{entry.txHash.slice(-8)}
              <ExternalLink className="size-3" aria-hidden="true" />
            </a>
          ) : (
            <span className="num text-bone-dim">{entry.txHash}</span>
          )}
        </Fact>
        <Fact term="Time">
          <span className="num text-bone-dim">
            {new Date(entry.timestamp).toISOString().replace('T', ' ').slice(0, 19)} UTC
          </span>
        </Fact>
        <Fact term="Block">
          <span className="num text-bone-dim">{entry.blockNumber.toLocaleString()}</span>
        </Fact>
        <Fact term="Wallet">
          <span className="text-bone-dim">{entry.walletLabel}</span>
        </Fact>
        {entry.counterparty && (
          <Fact term="Counterparty">
            <span className="num text-bone-dim">
              {entry.counterparty.slice(0, 10)}…{entry.counterparty.slice(-6)}
            </span>
          </Fact>
        )}
        <Fact term="Fee">
          <span className="num text-bone-dim">
            {entry.fee > 0 ? `${formatQuantity(entry.fee)} FLR` : '—'}
          </span>
        </Fact>
        <Fact term="Our label">
          <span className="text-faint">{entry.autoLabel}</span>
        </Fact>

        {entry.assets.length === 0 && (
          <p className="mt-1 flex items-start gap-1.5 text-[11px] leading-relaxed text-faint">
            <Info className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
            No tokens moved in a way the explorer reports. Usually a reward restaked inside the
            claim, or a value that only changed inside the contract.
          </p>
        )}
      </dl>

      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`label-${entry.id}`} className="text-xs text-faint">
            Your label
          </Label>
          <Input
            id={`label-${entry.id}`}
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            placeholder={entry.autoLabel}
            maxLength={120}
          />
          <p className="text-[11px] text-faint">Leave empty to go back to ours.</p>
        </div>

        <div className="flex flex-col gap-1.5">
          <Label className="text-xs text-faint">Type</Label>
          <Select
            options={LEDGER_KINDS.map((option) => ({
              value: option,
              label: LEDGER_KIND_LABELS[option],
            }))}
            value={kind}
            onValueChange={(value) => setKind(value as LedgerKind)}
          />
        </div>

        <label className="flex cursor-pointer items-start gap-2.5">
          <Switch checked={internal} onCheckedChange={setInternal} />
          <span className="text-xs leading-snug text-bone-dim">
            Between my own wallets
            <span className="block text-[11px] text-faint">
              Not a sale — this keeps it out of gain and income calculations later.
            </span>
          </span>
        </label>

        <div className="flex items-center gap-2">
          <Button
            color="primary"
            disabled={!dirty || isPending}
            loading={isPending}
            onClick={() =>
              mutate({
                id: entry.id,
                userLabel: label.trim() || null,
                /*
                 * Omitted when untouched, rather than sent as `null`.
                 *
                 * `entry.kind` is the *effective* kind — the user's override if
                 * they set one. Sending `null` for "unchanged" would therefore
                 * clear an existing override every time someone edited only the
                 * label, silently reverting their own classification back to
                 * ours. An absent field leaves the stored value alone.
                 */
                ...(kind === entry.kind ? {} : { kindOverride: kind }),
                internalTransfer: internal,
              })
            }
          >
            <Check className="size-4" aria-hidden="true" />
            Save
          </Button>
          {entry.edited && (
            <Button
              variant="ghost"
              disabled={isPending}
              onClick={() => {
                mutate({
                  id: entry.id,
                  userLabel: null,
                  kindOverride: null,
                  internalTransfer: false,
                });
              }}
            >
              Reset to ours
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function Fact({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-2">
      <dt className="w-[92px] shrink-0 text-faint">{term}</dt>
      <dd className="min-w-0 truncate">{children}</dd>
    </div>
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
          <Button
            variant="outline"
            disabled={page + 1 >= pages}
            onClick={() => onPage(page + 1)}
          >
            Next
          </Button>
        </div>
      )}
    </div>
  );
}

function EmptyState({ hasFilters: filtered }: { hasFilters: boolean }) {
  return (
    <div className="animate-fade-in rounded-xl border border-dashed border-line bg-navy/60 px-5 py-10 text-center">
      <p className="text-sm text-mute">
        {filtered ? 'No transactions match these filters.' : 'No history read yet.'}
      </p>
      {!filtered && (
        <p className="mx-auto mt-1.5 max-w-md text-xs text-faint">
          Add an Ethereum, Flare or XRP Ledger address on the wallets page, then run a sync. Reading a full history takes
          around half a minute per address.
        </p>
      )}
    </div>
  );
}
