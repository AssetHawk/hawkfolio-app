/**
 * The DeFi footprint on the overview — one card per chain, then the conditions
 * worth acting on.
 *
 * The overview's job is to say what the portfolio is worth. This section answers
 * the question the holdings list cannot: which of that capital is doing a job,
 * and is anything about to go wrong with it. Both halves are read-only summaries
 * of pages that already exist, so nothing here computes a figure — every number
 * on screen can be found again on the page its card links to.
 *
 * Four deliberate restraints:
 *
 * - **No aggregate total.** Each chain records its own footprint on its own
 *   schedule, so a single sum would be a number measured across four different
 *   moments, presented as one. The cards carry their own totals and the header
 *   counts positions, which is a fact that survives an unpriced chain.
 * - **Growth is the whole-position change, not the token half.** The token split
 *   is the better answer and it lives on the chain page; compressing it into a
 *   card would need one line per asset, which is a table, not a summary.
 * - **Nothing renders when there is nothing.** `chains` is empty for an owner
 *   with no DeFi positions, and a panel announcing that they have none would be
 *   an advertisement for four pages they have no reason to visit.
 *
 * - **The conditions list is capped at three.** The overview says whether
 *   something needs attention; the DeFi page is where it gets dealt with. The
 *   heading keeps the full count and the remainder is named and linked, so the
 *   cap never shortens the truth — only the scroll.
 *
 * The one exception to *nothing renders when there is nothing* is
 * `snapshot.unread`. "No positions"
 * and "no answer" are different states and only one of them is nothing, so a
 * failed read renders the panel even with no cards and no items. Silence there
 * would be the panel saying *all clear* on a board it never looked at.
 */

import {
  ArrowUpRight,
  Flame,
  Landmark,
  Layers,
  RadioTower,
  TriangleAlert,
  Waves,
  Zap,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Link } from 'react-router-dom';
import { deltaClass, formatPct } from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import { cn } from '@/client/lib/utils';
import {
  sinceLabel,
  type DefiActionChain,
  type DefiActionItem,
  type DefiActionSeverity,
  type UnreadChain,
} from '@/shared/defiActionItems';
import { DEFI_CHAIN_META, type DefiChainSnapshot, type DefiSnapshot } from '@/shared/defiSnapshot';

/** Same icons the DeFi index uses for these projects, so the two agree. */
const CHAIN_ICON: Record<DefiActionChain, LucideIcon> = {
  flare: Flame,
  xpr: Zap,
  xrp: Waves,
  ethereum: Landmark,
};

/**
 * How many conditions the overview renders before deferring to the DeFi page.
 *
 * Three is the point at which the block stops being a glance and starts being
 * a list to work through. The overview's job is to say *whether* something
 * needs attention; the page it links to is where you deal with it. Above this
 * the section grows taller than the chain cards it sits under and the rest of
 * the overview gets pushed below the fold by an eleven-item backlog that was
 * equally true yesterday.
 *
 * Capping is only honest because the count in the heading is uncapped and the
 * remainder is named. A list that silently stops at three is a list that lies.
 */
const OVERVIEW_ITEM_LIMIT = 3;

/**
 * Severity as a border and a dot, never as a filled background.
 *
 * A critical row is a fact about one position, not an alarm about the portfolio,
 * and a solid red band on the overview would read as the latter.
 */
const SEVERITY: Record<DefiActionSeverity, { border: string; dot: string; label: string }> = {
  critical: { border: 'border-loss-deep', dot: 'bg-loss', label: 'Liquidatable' },
  warning: { border: 'border-line-bright', dot: 'bg-gold', label: 'Worth acting on' },
  info: { border: 'border-line', dot: 'bg-mute', label: 'For information' },
};

