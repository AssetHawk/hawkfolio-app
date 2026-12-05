/**
 * XRP Ledger DeFi — AMM liquidity pools.
 *
 * The XRPL's AMM is part of the ledger itself, not a contract deployed on it,
 * and that is the fact this page is built around. There is no protocol to pick
 * and no router to trust: a pool is an account, an LP position is a trust line,
 * and both are readable by anyone with a public node. So unlike the Flare and
 * XPR pages, which are organised by protocol, this one is organised purely by
 * pool.
 *
 * Every pool leads with the **pair**, then the two sides facing each other,
 * because a liquidity position is not a balance — it is a claim on a changing
 * mix of two assets. Showing only a dollar figure would hide the thing that
 * makes LP different from holding: the split moves against you as the price
 * moves, and you end up with more of whichever asset fell.
 *
 * The valuation deserves its own note, and gets one at the bottom of the page.
 * Both halves of a constant-product pool are worth the same, so a pool with an
 * XRP side is priced at twice that side — no quote for the other token is
 * needed, which is the only reason a long-tail XRPL token can be valued here
 * at all. Pools with no XRP side are shown with their amounts and no value,
 * rather than guessed at.
 */

import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createQueryKey, modelenceQuery } from '@modelence/react-query';
import {
  ArrowLeftRight,
  ArrowUpRight,
  ChevronLeft,
  Coins,
  ExternalLink,
  Percent,
  RefreshCw,
  Wallet,
  Waves,
} from 'lucide-react';
import Page from '@/client/components/Page';
import { DefiGrowthPanel } from '@/client/components/defi/DefiGrowthPanel';
import XrpTokensSection from '@/client/components/defi/XrpTokensSection';
import { IconButton } from '@/client/components/ui/IconButton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/client/components/ui/Tooltip';
import { formatAgo, formatQuantity } from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import { cn } from '@/client/lib/utils';
import type { XrpAmmPool, XrpAmmPosition, XrpAmmSide, XrpDefiOverview } from '@/shared/portfolio';

/** Where a position is actually managed. The ledger has no official UI. */
const XPMARKET = 'https://xpmarket.com/amm';

/** Two sides of a pool, told apart by tone alone. Never gold — gold is action. */
const SIDE_A_TONE = 'var(--color-class-stock)';
const SIDE_B_TONE = 'var(--color-class-crypto)';

