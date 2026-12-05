/**
 * Metal X liquidity pools and farms, as a section of the XPR DeFi page.
 *
 * This section exists because of a bug report — "metal-xpr farm not showing" —
 * and the design follows from why it was missing. The LP tokens are held by the
 * `yield.farms` contract, so every balance-shaped view of the wallet, including
 * this app's, reported zero. Nothing about a zero balance looks wrong. So the
 * first job of this section is to make the position *visible*, which means
 * showing what the LP actually is — two piles of real tokens — rather than a
 * count of an LP token nobody can price in their head.
 *
 * Hence each pool is drawn as its two sides facing each other with the pair
 * label between them, the same grammar the lending section uses for collateral
 * against debt. The staked/unstaked split is always shown, even when unstaked
 * is zero, so that moving LP out of the farm visibly moves a number between two
 * columns instead of making the position vanish again.
 *
 * Rewards were shown as quantities with no dollar figure until slice 78, because
 * neither METAL (on `xtokens`) nor LOAN has a listing this app trusts. They now
 * carry a value measured from the Metal X pool that pairs each of them with XPR,
 * which is a different kind of number from a ticker match — checkable, and
 * refused per token when the pool is too shallow or the reward too large for it.
 *
 * Two things about the reward figure are stated rather than implied: where the
 * price came from, and that it is **not** in net worth. Pool value is; an accrual
 * the chain has not yet written to a balance is not. A dollar figure that appears
 * on a page and silently isn't in the total above it is exactly the kind of
 * ambiguity this section is meant to remove.
 */

import { ArrowLeftRight, ExternalLink, Info, Sprout } from 'lucide-react';
import { formatQuantity } from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import type { XprFarmPosition, XprFarmStake, XprFarmsOverview } from '@/shared/portfolio';

const METAL_X = 'https://metalx.com/dex/pools';

/** One tone per side of a pool. Neither is a gain or a loss; never gold. */
const SIDE_TONES = ['var(--color-class-crypto)', 'var(--color-class-stock)'] as const;

/** Rewards you have earned but not taken. */
const REWARD_TONE = 'var(--color-gain)';

/** Percentages below this round to "0.00%" and read as nothing. */
function formatShareOf(fraction: number): string {
  const pct = fraction * 100;
  if (pct <= 0) return '0%';
  if (pct < 0.0001) return '<0.0001%';
  if (pct < 0.01) return `${pct.toFixed(4)}%`;
  if (pct < 1) return `${pct.toFixed(3)}%`;
  return `${pct.toFixed(2)}%`;
}

