/**
 * XPR Network DeFi — native staking, Metal X pools and farms, and Proton Loan.
 *
 * Ordered by how much can go wrong, so the reading order and the risk order
 * agree. Staking is a yield you switch on and forget. A pool has no
 * liquidation, but holds two tokens whose ratio can move against you. Lending
 * is a position that can be taken from you while you sleep.
 *
 * All three are inside the dashboard's net worth, but they are priced
 * differently on purpose, and the page says so:
 *  - **Staking** uses Hawkfolio's own XPR quote, because those balances *are*
 *    the dashboard's XPR holding and have to agree with it to the cent.
 *  - **Pools** are valued as twice their XPR leg, which is exact for a
 *    constant-product pool and needs no quote for the other token — the only
 *    honest option when that token has no listing.
 *  - **Proton Loan** uses the lending protocol's oracle. That oracle is what
 *    decides liquidation, so quoting anything else would put a reassuring
 *    number next to a margin call. Net worth still values the same positions
 *    with the app's own feed, so a cent or two of disagreement is expected.
 *
 * The lending half leads with the health factor rather than a balance, shows
 * collateral and debt facing each other rather than summed, and makes the net
 * figure — the one that looks most like a balance — the smallest number on the
 * summary. Read live on every fetch; nothing here is stored.
 */

import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createQueryKey, modelenceQuery } from '@modelence/react-query';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  ChevronLeft,
  ExternalLink,
  Gift,
  Landmark,
  RefreshCw,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import Page from '@/client/components/Page';
import { DefiGrowthPanel } from '@/client/components/defi/DefiGrowthPanel';
import LoanStakingSection from '@/client/components/defi/LoanStakingSection';
import MetalXOrdersSection from '@/client/components/defi/MetalXOrdersSection';
import SnipverseSection from '@/client/components/defi/SnipverseSection';
import XprFarmsSection from '@/client/components/defi/XprFarmsSection';
import XprFormsSection from '@/client/components/defi/XprFormsSection';
import XprStakingSection from '@/client/components/defi/XprStakingSection';
import type { RingSegment } from '@/client/components/portfolio/FootprintRing';
import { IconButton } from '@/client/components/ui/IconButton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/client/components/ui/Tooltip';
import { formatAgo, formatQuantity } from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import { cn } from '@/client/lib/utils';
import type {
  LoanCollateralDrop,
  LoanLiquidationTerms,
  ProtonLoanMarket,
  ProtonLoanMarketPosition,
  ProtonLoanPosition,
  XprDefiOverview,
} from '@/shared/portfolio';

/** Where a user actually goes to act on any of this. */
const PROTON_LOAN = 'https://protonloan.com/';

/** Supply green, debt red. Same grammar as gains and losses everywhere else. */
const SUPPLY_TONE = 'var(--color-gain)';
const BORROW_TONE = 'var(--color-loss)';

/**
 * Every XPR form is the same teal at a different opacity, for the same reason
 * the form bar above it is: these are not nine assets, they are one asset in
 * nine states, and the design system's class hues mean something. The ring sorts
 * descending, so rank and opacity agree and the legend needs no colour key.
 */
function formTone(index: number, count: number): string {
  const weight = count <= 1 ? 100 : Math.round((1 - (index / (count - 1)) * 0.62) * 100);
  return `color-mix(in srgb, var(--color-class-crypto) ${weight}%, transparent)`;
}

/**
 * Lending in something other than XPR. The same slate-blue the Flare footprint
 * gives Kinetic, on purpose: across both rings, this colour means "money lent,
 * denominated in something else". It is deliberately not on the teal ramp —
 * the break in hue is the thing carrying the information that the ring spans
 * two different kinds of position.
 */
const OTHER_LENDING_TONE = '#4F8AA8';