export default function XrpPage() {
  const queryClient = useQueryClient();

  const { data, isLoading, isFetching, error } = useQuery({
    ...modelenceQuery<XrpDefiOverview>('portfolio.getXrpDefi', {}),
    // Pool composition changes with every swap anyone makes against it, so
    // this genuinely goes stale — but not as fast as a health factor does.
    staleTime: 30_000,
    refetchInterval: 90_000,
  });

  const positions = data?.positions ?? [];

  const totals = useMemo(() => {
    let valueUsd = 0;
    let xrpEquivalent = 0;
    let pools = 0;
    let unvalued = 0;
    let feeWeighted = 0;
    for (const position of positions) {
      for (const pool of position.pools) {
        pools++;
        if (pool.xrpEquivalent === null) unvalued++;
        else xrpEquivalent += pool.xrpEquivalent;
        valueUsd += pool.valueUsd ?? 0;
        feeWeighted += pool.tradingFeePct * (pool.xrpEquivalent ?? 0);
      }
    }
    return {
      valueUsd,
      xrpEquivalent,
      pools,
      unvalued,
      // Weighted by size, because an average across a dust pool and a real one
      // would be arithmetic that means nothing.
      avgFeePct: xrpEquivalent > 0 ? feeWeighted / xrpEquivalent : null,
      accounts: positions.filter((position) => position.pools.length > 0).length,
    };
  }, [positions]);

  const hasPools = totals.pools > 0;

  return (
    <Page seo={{ title: 'XRP Ledger DeFi' }}>
      <div className="flex flex-col gap-6">
        <div className="animate-rise flex flex-col gap-4">
          <Link
            to="/defi"
            className="inline-flex w-fit items-center gap-1.5 text-xs text-mute transition-colors hover:text-bone"
          >
            <ChevronLeft className="size-3.5" aria-hidden="true" />
            DeFi projects
          </Link>

          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h1 className="text-2xl font-bold text-bone sm:text-[28px]">XRP Ledger DeFi</h1>
              <p className="mt-1 max-w-2xl text-sm text-mute">
                The AMM is built into the ledger, so your liquidity positions are readable straight
                from your account&rsquo;s trust lines — no protocol to connect, no indexer in the
                middle. Every pool your XRP accounts are in, and what your share of each one holds.
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <ConnectWallet />
              <div className="flex items-center gap-2 text-xs text-faint">
                <span className="hidden sm:inline">read {formatAgo(data?.readAt ?? null)}</span>
                <IconButton
                  aria-label="Read again"
                  variant="ghost"
                  size="sm"
                  disabled={isFetching}
                  onClick={() =>
                    queryClient.invalidateQueries({
                      queryKey: createQueryKey('portfolio.getXrpDefi', {}),
                    })
                  }
                >
                  <RefreshCw className={cn('size-4', isFetching && 'animate-spin')} />
                </IconButton>
              </div>
            </div>
          </div>
        </div>

        {error && (
          <div className="animate-fade-in rounded-lg border border-loss-deep bg-loss/10 px-4 py-3 text-sm text-loss">
            {(error as Error).message}
          </div>
        )}

        {isLoading && (
          <div className="flex flex-col gap-4">
            <div className="h-32 animate-pulse rounded-xl border border-line bg-navy" />
            <div className="h-48 animate-pulse rounded-xl border border-line bg-navy" />
          </div>
        )}

        {!isLoading && positions.length === 0 && <NoXrpAccounts />}

        {data && positions.length > 0 && (
          <div className="flex flex-col gap-6">
            <HowItWorks />

            {!hasPools && !positions.some((p) => p.error) && <NoPools />}

            {hasPools && (
              <>
                <Summary totals={totals} overview={data} />

                <div className="flex flex-col gap-3">
                  {positions
                    .filter((position) => position.pools.length > 0 || position.error)
                    .map((position, index) => (
                      <AccountCard
                        key={position.walletId}
                        position={position}
                        index={index}
                        multiAccount={totals.accounts > 1}
                      />
                    ))}
                </div>

                {/*
                  Under the pool cards: those say what the position is, this says
                  whether it is compounding. Pools only, which is why it sits
                  inside this branch rather than above the token screen.
                */}
                <DefiGrowthPanel
                  history={data.history}
                  animationDelay="200ms"
                  pending={
                    <>
                      A pool&rsquo;s composition changes with every swap anyone makes against it and
                      the ledger keeps no per-account pool history, so there is no way to reconstruct
                      last week after the fact — the series can only begin the first time it is
                      written down.
                    </>
                  }
                  scope={
                    data.unanchoredPools > 0 ? (
                      <>
                        {data.unanchoredPools === 1
                          ? 'One pool is'
                          : `${data.unanchoredPools} pools are`}{' '}
                        left out of this measurement: with no XRP on either side there is nothing to
                        anchor the position to, so its size can only be stated in its own two tokens
                        and not compared day to day. The pool cards above still show it.
                      </>
                    ) : undefined
                  }
                />
              </>
            )}

            {/*
              After the pools, because pool shares are what this page is for and
              trust-line tokens are mostly what an account was sent rather than
              what it chose. The screen is display-only — see its footnote.
            */}
            <XrpTokensSection tokens={data.tokens} delay={240} />

            {positions.some((position) => position.error) && !hasPools && (
              <div className="animate-fade-in rounded-lg border border-loss-deep bg-loss/10 px-4 py-3 text-sm text-loss">
                {positions.find((position) => position.error)?.error}
              </div>
            )}
          </div>
        )}

        {data && positions.length > 0 && <Provenance overview={data} totals={totals} />}
      </div>
    </Page>
  );
}