export default function DefiSnapshotPanel({ snapshot }: { snapshot: DefiSnapshot }) {
  /* Not `chains.length === 0` alone any more: a chain that failed to read has
     no card and no positions, so the old test hid the panel at precisely the
     moment it had something to say. */
  if (snapshot.chains.length === 0 && snapshot.unread.length === 0) return null;

  const positions = snapshot.chains.reduce((sum, chain) => sum + chain.positionCount, 0);
  const chains = snapshot.chains.length;

  /* Safe to slice because `deriveDefiActionItems` sorts severity-first: the
     three kept are always at least as loud as the ones dropped. The heading
     above still counts *all* of them — capping the list is a decision about
     how much to render, not about what is true. */
  const shown = snapshot.actionItems.slice(0, OVERVIEW_ITEM_LIMIT);
  const hidden = snapshot.actionItems.slice(OVERVIEW_ITEM_LIMIT);

  return (
    <section className="animate-rise stagger-1 rounded-xl border border-line bg-navy p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex items-center gap-2.5">
          {/* Steel, not gold: a label, not a button. Same treatment the idle
              spotlight's tile gets, for the same reason. */}
          <span className="flex size-8 items-center justify-center rounded-lg border border-line-bright bg-navy-light text-bone-dim">
            <Layers className="size-4" aria-hidden="true" />
          </span>
          <div>
            <h2 className="text-base font-semibold text-bone">At work in DeFi</h2>
            <p className="text-xs text-mute">
              {chains === 0
                ? /* The whole read failed, so there is no count to give. Saying
                     "0 positions across 0 chains" would be a measurement, and
                     nothing was measured. */
                  'Nothing could be read this refresh — the note below says which chains.'
                : `${positions} position${positions === 1 ? '' : 's'} across ${chains} chain${
                    chains === 1 ? '' : 's'
                  } — earning, lent out or providing liquidity.`}
            </p>
          </div>
        </div>
        <Link
          to="/defi"
          className="inline-flex items-center gap-1.5 text-xs text-gold transition-opacity duration-200 hover:opacity-80"
        >
          Every project
          <ArrowUpRight className="size-3.5" aria-hidden="true" />
        </Link>
      </div>

      {snapshot.chains.length > 0 && (
        <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {snapshot.chains.map((chain, index) => (
            <ChainCard key={chain.chain} chain={chain} index={index} />
          ))}
        </div>
      )}

      {/* Rendered when *either* half has something. An unread chain with no
          items is the case this condition exists for: the old `items.length > 0`
          test hid the whole block, and a missing block reads as "all clear". */}
      {(snapshot.actionItems.length > 0 || snapshot.unread.length > 0) && (
        <div className="mt-5 border-t border-line pt-5">
          <div className="mb-3 flex items-center gap-2">
            <TriangleAlert className="size-3.5 text-gold" aria-hidden="true" />
            <h3 className="text-xs font-medium text-faint">
              {snapshot.actionItems.length === 0
                ? 'Nothing to act on in what could be read'
                : snapshot.actionItems.length === 1
                  ? 'One condition worth acting on'
                  : `${snapshot.actionItems.length} conditions worth acting on`}
            </h3>
          </div>
          {shown.length > 0 && (
            <ul className="flex flex-col gap-2">
              {shown.map((item, index) => (
                <ActionRow key={item.id} item={item} index={index} />
              ))}
            </ul>
          )}
          {hidden.length > 0 && <MoreNote hidden={hidden} />}
          {snapshot.unread.length > 0 && (
            <UnreadNote unread={snapshot.unread} hasItems={snapshot.actionItems.length > 0} />
          )}
        </div>
      )}
    </section>
  );
}

/**
 * What the cap left off, named rather than implied.
 *
 * This is a link, so it is the one gold thing in the block — the remainder is
 * not a warning, it is somewhere to go. It sits directly under the list
 * because it is a continuation of it, above the unread note, which is about a
 * different kind of incompleteness: this list is short by choice, that one is
 * short by failure.
 *
 * The severity of the remainder is stated only when it is critical. The sort
 * guarantees nothing hidden is louder than what is shown, but "three shown and
 * four more, two of them liquidatable" is a different situation from a tail of
 * information rows, and the reader should not have to open the page to find
 * out which they are in.
 */
function MoreNote({ hidden }: { hidden: DefiActionItem[] }) {
  const critical = hidden.filter((item) => item.severity === 'critical').length;

  return (
    <Link
      to="/defi"
      className="animate-fade-in mt-2 flex items-center gap-1.5 px-1 text-xs text-gold transition-opacity duration-200 hover:opacity-80"
      style={{ animationDelay: `${180 + OVERVIEW_ITEM_LIMIT * 50}ms` }}
    >
      {hidden.length} more on the DeFi page
      {critical > 0 && (
        <span className="text-loss">— {critical} liquidatable</span>
      )}
      <ArrowUpRight className="size-3.5" aria-hidden="true" />
    </Link>
  );
}

/**
 * What could not be read, and therefore what this list does not cover.
 *
 * Deliberately **not** styled as a condition. It is not a warning about a
 * position — nobody's money is closer to liquidation because an RPC node was
 * slow — so it gets no severity dot, no loss colour and no gold. A dashed
 * hairline on the muted ramp is the app's existing "this frame is reserved"
 * signal (see the zero-state conventions in DESIGN.md), and that is exactly
 * what an unread chain is: a slot where conditions would be if they had
 * arrived.
 *
 * It carries no action. There is nothing the reader can do about a timeout
 * except look again, and the panel already refetches.
 */