export default function XprPage() {
  const queryClient = useQueryClient();

  const { data, isLoading, isFetching, error } = useQuery({
    ...modelenceQuery<XprDefiOverview>('portfolio.getXprDefi', {}),
    // Tighter than the Flare page. Interest accrues every half second and the
    // health factor moves with the oracle, so this view genuinely does go stale.
    staleTime: 20_000,
    refetchInterval: 45_000,
  });

  const positions = data?.positions ?? [];

  const usdPerLoan = data?.loanPrice?.usdPerLoan ?? null;

  const totals = useMemo(() => {
    let supplied = 0;
    let borrowed = 0;
    let limit = 0;
    let rewards = 0;
    for (const position of positions) {
      supplied += position.suppliedUsd;
      borrowed += position.borrowedUsd;
      limit += position.borrowLimitUsd;
      rewards += position.rewardsLoan;
    }
    return {
      supplied,
      borrowed,
      limit,
      rewards,
      // Null rather than zero when the pool cannot price LOAN. A zero here would
      // be a claim that the rewards are worthless.
      rewardsUsd: usdPerLoan === null ? null : rewards * usdPerLoan,
      net: supplied - borrowed,
      // Across accounts this is an aggregate, not a solvency test: two accounts
      // are liquidated separately, and a healthy one cannot rescue a sick one.
      // The per-account cards below carry the figure that actually matters.
      healthFactor: borrowed > 0 ? limit / borrowed : null,
      active: positions.filter((p) => p.markets.length > 0).length,
    };
  }, [positions, usdPerLoan]);

  const footprint = useMemo(() => {
    if (!data) return null;

    // A ring is a set of shares, and a share only means anything if every part
    // is in it. One unpriced form dropped quietly would not leave a gap — it
    // would re-weight every remaining slice. So an unpriced form takes the
    // whole ring down, and the form bar above says which one and why.
    const forms = data.forms.forms;
    if (forms.some((form) => form.valueUsd === null)) return null;
    if (!data.forms.complete) return null;

    const xprSegments = forms
      .filter((form) => (form.valueUsd ?? 0) > 0)
      .sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0));

    const segments: RingSegment[] = xprSegments.map((form, index) => ({
      key: form.key,
      label: form.label,
      sublabel: `${formatQuantity(form.xpr)} XPR`,
      value: form.valueUsd ?? 0,
      tone: formTone(index, xprSegments.length),
    }));

    // Everything lent that is not XPR. The form split deliberately walks only
    // the XPR market of each lending position, so supplied XUSDC, XMT and the
    // rest are absent from it entirely — this segment is the whole reason the
    // ring is not just the bar above drawn round. Net of borrowings against
    // them, because a borrow is spent back into the wallet and is already
    // counted there; gross would count the same dollars twice.
    let otherLending = 0;
    let otherUnpriced = false;
    let otherMarkets = 0;
    for (const position of positions) {
      for (const market of position.markets) {
        if (market.symbol === 'XPR') continue;
        if (market.supplied === 0 && market.borrowed === 0) continue;
        if (market.suppliedUsd === null || market.borrowedUsd === null) {
          otherUnpriced = true;
          continue;
        }
        otherLending += market.suppliedUsd - market.borrowedUsd;
        otherMarkets += 1;
      }
    }
    if (otherUnpriced) return null;

    if (otherLending > 0) {
      segments.push({
        key: 'other-lending',
        label: 'Lent, other tokens',
        sublabel: `${otherMarkets} market${otherMarkets === 1 ? '' : 's'}, net of borrowings`,
        value: otherLending,
        tone: OTHER_LENDING_TONE,
        atWork: true,
      });
    }

    const total = segments.reduce((sum, segment) => sum + segment.value, 0);
    // One slice is not a comparison, and comparison is the only thing a ring
    // does better than a number.
    return segments.length > 1 ? { segments, total } : null;
  }, [data, positions]);

  const hasPositions = positions.some((position) => position.markets.length > 0);

  return (
    <Page seo={{ title: 'XPR DeFi' }}>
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
              <h1 className="text-2xl font-bold text-bone sm:text-[28px]">XPR DeFi</h1>
              <p className="mt-1 max-w-2xl text-sm text-mute">
                Three ways XPR earns: staking it behind the chain&rsquo;s validators, supplying it
                to Metal X pools and farms, and lending it on Proton Loan. All read live from the
                contracts, for each connected XPR account.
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
                      queryKey: createQueryKey('portfolio.getXprDefi', {}),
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
            <div className="h-36 animate-pulse rounded-xl border border-line bg-navy" />
            <div className="h-48 animate-pulse rounded-xl border border-line bg-navy" />
          </div>
        )}

        {!isLoading && positions.length === 0 && <NoXprAccounts />}

        {/*
         * The form split leads, because it is the only section here that answers
         * a question about the whole holding rather than about one protocol.
         * Every section below expands exactly one of its rows.
         */}
        {data && positions.length > 0 && (
          <XprFormsSection forms={data.forms} footprint={footprint} delay={60} />
        )}

        {/*
         * Growth sits directly under the form split: the split says where the XPR
         * is now, and this says whether there is more of it than there was. Both
         * are statements about the whole holding, so they belong together, above
         * the per-protocol sections.
         */}
        {data && positions.length > 0 && (
          <DefiGrowthPanel
            history={data.history}
            animationDelay="75ms"
            pending={
              <>
                XPR Network answers questions about the current chain state only, and the public API
                keeps no balance history, so there is no way to reconstruct last week after the fact
                — the series can only begin the first time it is written down.
              </>
            }
          />
        )}

        {data && positions.length > 0 && (
          <XprStakingSection staking={data.staking} xprPriceUsd={data.xprPriceUsd} delay={90} />
        )}

        {/*
         * Pools sit between staking and lending on purpose. Staking is one
         * token doing nothing risky; lending can be liquidated. A pool is in
         * between — no liquidation, but two tokens whose ratio moves against
         * you. Ordering the page by how much can go wrong keeps the reading
         * order and the risk order the same.
         */}
        {data && positions.length > 0 && (
          <XprFarmsSection farms={data.farms} xprPriceUsd={data.xprPriceUsd} delay={120} />
        )}

        {/*
         * LOAN locking sits after the pools and before lending. It is the least
         * risky thing on this page in market terms — nothing can be liquidated
         * and no ratio moves against you — but it is the *least liquid*, which is
         * its own kind of exposure, so it does not belong up with plain staking.
         */}
        {data && positions.length > 0 && (
          <LoanStakingSection staking={data.loanStaking} delay={150} />
        )}

        {/*
         * SNIPS last among the token sections. It is a single-token position
         * with no liquidation and no ratio risk, but it is the one here whose
         * price rests entirely on a single pool — so it reads after the things
         * priced by an oracle or by the chain itself, not before them.
         */}
        {data && positions.length > 0 && (
          <SnipverseSection snipverse={data.snipverse} delay={180} />
        )}

        {/*
         * Resting orders close the token half. Everything above is a position
         * held *by* a protocol on your behalf; this is money committed to a
         * price you can take back at will — closer to a wallet than to a stake,
         * and the last thing a reader needs before the lending band. The
         * section returns null unless an account has something on the book,
         * which for most accounts is always.
         */}
        {data && positions.length > 0 && (
          <MetalXOrdersSection orders={data.orders} delay={210} />
        )}

        {/*
         * The lending half is a separate band with its own heading and its own
         * explainer, because staking above it is a different protocol with a
         * different risk profile — running the two together as one list of
         * cards would imply the health factor applies to both.
         */}
        {data && positions.length > 0 && (
          /* `metalx-lending` is the anchor the overview's liquidation rows link
             to. The name is the protocol's current one; the heading still reads
             Proton Loan, which is what the contract is called on chain. */
          <div id="metalx-lending" className="flex scroll-mt-20 flex-col gap-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="flex items-center gap-2 text-base font-semibold text-bone">
                <Landmark className="size-4 text-mute" aria-hidden="true" />
                Proton Loan
              </h2>
              <a
                href={PROTON_LOAN}
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex items-center gap-1 text-xs text-mute transition-colors hover:text-gold"
              >
                protonloan.com
                <ExternalLink className="size-3" aria-hidden="true" />
              </a>
            </div>

            <HowItWorks />

            {!hasPositions && <NoLoanPositions />}

            {hasPositions && (
              <>
                <Summary totals={totals} overview={data} />

                <div className="flex flex-col gap-3">
                  {positions
                    .filter((position) => position.markets.length > 0 || position.error)
                    .map((position, index) => (
                      <PositionCard
                        key={position.walletId || position.account}
                        position={position}
                        index={index}
                        multiAccount={totals.active > 1}
                        usdPerLoan={usdPerLoan}
                      />
                    ))}
                </div>
              </>
            )}

            {data.markets.length > 0 && (
              <Markets markets={data.markets} terms={data.liquidationTerms} />
            )}
          </div>
        )}

        {data && positions.length > 0 && <Provenance overview={data} />}
      </div>
    </Page>
  );
}