/* ------------------------------------------------------------- explainer --- */

function HowItWorks() {
  const steps = [
    {
      icon: ArrowLeftRight,
      title: 'You supply both sides',
      body: 'A pool holds two assets and lets anyone swap between them. Adding liquidity deposits both and returns an LP token — a trust line issued by the pool itself — recording your share.',
    },
    {
      icon: Percent,
      title: 'Swappers pay you a fee',
      body: 'Every trade against the pool pays a fee that stays in the pool. Your share of it never leaves as a separate claim, it just makes each LP token redeem for slightly more.',
    },
    {
      icon: Coins,
      title: 'The mix drifts as prices move',
      body: 'The pool always rebalances toward whichever asset is falling, so you end up holding more of the loser and less of the winner. That drift is the cost of the fees — it is why a pool is not a savings account.',
    },
  ];

  return (
    <section
      className="animate-rise grid gap-px overflow-hidden rounded-xl border border-line bg-line sm:grid-cols-3"
      style={{ animationDelay: '60ms' }}
    >
      {steps.map((step, index) => (
        <div
          key={step.title}
          className="animate-fade-in bg-navy p-5"
          style={{ animationDelay: `${120 + index * 70}ms` }}
        >
          <step.icon className="size-4 text-mute" aria-hidden="true" />
          <h3 className="mt-2.5 text-sm font-semibold text-bone">{step.title}</h3>
          <p className="mt-1.5 text-xs leading-relaxed text-mute">{step.body}</p>
        </div>
      ))}
    </section>
  );
}

/* --------------------------------------------------------------- summary --- */

interface Totals {
  valueUsd: number;
  xrpEquivalent: number;
  pools: number;
  unvalued: number;
  avgFeePct: number | null;
  accounts: number;
}

