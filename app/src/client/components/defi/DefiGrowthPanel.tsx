/**
 * Growth — the change in a DeFi position, split into "from more tokens" and
 * "from price".
 *
 * The question a yield position exists to answer is not whether it is worth more
 * than it was. That moves when the token moves, and tokens move a lot. It is
 * whether the *token count* went up. So the change is split, exactly, and the
 * token half is stated first because it is the half the user controls.
 *
 * This is the generalised version of the section the Flare page has carried since
 * slice 60. Flare's still lives in `FlarePage.tsx` because its series is stored
 * with a column per asset and cannot be re-read through the generic shape without
 * migrating days that the chain can no longer reproduce. Everything else uses
 * this one, so the arithmetic and the wording exist once rather than per chain.
 *
 * ## What it will not do
 *
 * When an asset was held at the start of the span and is gone at the end, there
 * is no recorded exit price, so the dollar split cannot be computed — and the
 * server withholds all four dollar figures rather than reporting a partial split
 * as a whole one. `pricingGap` names the asset responsible, because a refusal
 * that doesn't say which number caused it is indistinguishable from a bug.
 *
 * Token deltas survive that refusal: they need no price to be true, and they are
 * the more durable answer.
 *
 * A position that cannot be measured *at all* is a different problem, and the
 * answer is `scope` rather than a refusal: the series covers what it can and the
 * footnote names what it doesn't. Suppressing the whole panel because one holding
 * is unmeasurable loses the measurement of everything else.
 */

import { deltaClass, formatPct, formatQuantity } from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import { cn } from '@/client/lib/utils';
import type { DefiGrowth, DefiHistory } from '@/shared/portfolio';

export function DefiGrowthPanel({
  history,
  pending,
  scope,
  animationDelay = '110ms',
}: {
  history: DefiHistory;
  /**
   * Why there is no history yet, in this chain's own terms. Required rather than
   * defaulted: "the chain won't serve historical state" is true everywhere but
   * for a different reason on each network, and a generic sentence here would be
   * the kind of vagueness the rest of this app avoids.
   */
  pending: React.ReactNode;
  /**
   * Anything this series measures *less* of than the page above it. Shown in
   * both states, because a position left out of the recording is left out on
   * day one too. Omit when the series covers everything on the page.
   */
  scope?: React.ReactNode;
  animationDelay?: string;
}) {
  const latest = history.points.at(-1);
  if (!latest) return null;

  return (
    <section
      className="animate-rise rounded-xl border border-line bg-navy p-5 sm:p-6"
      style={{ animationDelay }}
    >
      <div className="mb-4 flex items-start justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold text-bone">Growth</h2>
          <p className="mt-1 max-w-2xl text-xs text-mute">
            Rewards land as more tokens, not as a higher price. Splitting the two is the only way to
            tell a working position from a lucky one.
          </p>
        </div>
        <span className="shrink-0 rounded-md border border-line px-2 py-1 text-[11px] text-mute">
          {history.totalDays} day{history.totalDays === 1 ? '' : 's'} recorded
        </span>
      </div>

      {history.growth ? (
        <Breakdown growth={history.growth} />
      ) : (
        /*
         * Day one. Deliberately not a chart with one point, and deliberately not
         * a zero — an empty comparison is not a comparison of zero.
         */
        <div className="rounded-lg border border-dashed border-line px-4 py-5">
          <p className="text-xs leading-relaxed text-mute">
            <span className="font-medium text-bone-dim">Tracking starts now.</span> Today&rsquo;s
            balances have been recorded. {pending}
          </p>
          <p className="mt-2 text-xs leading-relaxed text-mute">
            The first comparison appears tomorrow.
          </p>
        </div>
      )}

      {scope && (
        <p className="mt-4 border-t border-line pt-3 text-xs leading-relaxed text-faint">
          {scope}
        </p>
      )}
    </section>
  );
}

function Breakdown({ growth }: { growth: DefiGrowth }) {
  const money = useMoney();
  const priced = growth.totalUsd !== null;
  const spanDays = `${growth.spanDays} day${growth.spanDays === 1 ? '' : 's'}`;

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Figure
          label="Total change"
          value={priced ? money(growth.totalUsd, { compact: true }) : '—'}
          tone={growth.totalUsd}
          note={
            growth.totalPct === null
              ? `over ${spanDays}`
              : `${formatPct(growth.totalPct, { signed: true })} over ${spanDays}`
          }
          emphasis
        />
        <Figure
          label="From more tokens"
          value={priced ? money(growth.quantityUsd, { compact: true }) : '—'}
          tone={growth.quantityUsd}
          note="rewards, deposits, accrual"
        />
        <Figure
          label="From price"
          value={priced ? money(growth.priceUsd, { compact: true }) : '—'}
          tone={growth.priceUsd}
          note="the market, not the strategy"
        />
      </div>

      {/*
        Token deltas are shown even when the dollar split isn't available: they
        need no price to be true, and they are the more durable answer. Ordered by
        the size of the quantity move, not by dollars, so the row most in need of
        explaining leads.
      */}
      <div className="flex flex-wrap gap-x-6 gap-y-2 rounded-lg border border-line px-4 py-3 text-xs">
        {growth.assets.map((asset) => (
          <TokenDelta key={asset.symbol} label={asset.symbol} delta={asset.quantityDelta} />
        ))}
        <span className="text-mute">since {growth.from}</span>
      </div>

      {!priced && (
        <p className="text-xs text-mute">
          {growth.pricingGap ??
            'Dollar amounts are unavailable for this span — a price feed was down when one of the two days was recorded.'}{' '}
          The token counts above are unaffected.
        </p>
      )}
    </div>
  );
}

function Figure({
  label,
  value,
  tone,
  note,
  emphasis,
}: {
  label: string;
  value: string;
  tone: number | null;
  note: string;
  emphasis?: boolean;
}) {
  return (
    <div
      className={cn(
        'rounded-lg border border-line px-4 py-3 transition-colors',
        emphasis && 'bg-navy-deep'
      )}
    >
      <p className="text-[11px] text-mute">{label}</p>
      <p
        className={cn(
          'num mt-1 font-semibold tabular-nums',
          emphasis ? 'text-xl' : 'text-lg',
          deltaClass(tone)
        )}
      >
        {tone !== null && tone > 0 ? '+' : ''}
        {value}
      </p>
      <p className="mt-1 text-[11px] text-mute">{note}</p>
    </div>
  );
}

function TokenDelta({ label, delta }: { label: string; delta: number }) {
  // A dead-flat zero is worth printing rather than hiding: "no new tokens" is
  // itself the answer to "is this compounding", and an absent row reads as a
  // missing measurement instead of a real one.
  return (
    <span className="flex items-baseline gap-1.5">
      <span className={cn('num font-medium tabular-nums', deltaClass(delta))}>
        {delta > 0 ? '+' : ''}
        {formatQuantity(delta)}
      </span>
      <span className="text-mute">{label}</span>
    </span>
  );
}