export default function XprFarmsSection({
  farms,
  xprPriceUsd,
  delay = 0,
}: {
  farms: XprFarmsOverview;
  xprPriceUsd: number | null;
  delay?: number;
}) {
  const money = useMoney();
  const positions = farms.positions;

  if (farms.error) {
    return (
      <Section delay={delay}>
        <Heading count={0} />
        <p className="text-sm text-loss">Farms could not be read — {farms.error}</p>
      </Section>
    );
  }

  if (positions.length === 0) return null;

  const stakes = positions.flatMap((p) => p.stakes);
  const totalUsd = positions.reduce((sum, p) => sum + p.valueUsd, 0);
  const totalXpr = stakes.reduce((sum, s) => sum + (s.xprEquivalent ?? 0), 0);

  // Quantities per token stay, because they are what the farm will actually pay
  // out. The dollar figure beside them is the server's, and it withholds itself
  // when any one reward could not be priced.
  const rewardTotals = new Map<string, number>();
  for (const stake of stakes) {
    for (const reward of stake.pending) {
      rewardTotals.set(reward.symbol, (rewardTotals.get(reward.symbol) ?? 0) + reward.quantity);
    }
  }
  const rewardQuantities = [...rewardTotals.entries()]
    .map(([symbol, qty]) => `${formatQuantity(qty)} ${symbol}`)
    .join(' · ');

  const multiAccount = positions.length > 1;

  return (
    <Section delay={delay}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <Heading count={stakes.length} />
        <a
          href={METAL_X}
          target="_blank"
          rel="noreferrer noopener"
          className="inline-flex items-center gap-1 text-xs text-mute transition-colors hover:text-gold"
        >
          metalx.com
          <ExternalLink className="size-3" aria-hidden="true" />
        </a>
      </div>

      <p className="max-w-2xl text-sm leading-relaxed text-mute">
        Supplying two tokens to a Metal X pool earns you a cut of every swap through it, and staking
        the resulting LP token into a farm earns a second reward on top. Both sides of the pool stay
        yours — this is a share of the pool, not a deposit.
      </p>

      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        <Figure
          label="Pool value"
          value={totalUsd > 0 ? money(totalUsd) : '—'}
          note={totalXpr > 0 ? `${formatQuantity(totalXpr)} XPR equivalent` : undefined}
        />
        <Figure
          label="Positions"
          value={String(stakes.length)}
          note={multiAccount ? `across ${positions.length} accounts` : undefined}
        />
        <Figure
          label="Unclaimed rewards"
          value={
            rewardTotals.size === 0
              ? '—'
              : farms.rewardsUsd !== null
                ? money(farms.rewardsUsd)
                : rewardQuantities
          }
          tone={rewardTotals.size > 0 ? REWARD_TONE : undefined}
          note={
            rewardTotals.size === 0
              ? undefined
              : farms.rewardsUsd !== null
                ? `${rewardQuantities} · accruing every half second`
                : 'Accruing every half second'
          }
        />
      </div>

      <div className="flex flex-col gap-3">
        {positions.map((position, index) => (
          <PositionCard
            key={position.walletId || position.address}
            position={position}
            xprPriceUsd={xprPriceUsd}
            index={index}
            multiAccount={multiAccount}
          />
        ))}
      </div>

      <Provenance farms={farms} />
    </Section>
  );
}

function Heading({ count }: { count: number }) {
  return (
    <h2 className="flex items-center gap-2 text-base font-semibold text-bone">
      <Sprout className="size-4 text-mute" aria-hidden="true" />
      Pools and farms
      {count > 0 && (
        <span className="num rounded-pill bg-navy-lift px-2 py-0.5 text-xs font-normal text-mute">
          {count}
        </span>
      )}
    </h2>
  );
}

function Section({ children, delay }: { children: React.ReactNode; delay: number }) {
  return (
    <section
      className="animate-rise flex flex-col gap-5 rounded-xl border border-line bg-navy p-5 sm:p-6"
      style={{ animationDelay: `${delay}ms` }}
    >
      {children}
    </section>
  );
}

function Figure({
  label,
  value,
  note,
  tone,
}: {
  label: string;
  value: string;
  note?: string;
  tone?: string;
}) {
  return (
    <div>
      <p className="text-xs text-faint">{label}</p>
      <p className="num mt-1 text-xl font-semibold" style={{ color: tone ?? 'var(--color-bone)' }}>
        {value}
      </p>
      {note && <p className="mt-1 text-xs leading-relaxed text-faint">{note}</p>}
    </div>
  );
}

/* --------------------------------------------------------------- account --- */

function PositionCard({
  position,
  xprPriceUsd,
  index,
  multiAccount,
}: {
  position: XprFarmPosition;
  xprPriceUsd: number | null;
  index: number;
  multiAccount: boolean;
}) {
  if (position.error) {
    return (
      <div className="rounded-lg border border-loss-deep bg-loss/10 px-4 py-3 text-sm text-loss">
        <span className="num">{position.address}</span> — {position.error}
      </div>
    );
  }

  return (
    <div
      className="animate-tile-in flex flex-col gap-4 rounded-lg border border-line bg-navy-light p-4 transition-colors hover:border-line-bright sm:p-5"
      style={{ animationDelay: `${index * 50}ms` }}
    >
      {multiAccount && (
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-sm font-medium text-bone">{position.label}</p>
          <p className="num text-xs text-faint">{position.address}</p>
        </div>
      )}

      {position.stakes.map((stake) => (
        <StakeRow key={stake.symbol} stake={stake} xprPriceUsd={xprPriceUsd} />
      ))}
    </div>
  );
}