function Summary({ totals, overview }: { totals: Totals; overview: XrpDefiOverview }) {
  const money = useMoney();
  return (
    <section
      className="animate-rise grid gap-5 rounded-xl border border-line bg-navy p-5 sm:grid-cols-2 sm:p-6 lg:grid-cols-4"
      style={{ animationDelay: '120ms' }}
    >
      <Figure
        label="In pools"
        value={money(totals.valueUsd)}
        note={
          overview.countedInNetWorth
            ? 'Inside your net worth, as XRP-equivalent'
            : 'Not yet counted in net worth'
        }
      />
      <Figure
        label="XRP-equivalent"
        value={`${formatQuantity(totals.xrpEquivalent)} XRP`}
        note="Both sides together, priced off the XRP leg"
      />
      <Figure
        label="Pools"
        value={String(totals.pools)}
        note={
          totals.unvalued > 0
            ? `${totals.unvalued} with no XRP side — shown, not valued`
            : totals.accounts > 1
              ? `Across ${totals.accounts} accounts`
              : 'All with an XRP side'
        }
      />
      <Figure
        label="Average fee"
        value={totals.avgFeePct === null ? '—' : `${totals.avgFeePct.toFixed(3)}%`}
        note="Weighted by position size — what swappers pay you"
      />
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

/* ----------------------------------------------------------- account card --- */

function AccountCard({
  position,
  index,
  multiAccount,
}: {
  position: XrpAmmPosition;
  index: number;
  multiAccount: boolean;
}) {
  const money = useMoney();
  const total = position.pools.reduce((sum, pool) => sum + (pool.valueUsd ?? 0), 0);

  return (
    <section
      className="animate-rise overflow-hidden rounded-xl border border-line bg-navy"
      style={{ animationDelay: `${180 + index * 60}ms` }}
    >
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3.5">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-bone">{position.label}</p>
          <p className="num mt-0.5 truncate text-xs text-faint">{position.address}</p>
        </div>
        <div className="text-right">
          <p className="num text-sm font-semibold text-bone">{money(total)}</p>
          <p className="text-xs text-faint">
            {position.pools.length} {position.pools.length === 1 ? 'pool' : 'pools'}
            {multiAccount ? ' in this account' : ''}
          </p>
        </div>
      </header>

      {position.error && (
        <p className="border-b border-line bg-loss/10 px-5 py-2.5 text-xs text-loss">
          {position.error}
        </p>
      )}

      {position.unreadablePools > 0 && (
        <p className="border-b border-line px-5 py-2.5 text-xs text-mute">
          {position.unreadablePools} LP{' '}
          {position.unreadablePools === 1 ? 'trust line' : 'trust lines'} found whose pool would not
          answer. Named here rather than dropped — the position exists, this read just missed it.
        </p>
      )}

      <div className="divide-y divide-line">
        {position.pools.map((pool) => (
          <PoolRow key={pool.lpCurrency} pool={pool} />
        ))}
      </div>
    </section>
  );
}

/**
 * One pool.
 *
 * The two sides are drawn as a split bar rather than two numbers, because the
 * split is the whole story of an LP position and a pair of figures buries it.
 * By construction the bar is close to 50/50 in *value* — what differs, and what
 * a glance should catch, is that the quantities behind it are not.
 */
function PoolRow({ pool }: { pool: XrpAmmPool }) {
  const money = useMoney();
  return (
    <div className="px-5 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-bone">{pool.pair}</h3>
            <span className="num rounded-pill border border-line-bright px-2 py-0.5 text-[11px] text-mute">
              {pool.tradingFeePct.toFixed(3)}% fee
            </span>
          </div>
          <p className="num mt-1 text-xs text-faint">
            {formatQuantity(pool.lpBalance)} LP · {formatSharePct(pool.share)} of the pool
          </p>
        </div>
        <div className="text-right">
          {pool.valueUsd === null ? (
            <p className="text-sm text-mute">not valued</p>
          ) : (
            <p className="num text-sm font-semibold text-bone">{money(pool.valueUsd)}</p>
          )}
          {pool.xrpEquivalent === null ? (
            <p className="text-xs text-faint">no XRP side to price against</p>
          ) : (
            <p className="num text-xs text-faint">
              {formatQuantity(pool.xrpEquivalent)} XRP equivalent
            </p>
          )}
        </div>
      </div>

      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <SideCell side={pool.side1} tone={SIDE_A_TONE} />
        <SideCell side={pool.side2} tone={SIDE_B_TONE} />
      </div>

      <div className="mt-2.5 flex items-center gap-2">
        <span className="num text-[11px] text-faint">pool</span>
        <div className="flex h-1.5 flex-1 overflow-hidden rounded-pill bg-navy-light">
          <div className="animate-bar-grow h-full flex-1" style={{ background: SIDE_A_TONE }} />
          <div className="animate-bar-grow h-full flex-1" style={{ background: SIDE_B_TONE }} />
        </div>
        <a
          href={`${XPMARKET}`}
          target="_blank"
          rel="noreferrer noopener"
          className="inline-flex items-center gap-1 text-[11px] text-mute transition-colors hover:text-gold"
        >
          manage
          <ExternalLink className="size-3" aria-hidden="true" />
        </a>
      </div>
    </div>
  );
}

function SideCell({ side, tone }: { side: XrpAmmSide; tone: string }) {
  return (
    <div className="rounded-lg border border-line bg-navy-light/40 px-3 py-2.5">
      <div className="flex items-center gap-1.5">
        <span className="size-2 rounded-pill" style={{ background: tone }} aria-hidden="true" />
        <span className="truncate text-xs font-semibold text-bone-dim">{side.symbol}</span>
      </div>
      <p className="num mt-1 text-sm text-bone">{formatQuantity(side.yourAmount)}</p>
      <p className="num mt-0.5 text-[11px] text-faint">
        of {formatQuantity(side.poolAmount)} in the pool
      </p>
    </div>
  );
}

/** Pool shares run tiny, so the usual two decimals would print 0.00% a lot. */
function formatSharePct(share: number): string {
  const pct = share * 100;
  if (pct === 0) return '0%';
  if (pct < 0.001) return '<0.001%';
  if (pct < 1) return `${pct.toFixed(3)}%`;
  return `${pct.toFixed(2)}%`;
}

/* ----------------------------------------------------------- empty states --- */

function ConnectWallet() {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Link
            to="/wallets"
            className="inline-flex items-center gap-1.5 rounded-md bg-gold px-3 py-1.5 text-sm font-semibold text-navy-deep transition-colors hover:bg-gold-glow"
          >
            <Wallet className="size-4" aria-hidden="true" />
            Connect account
          </Link>
        }
      />
      <TooltipContent className="max-w-xs">
        Adds an XRP Ledger address to watch. Read-only — Hawkfolio never asks for a secret key, and
        cannot deposit, withdraw or swap on your behalf.
      </TooltipContent>
    </Tooltip>
  );
}