function UnreadNote({ unread, hasItems }: { unread: UnreadChain[]; hasItems: boolean }) {
  const names = unread.map((entry) => ({
    label: DEFI_CHAIN_META[entry.chain].label,
    whole: entry.whole,
  }));

  /* Two sentences rather than one clever list. The distinction between "not
     read" and "partly read" changes what the reader should conclude, so it is
     not compressed into a comma. */
  const whole = names.filter((entry) => entry.whole).map((entry) => entry.label);
  const partial = names.filter((entry) => !entry.whole).map((entry) => entry.label);

  return (
    <p
      className={cn(
        'flex items-start gap-2 rounded-lg border border-dashed border-line bg-navy-light/40 px-4 py-3 text-xs leading-relaxed text-mute',
        hasItems ? 'mt-2' : 'mt-0'
      )}
    >
      <RadioTower className="mt-px size-3.5 shrink-0 text-faint" aria-hidden="true" />
      <span>
        {whole.length > 0 && (
          <>
            {list(whole)} could not be read this refresh.{' '}
          </>
        )}
        {partial.length > 0 && (
          <>
            Part of {list(partial)} could not be read.{' '}
          </>
        )}
        {hasItems
          ? 'Conditions there are missing from the list above, so it is not a complete picture.'
          : 'An empty list here does not mean everything is fine — it means there was nothing to check it against.'}
      </span>
    </p>
  );
}

/** "Flare", "Flare and XPR Network", "Flare, XPR Network and Ethereum". */
function list(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

function ChainCard({ chain, index }: { chain: DefiChainSnapshot; index: number }) {
  const money = useMoney();
  const Icon = CHAIN_ICON[chain.chain];
  const growth = chain.growth;

  return (
    /* Staggered in the order the server ranked them — largest footprint first —
       so the entrance restates the ranking rather than decorating it. */
    <Link
      to={chain.href}
      className="animate-rise group flex flex-col rounded-lg border border-line bg-navy-light p-4 transition-colors duration-200 hover:border-line-bright"
      style={{ animationDelay: `${120 + index * 70}ms` }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-xs text-bone-dim">
          <Icon className="size-3.5 text-mute" aria-hidden="true" />
          {chain.label}
        </span>
        {chain.actionItemCount > 0 && (
          <span className="num rounded-pill border border-line-bright px-1.5 py-0.5 text-[11px] text-gold">
            {chain.actionItemCount}
          </span>
        )}
      </div>

      {/* An em dash, never a zero: a chain recorded without a price has an
          unknown footprint, not an empty one. */}
      <p className="num mt-2 text-xl font-semibold text-bone">
        {chain.totalUsd === null ? '—' : money(chain.totalUsd, { compact: true })}
      </p>

      <p className="mt-0.5 text-[11px] text-mute">
        {chain.positionCount} position{chain.positionCount === 1 ? '' : 's'}
      </p>

      {growth ? (
        <p className="num mt-3 text-xs">
          <span className={cn('font-medium', deltaClass(growth.totalUsd))}>
            {growth.totalUsd === null
              ? '—'
              : `${growth.totalUsd > 0 ? '+' : ''}${money(growth.totalUsd, { compact: true })}`}
          </span>{' '}
          <span className="text-mute">
            {growth.totalPct === null
              ? `over ${growth.spanDays}d`
              : `${formatPct(growth.totalPct, { signed: true })} over ${growth.spanDays}d`}
          </span>
        </p>
      ) : (
        /* Stated rather than dropped: a card missing its last line looks like it
           is still loading, and "one day recorded" is a real answer. */
        <p className="mt-3 text-[11px] text-faint">Tracking started — first change tomorrow.</p>
      )}
    </Link>
  );
}

function ActionRow({ item, index }: { item: DefiActionItem; index: number }) {
  const severity = SEVERITY[item.severity];

  /* `new Date()` at render, not a ticking clock. The label's finest grain is a
     whole hour, so a timer would repaint the same words 3,600 times to change
     them once — and a row that rewrites itself under the cursor is motion with
     nothing behind it. A refetch re-renders this anyway. */
  const since = sinceLabel(item.sinceIso, new Date());

  return (
    <li className="animate-fade-in" style={{ animationDelay: `${180 + index * 50}ms` }}>
      <Link
        to={item.href}
        className={cn(
          'group flex items-start gap-3 rounded-lg border bg-navy-light px-4 py-3 transition-colors duration-200 hover:border-line-bright',
          severity.border
        )}
      >
        <span
          className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', severity.dot)}
          role="img"
          aria-label={severity.label}
        />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium text-bone">{item.headline}</span>
          {item.detail && (
            <span className="mt-0.5 block text-xs leading-relaxed text-mute">{item.detail}</span>
          )}
          {/* Faint, and last. How long a thing has been true changes how urgent
              it feels but never what it is, so it sits below the detail on the
              quietest step of the ramp. Absent entirely when the chain records
              no onset — most conditions here have none, and a row reading
              "unknown age" would be noise standing in for a fact. */}
          {since && <span className="mt-1.5 block text-[11px] text-faint">{since}</span>}
        </span>
        <ArrowUpRight
          className="mt-0.5 size-3.5 shrink-0 text-faint transition-colors group-hover:text-gold"
          aria-hidden="true"
        />
      </Link>
    </li>
  );
}