/* ------------------------------------------------------------- explainer --- */

function HowItWorks() {
  const steps = [
    {
      icon: ArrowUpRight,
      title: 'Deposit and it earns',
      body: 'Your tokens join a pool borrowers draw from, and their interest is your yield. You get share tokens back — LXPR for XPR — that redeem for a little more each block.',
    },
    {
      icon: ShieldCheck,
      title: 'Deposits back loans',
      body: 'Each market has a collateral factor. Deposit $100 of XPR at 40% and you can borrow $40 against it, while the XPR keeps earning.',
    },
    {
      icon: AlertTriangle,
      title: 'Prices move, you do not',
      body: 'If your collateral falls or your debt grows past the limit, anyone may repay part of your loan and take the collateral at a discount. That is the number this page leads with.',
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
  supplied: number;
  borrowed: number;
  limit: number;
  rewards: number;
  /** Rewards in dollars, or null while LOAN has no measurable price. */
  rewardsUsd: number | null;
  net: number;
  healthFactor: number | null;
  active: number;
}

function Summary({ totals, overview }: { totals: Totals; overview: XprDefiOverview }) {
  const money = useMoney();
  return (
    <section
      className="animate-rise flex flex-col gap-5 rounded-xl border border-line bg-navy p-5 sm:p-6"
      style={{ animationDelay: '120ms' }}
    >
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        <Figure
          label="Deposited"
          value={money(totals.supplied)}
          note="Earning, and available as collateral"
          tone={SUPPLY_TONE}
        />
        <Figure
          label="Borrowed"
          value={money(totals.borrowed)}
          note="Principal plus interest, to this second"
          tone={totals.borrowed > 0 ? BORROW_TONE : undefined}
        />
        <Figure
          label="Net"
          value={money(totals.net)}
          note="Deposits less debt — what unwinding would leave"
        />
        <Figure
          label="Unclaimed LOAN"
          value={formatQuantity(totals.rewards)}
          note={
            totals.rewardsUsd === null
              ? 'No usable pool quote — counted, not valued'
              : `${money(totals.rewardsUsd)} at the Metal X pool rate`
          }
        />
      </div>

      {totals.borrowed > 0 && (
        <HealthBar
          borrowed={totals.borrowed}
          limit={totals.limit}
          healthFactor={totals.healthFactor}
          multiAccount={totals.active > 1}
        />
      )}

      {overview.countedInNetWorth ? (
        <p className="rounded-lg border border-line bg-navy-light px-3.5 py-2.5 text-xs leading-relaxed text-mute">
          <span className="font-semibold text-bone-dim">In your net worth.</span> Deposits count as
          assets and borrowings subtract from the total, read in the same sync so the collateral and
          the loan it backs can never be a step out of date with each other. Nothing is counted
          twice: supplied tokens are held by the lending contract, not by your account, so they
          appear in no wallet balance.{' '}
          {totals.rewardsUsd === null
            ? 'Unclaimed LOAN is the one exception — no Metal X pool can price it right now, so it is shown above and valued at nothing rather than guessed at.'
            : 'Unclaimed LOAN counts too, converted at the XPR<>LOAN pool rate on Metal X — no exchange lists it, so the pool is the only honest quote available.'}
        </p>
      ) : (
        <p className="rounded-lg border border-line bg-navy-light px-3.5 py-2.5 text-xs leading-relaxed text-mute">
          <span className="font-semibold text-bone-dim">Not in your net worth.</span> These
          positions are shown here but excluded from the dashboard total.
        </p>
      )}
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

/**
 * Borrow usage as a bar, with the health factor named next to it.
 *
 * Two encodings of one fact, on purpose: the bar is what anyone reads at a
 * glance, and the factor is the number that appears in every liquidation
 * post-mortem. Colour crosses to red at 90% of the limit rather than at 100%,
 * because 100% is not a warning, it is the event.
 */
function HealthBar({
  borrowed,
  limit,
  healthFactor,
  multiAccount,
}: {
  borrowed: number;
  limit: number;
  healthFactor: number | null;
  multiAccount: boolean;
}) {
  const money = useMoney();
  const used = limit > 0 ? Math.min(100, (borrowed / limit) * 100) : 100;
  const tone = used >= 90 ? 'var(--color-loss)' : used >= 70 ? '#D4AF37' : 'var(--color-gain)';

  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-xs text-faint">
          Borrow limit used{multiAccount && ' — all accounts combined'}
        </p>
        <p className="text-xs text-mute">
          <span className="num font-semibold" style={{ color: tone }}>
            {used.toFixed(1)}%
          </span>
          {healthFactor !== null && (
            <>
              {' · '}health factor{' '}
              <span className="num font-semibold" style={{ color: tone }}>
                {healthFactor.toFixed(2)}
              </span>
            </>
          )}
        </p>
      </div>
      <div className="mt-2 h-2 overflow-hidden rounded-pill bg-navy-lift">
        <div
          className="animate-bar-grow h-full rounded-pill origin-left"
          style={{ width: `${Math.max(used, 1)}%`, backgroundColor: tone }}
        />
      </div>
      <p className="mt-2 text-xs leading-relaxed text-faint">
        {money(borrowed)} borrowed against a {money(limit)} limit. At 100% the position can
        be liquidated — anyone may repay part of the debt and take the collateral at a discount.
        {multiAccount &&
          ' Accounts are liquidated separately, so check each card below rather than this figure.'}
      </p>
    </div>
  );
}

/* -------------------------------------------------------------- position --- */

function PositionCard({
  position,
  index,
  multiAccount,
  usdPerLoan,
}: {
  position: ProtonLoanPosition;
  index: number;
  multiAccount: boolean;
  /** Null when no Metal X pool can price LOAN — the quantity still shows. */
  usdPerLoan: number | null;
}) {
  const money = useMoney();
  const used = position.borrowUsedPct;
  const tone =
    used === null
      ? 'var(--color-mute)'
      : used >= 90
        ? 'var(--color-loss)'
        : used >= 70
          ? '#D4AF37'
          : 'var(--color-gain)';

  return (
    <section
      className="animate-tile-in overflow-hidden rounded-xl border border-line bg-navy"
      style={{ animationDelay: `${180 + index * 60}ms` }}
    >
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3.5">
        <div className="flex items-center gap-2.5">
          <span className="flex size-8 items-center justify-center rounded-lg border border-line-bright text-mute">
            <Landmark className="size-4" aria-hidden="true" />
          </span>
          <div>
            <p className="text-sm font-semibold text-bone">@{position.account}</p>
            {multiAccount && position.label !== position.account && (
              <p className="text-xs text-faint">{position.label}</p>
            )}
          </div>
        </div>
        {position.healthFactor !== null && (
          <div className="text-right">
            <p className="text-xs text-faint">Health factor</p>
            <p className="num text-sm font-semibold" style={{ color: tone }}>
              {position.healthFactor.toFixed(2)}
            </p>
          </div>
        )}
      </header>

      {position.error ? (
        <p className="px-5 py-4 text-sm text-loss">{position.error}</p>
      ) : (
        <>
          <div className="grid gap-px bg-line sm:grid-cols-3">
            <Stat label="Deposited" value={money(position.suppliedUsd)} tone={SUPPLY_TONE} />
            <Stat
              label="Borrowed"
              value={money(position.borrowedUsd)}
              tone={position.borrowedUsd > 0 ? BORROW_TONE : undefined}
            />
            <Stat label="Net" value={money(position.netUsd)} />
          </div>

          <div className="divide-y divide-line">
            {position.markets.map((market) => (
              <MarketRow key={market.symbol} market={market} />
            ))}
          </div>

          {position.collateralDrops.length > 0 && (
            <Outlook drops={position.collateralDrops} tone={tone} />
          )}

          {position.rewardsLoan > 0 && (
            <p className="flex items-center gap-2 border-t border-line px-5 py-3 text-xs text-mute">
              <Gift className="size-3.5 shrink-0 text-faint" aria-hidden="true" />
              <span>
                <span className="num font-semibold text-bone-dim">
                  {formatQuantity(position.rewardsLoan)} LOAN
                </span>
                {usdPerLoan !== null && (
                  <>
                    {' '}
                    <span className="num text-faint">
                      ({money(position.rewardsLoan * usdPerLoan)})
                    </span>
                  </>
                )}{' '}
                earned and unclaimed. Includes what has accrued since this account last transacted,
                which the chain does not write down until it does.
              </span>
            </p>
          )}
        </>
      )}
    </section>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="bg-navy px-5 py-3.5">
      <p className="text-xs text-faint">{label}</p>
      <p className="num mt-0.5 text-base font-semibold" style={{ color: tone ?? 'var(--color-bone)' }}>
        {value}
      </p>
    </div>
  );
}

/**
 * The health factor said in words.
 *
 * "1.34" is true and unreadable; what a reader needs is the price move that
 * turns it into 1.00, and that move is always in a named asset. The lead
 * sentence is the *nearest* threshold — the asset whose fall reaches it soonest
 * — because that is the one that decides when a liquidation happens, and the
 * rest follow in a quieter line.
 *
 * The word "alone" is load-bearing and appears in both sentences. Each figure
 * holds every other price still, and a real drawdown does not: correlated
 * collateral falling together arrives sooner than any single number here. The
 * arithmetic lives in `loanRisk.ts` with its derivation; this only phrases it,
 * and it phrases it without ever saying whether the distance is *enough*.
 */
function Outlook({ drops, tone }: { drops: LoanCollateralDrop[]; tone: string }) {
  const lead = drops[0];
  const rest = drops.slice(1);

  return (
    <div className="border-t border-line px-5 py-3.5">
      <p className="text-xs text-faint">Distance to liquidation</p>

      <p className="mt-1.5 text-sm leading-relaxed text-bone-dim">
        {lead.dropPct === null ? (
          <>
            No fall in any one deposit alone reaches the liquidation threshold from here — the
            collateral is spread widely enough that it would take several moving together.
          </>
        ) : lead.dropPct === 0 ? (
          <>
            This account is at or past the liquidation threshold, so no further fall is needed for a
            liquidation to be possible.
          </>
        ) : (
          <>
            A{' '}
            <span className="num font-semibold" style={{ color: tone }}>
              {lead.dropPct.toFixed(1)}%
            </span>{' '}
            fall in <span className="font-semibold text-bone">{lead.symbol}</span> alone would bring
            this account to the liquidation threshold.
          </>
        )}
      </p>

      {rest.length > 0 && lead.dropPct !== null && (
        <p className="mt-1.5 text-xs leading-relaxed text-faint">
          {rest.map((drop, index) => (
            <span key={drop.symbol}>
              {index > 0 && ' '}
              {drop.dropPct === null ? (
                <>No fall in {drop.symbol} alone can reach it.</>
              ) : (
                <>
                  {drop.symbol} would have to fall{' '}
                  <span className="num">{drop.dropPct.toFixed(1)}%</span>.
                </>
              )}
            </span>
          ))}
        </p>
      )}

      <p className="mt-1.5 text-xs leading-relaxed text-faint">
        Each figure moves one price and holds the rest still. Assets that fall together reach the
        threshold sooner than any single number above.
      </p>
    </div>
  );
}

/**
 * One market inside one account.
 *
 * Deposits and debts are two columns rather than one signed number: they are
 * different obligations with different rates, and netting them on the row would
 * hide the case that matters — supplying and borrowing the *same* asset, where
 * the spread is a pure loss.
 */
function MarketRow({ market }: { market: ProtonLoanMarketPosition }) {
  const money = useMoney();
  return (
    <div className="grid grid-cols-2 gap-x-4 gap-y-2 px-5 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)]">
      <div className="col-span-2 sm:col-span-1">
        <p className="text-sm font-semibold text-bone">{market.symbol}</p>
        <p className="text-xs text-faint">
          {(market.collateralFactor * 100).toFixed(0)}% collateral factor
          {market.priceUsd !== null && (
            <>
              {' · '}
              <span className="num">{money(market.priceUsd)}</span>
            </>
          )}
        </p>
      </div>

      <Side
        icon={ArrowUpRight}
        tone={SUPPLY_TONE}
        label="deposited"
        quantity={market.supplied}
        symbol={market.symbol}
        usd={market.suppliedUsd}
        apyPct={market.supplyApyPct}
      />
      <Side
        icon={ArrowDownLeft}
        tone={BORROW_TONE}
        label="borrowed"
        quantity={market.borrowed}
        symbol={market.symbol}
        usd={market.borrowedUsd}
        apyPct={market.borrowApyPct}
      />
    </div>
  );
}

function Side({
  icon: Icon,
  tone,
  label,
  quantity,
  symbol,
  usd,
  apyPct,
}: {
  icon: typeof ArrowUpRight;
  tone: string;
  label: string;
  quantity: number;
  symbol: string;
  usd: number | null;
  apyPct: number;
}) {
  const money = useMoney();
  if (!(quantity > 0)) {
    return <p className="self-center text-xs text-faint">no {label}</p>;
  }
  return (
    <div>
      <p className="flex items-center gap-1.5 text-sm">
        <Icon className="size-3.5 shrink-0" style={{ color: tone }} aria-hidden="true" />
        <span className="num text-bone">{formatQuantity(quantity)}</span>
        <span className="text-xs text-faint">{symbol}</span>
      </p>
      <p className="mt-0.5 text-xs text-faint">
        {usd !== null && <span className="num">{money(usd)}</span>}
        {' · '}
        <span className="num">{apyPct.toFixed(2)}%</span> {label === 'deposited' ? 'earned' : 'paid'}
      </p>
    </div>
  );
}

/* --------------------------------------------------------------- markets --- */

/**
 * The whole market list, not just the ones this owner is in.
 *
 * It is the context that makes a rate mean something — 0.05% on XPR reads as
 * broken until you can see it sits next to 9% utilization, and that the 3%
 * markets are the ones people are actually borrowing from.
 */
function Markets({
  markets,
  terms,
}: {
  markets: ProtonLoanMarket[];
  /** Null when the protocol's config row could not be read. */
  terms: LoanLiquidationTerms | null;
}) {
  const money = useMoney();
  return (
    <section className="animate-rise flex flex-col gap-3" style={{ animationDelay: '240ms' }}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-bone">Every market</h2>
        <a
          href={PROTON_LOAN}
          target="_blank"
          rel="noreferrer noopener"
          className="inline-flex items-center gap-1 text-xs text-mute transition-colors hover:text-gold"
        >
          protonloan.com
          <ExternalLink className="size-3" aria-hidden="true" />
        </a>
      </div>

      <div className="overflow-x-auto rounded-xl border border-line bg-navy">
        <table className="w-full min-w-[640px] text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs text-faint">
              <th className="px-4 py-2.5 font-medium">Market</th>
              <th className="px-4 py-2.5 text-right font-medium">Deposit APY</th>
              <th className="px-4 py-2.5 text-right font-medium">Borrow APY</th>
              <th className="px-4 py-2.5 text-right font-medium">Used</th>
              <th className="px-4 py-2.5 text-right font-medium">Collateral</th>
              <th className="px-4 py-2.5 text-right font-medium">Size</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {markets.map((market) => (
              <tr key={market.symbol} className="transition-colors hover:bg-navy-light">
                <td className="px-4 py-2.5">
                  <span className="font-medium text-bone">{market.symbol}</span>
                  {!market.borrowEnabled && (
                    <span className="ml-2 rounded-pill border border-line px-1.5 py-0.5 text-[11px] text-faint">
                      borrowing off
                    </span>
                  )}
                </td>
                <td className="num px-4 py-2.5 text-right text-bone-dim">
                  {market.supplyApyPct.toFixed(2)}%
                </td>
                <td className="num px-4 py-2.5 text-right text-bone-dim">
                  {market.borrowApyPct.toFixed(2)}%
                </td>
                <td className="num px-4 py-2.5 text-right text-mute">
                  {(market.utilization * 100).toFixed(0)}%
                </td>
                <td className="num px-4 py-2.5 text-right text-mute">
                  {market.collateralFactor > 0
                    ? `${(market.collateralFactor * 100).toFixed(0)}%`
                    : '—'}
                </td>
                <td className="num px-4 py-2.5 text-right text-mute">
                  {money(market.totalSuppliedUsd, { compact: true })}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/*
       * What the collateral column and a liquidation actually mean, in one
       * place, read from the protocol's own config rather than described in the
       * general terms every Compound fork shares. Omitted entirely when the
       * config row failed to read — a plausible-sounding 50% and 8% borrowed
       * from Aave would be worse than silence.
       */}
      <p className="text-xs leading-relaxed text-faint">
        <span className="text-mute">Collateral</span> is how much of a deposit&rsquo;s value can be
        borrowed against; the rest is the buffer that absorbs a price fall.
        {terms && (
          <>
            {' '}
            Past that buffer, anyone may repay up to{' '}
            <span className="num text-mute">{terms.closeFactorPct.toFixed(0)}%</span> of an
            account&rsquo;s debt in a single liquidation and take collateral worth{' '}
            <span className="num text-mute">{terms.incentivePct.toFixed(0)}%</span> more than they
            repaid — so a liquidation is partial, repeatable, and paid for out of the collateral.
          </>
        )}
      </p>
    </section>
  );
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
        Adds an XPR Network account name to watch. Read-only — Hawkfolio never asks for a private
        key, and cannot borrow, repay or claim on your behalf.
      </TooltipContent>
    </Tooltip>
  );
}

function NoXprAccounts() {
  return (
    <div className="animate-fade-in rounded-xl border border-dashed border-line bg-navy/60 px-5 py-10 text-center">
      <p className="text-sm text-bone">No XPR Network accounts connected.</p>
      <p className="mx-auto mt-2 max-w-md text-sm text-mute">
        Add an XPR account name on the wallets page and this view fills in — what is staked and
        whether it is actually earning, then deposits, debts and how much room is left before
        liquidation.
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

function NoLoanPositions() {
  return (
    <div className="animate-fade-in rounded-xl border border-dashed border-line bg-navy/60 px-5 py-8 text-center">
      <p className="text-sm text-bone">Nothing deposited or borrowed on Proton Loan.</p>
      <p className="mx-auto mt-2 max-w-lg text-sm text-mute">
        Your XPR accounts are connected and were read successfully — they just have no lending
        position. The market table below is what is on offer.
      </p>
    </div>
  );
}

/* ------------------------------------------------------------ provenance --- */

/**
 * Where the numbers came from.
 *
 * The two-prices disclosure is the important part. One token quoted two ways
 * inside one page looks like a bug unless you say why there are two.
 */
function Provenance({ overview }: { overview: XprDefiOverview }) {
  return (
    <p className="animate-fade-in text-xs leading-relaxed text-faint">
      Staking is read from the <span className="num">eosio</span> system tables —{' '}
      <span className="num">votersxpr</span> for stake and accrued rewards,{' '}
      <span className="num">voters</span> for producer votes,{' '}
      <span className="num">refundsxpr</span> for anything mid-unstake — and priced with
      Hawkfolio&rsquo;s own XPR quote
      {overview.xprPriceUsd !== null && (
        <>
          {' '}
          of <span className="num">${overview.xprPriceUsd.toFixed(6)}</span>
        </>
      )}
      , so those figures agree with the dashboard. The staking yield shown on each account is
      measured rather than quoted: rewards the chain actually credited, over the stake that earned
      them, over the days it took.
      <br />
      <br />
      Lending positions come from the <span className="num">lending.loan</span> contract — shares,
      borrow snapshots and reward indices — accrued forward to the moment you loaded this page, so
      the debt shown includes interest the chain has not written down yet. Those USD figures use{' '}
      {overview.priceSource} instead: the oracle is what decides liquidation, so it is the only
      price a health factor can honestly be built on. Expect a cent or two of disagreement with the
      staking figures above.
      <br />
      <br />
      LOAN itself is not listed on any exchange this app can ask, so it is priced from the chain
      instead: the <span className="num">{overview.loanPrice.pool}</span> pool on Metal X, whose two
      reserves give a mid of{' '}
      {overview.loanPrice.xprPerLoan !== null ? (
        <>
          <span className="num">{overview.loanPrice.xprPerLoan.toFixed(8)}</span> XPR per LOAN
        </>
      ) : (
        'nothing usable right now'
      )}
      .{' '}
      {overview.loanTokenPriced
        ? 'That ratio is then converted with the same XPR quote as the staking figures above, so unclaimed rewards agree with the dashboard rather than with the oracle. The pool is checked for depth first, and a position too large to sell into it is left unvalued instead of marked at a price it could not get.'
        : 'Until that changes, LOAN rewards are counted but not valued. A dollar figure here would be invented, and this app would rather show you the quantity and admit it cannot price it.'}
      {overview.loanPrice.reason && (
        <>
          {' '}
          <span className="text-mute">{overview.loanPrice.reason}</span>
        </>
      )}
    </p>
  );
}