function NoXrpAccounts() {
  return (
    <div className="animate-fade-in rounded-xl border border-dashed border-line bg-navy/60 px-5 py-10 text-center">
      <p className="text-sm text-bone">No XRP Ledger accounts connected.</p>
      <p className="mx-auto mt-2 max-w-md text-sm text-mute">
        Add an XRPL address on the wallets page and this view fills in — every AMM pool the account
        is in, what your share of each holds, and the fee swappers pay you for it.
      </p>
      <Link
        to="/wallets"
        className="mt-5 inline-flex items-center gap-1.5 rounded-md bg-gold px-4 py-2 text-sm font-semibold text-navy-deep transition-colors hover:bg-gold-glow"
      >
        Connect an account
        <ArrowUpRight className="size-4" aria-hidden="true" />
      </Link>
    </div>
  );
}

function NoPools() {
  return (
    <div className="animate-fade-in rounded-xl border border-dashed border-line bg-navy/60 px-5 py-8 text-center">
      <Waves className="mx-auto size-5 text-faint" aria-hidden="true" />
      <p className="mt-3 text-sm text-bone">No AMM liquidity found.</p>
      <p className="mx-auto mt-2 max-w-lg text-sm text-mute">
        Your XRP accounts were read successfully — they just hold no LP tokens. Ordinary trust lines
        and NFTs are not pools, and are not counted here.
      </p>
    </div>
  );
}

/* ------------------------------------------------------------ provenance --- */

/**
 * Where the numbers came from.
 *
 * The valuation method is the part that has to be stated. Anyone who knows
 * XRPL will wonder how a SOLO position got a dollar figure when SOLO has no
 * dependable quote, and the answer — twice the XRP side — is sound but only if
 * you say it. Left unexplained it looks like a price was invented.
 */
function Provenance({ overview, totals }: { overview: XrpDefiOverview; totals: Totals }) {
  return (
    <p className="animate-fade-in text-xs leading-relaxed text-faint">
      Read live from the XRP Ledger: <span className="num">account_lines</span> for your LP tokens —
      identified by the <span className="num">03</span> currency prefix the ledger reserves for
      them — then <span className="num">amm_info</span> for what each pool holds and how many LP
      tokens exist. Your claim on a pool is your LP balance over that total. Nothing here comes from
      an indexer or a third-party API.
      <br />
      <br />
      Both sides of an AMM pool are worth the same by construction, so a pool with an XRP side is
      valued at exactly twice that side
      {overview.xrpPriceUsd !== null && (
        <>
          {' '}
          — XRP at <span className="num">${overview.xrpPriceUsd.toFixed(4)}</span> from
          Hawkfolio&rsquo;s own feed
        </>
      )}
      . That is deliberate: it prices the whole position without needing a quote for the other
      token, which most XRPL issued tokens do not reliably have.
      {totals.unvalued > 0 &&
        ' Pools with no XRP side are shown with their amounts and no value, because there is nothing to anchor them to and a guess would be worse than the gap.'}
      {overview.countedInNetWorth &&
        ' The XRP-equivalent is inside your net worth, added during wallet sync — it does not double count your spendable XRP, which the AMM does not hold.'}
    </p>
  );
}