function StakeRow({ stake, xprPriceUsd }: { stake: XprFarmStake; xprPriceUsd: number | null }) {
  const money = useMoney();
  const total = stake.staked + stake.unstaked;

  return (
    <div className="flex flex-col gap-3.5 border-t border-line pt-4 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="flex items-baseline gap-2">
          <p className="text-sm font-semibold text-bone">{stake.pool?.pair ?? stake.symbol}</p>
          <span className="num text-xs text-faint">{stake.symbol}</span>
        </div>
        <div className="text-right">
          <p className="num text-lg font-semibold text-bone">
            {stake.valueUsd === null ? '—' : money(stake.valueUsd)}
          </p>
          {stake.xprEquivalent !== null && (
            <p className="num text-xs text-faint">{formatQuantity(stake.xprEquivalent)} XPR</p>
          )}
        </div>
      </div>

      {/*
       * The two sides, facing each other. This is the whole point of the
       * section: an LP balance is meaningless, but "4,000 METAL and 150,000
       * XPR" is a position anyone can recognise as theirs.
       */}
      {stake.pool && (
        <div className="flex items-stretch gap-3">
          <Side
            symbol={stake.pool.side1.symbol}
            amount={stake.pool.side1.yourAmount}
            poolAmount={stake.pool.side1.poolAmount}
            tone={SIDE_TONES[0]}
          />
          <div className="flex shrink-0 items-center">
            <ArrowLeftRight className="size-3.5 text-faint" aria-hidden="true" />
          </div>
          <Side
            symbol={stake.pool.side2.symbol}
            amount={stake.pool.side2.yourAmount}
            poolAmount={stake.pool.side2.poolAmount}
            tone={SIDE_TONES[1]}
            align="right"
          />
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-4">
        <Stat label="Staked in farm" value={`${formatQuantity(stake.staked)}`} />
        <Stat
          label="Unstaked"
          value={formatQuantity(stake.unstaked)}
          note={
            stake.unstaked > 0 && total > 0
              ? `${((stake.unstaked / total) * 100).toFixed(0)}% not earning farm rewards`
              : 'All of it is earning'
          }
        />
        {stake.pool && (
          <Stat label="Share of pool" value={formatShareOf(stake.pool.poolShare)} />
        )}
        {stake.farmShare > 0 && (
          <Stat label="Share of farm" value={formatShareOf(stake.farmShare)} />
        )}
      </div>

      {stake.pending.length > 0 && (
        <div className="flex flex-col gap-1.5 rounded-lg border border-line bg-navy px-3.5 py-2.5">
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1.5">
            <span className="text-xs text-faint">Unclaimed</span>
            {stake.pending.map((reward) => (
              <span key={reward.symbol} className="flex items-baseline gap-1.5">
                <span className="num text-sm" style={{ color: REWARD_TONE }}>
                  {formatQuantity(reward.quantity)} {reward.symbol}
                </span>
                {reward.valueUsd !== null && (
                  <span className="num text-xs text-mute">{money(reward.valueUsd)}</span>
                )}
              </span>
            ))}
          </div>
          {/*
            One line per refused reward, in its own words. A reward with a
            quantity and no dollars looks like an oversight unless the reason is
            next to it.
          */}
          {stake.pending
            .filter((reward) => reward.reason !== null)
            .map((reward) => (
              <p key={`${reward.symbol}-why`} className="text-xs leading-relaxed text-faint">
                {reward.symbol} is not valued — {reward.reason}
              </p>
            ))}
        </div>
      )}

      {stake.pool && (
        <p className="text-xs leading-relaxed text-faint">
          {stake.pool.feePct}% of every swap through this pool is split between its suppliers, in
          proportion to their share.
          {stake.xprEquivalent !== null && xprPriceUsd !== null && (
            <>
              {' '}
              Valued as twice the XPR side — a constant-product pool holds equal value in both, so
              the XPR leg prices the whole position without needing a quote for{' '}
              {stake.pool.side1.symbol === 'XPR'
                ? stake.pool.side2.symbol
                : stake.pool.side1.symbol}
              .
            </>
          )}
        </p>
      )}

      {!stake.pool && (
        <p className="text-xs leading-relaxed text-faint">
          Staked directly rather than as a liquidity pair, so there is nothing to split into two
          sides. Shown as a quantity — this token has no market quote to value it with.
        </p>
      )}
    </div>
  );
}

function Side({
  symbol,
  amount,
  poolAmount,
  tone,
  align = 'left',
}: {
  symbol: string;
  amount: number;
  poolAmount: number;
  tone: string;
  align?: 'left' | 'right';
}) {
  return (
    <div
      className="flex-1 rounded-lg border border-line bg-navy px-3.5 py-3"
      style={{ textAlign: align }}
    >
      <p className="text-xs" style={{ color: tone }}>
        {symbol}
      </p>
      <p className="num mt-1 text-base font-semibold text-bone">{formatQuantity(amount)}</p>
      <p className="num mt-0.5 text-xs text-faint">of {formatQuantity(poolAmount)} in pool</p>
    </div>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div>
      <p className="text-xs text-faint">{label}</p>
      <p className="num mt-0.5 text-sm font-medium text-bone-dim">{value}</p>
      {note && <p className="mt-0.5 text-xs leading-relaxed text-faint">{note}</p>}
    </div>
  );
}

function Provenance({ farms }: { farms: XprFarmsOverview }) {
  const unvalued = farms.unvaluedSymbols;
  // Any reward at all with a figure, not the total — the total withholds as soon
  // as one token is refused, and the paragraph below is exactly what a reader
  // needs most in that case.
  const rewardsValued = farms.positions.some((position) =>
    position.stakes.some((stake) => stake.pending.some((reward) => reward.xprEquivalent !== null))
  );

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line bg-navy-light px-3.5 py-2.5">
      <div className="flex gap-3">
        <Info className="mt-0.5 size-3.5 shrink-0 text-faint" aria-hidden="true" />
        <p className="text-xs leading-relaxed text-mute">
          <span className="font-semibold text-bone-dim">Pool value is counted in your net
          worth.</span>{' '}
          Staked LP is held by the farm contract, not by your account, so a plain balance check
          reports zero — this is exactly why the position was invisible before. Each pool is
          converted to its XPR equivalent and counted once, alongside your ordinary XPR balance,
          with no overlap.
          {unvalued.length > 0 && (
            <>
              {' '}
              {unvalued.join(', ')} {unvalued.length === 1 ? 'is' : 'are'} shown as a quantity only,
              and a guessed price is worse than none.
            </>
          )}
        </p>
      </div>

      {rewardsValued && (
        <p className="pl-6.5 text-xs leading-relaxed text-mute">
          <span className="font-semibold text-bone-dim">
            {farms.rewardsCountedInNetWorth
              ? 'So are unclaimed rewards, as of this sync.'
              : 'Unclaimed rewards are shown here only.'}
          </span>{' '}
          Their dollar figure comes from the Metal X pool that pairs each reward token with XPR: a
          constant-product pool's reserve ratio is a price anyone can check on an explorer, and no
          ticker is searched to get it. They are an accrual the chain has not yet written to a
          balance, which is why each reward token arrives as its own holding — under its own ticker,
          next to any you already hold — rather than inside the pool value above. A reward whose
          pool cannot price it still shows its quantity, with no value: never counted at a guess.
        </p>
      )}
    </div>
  );
}
