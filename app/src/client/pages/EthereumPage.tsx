/**
 * Ethereum DeFi — Aave v3 supply and borrow positions.
 *
 * This is the only page in Hawkfolio whose central number can precede someone
 * losing money involuntarily, and the whole layout follows from that.
 *
 *  - **The health factor leads, and it is never a verdict.** Its labels describe
 *    a measured distance and nothing more — see `healthFactor.ts`, where the
 *    wording and the arithmetic live together and are tested. No "safe", no "at
 *    risk", no advice to act.
 *  - **The read time is always visible, not on hover.** These figures come from
 *    two keyless RPC endpoints on a client cache. A health factor that is four
 *    minutes old looks identical to a live one, so the page says which it is
 *    before showing the number rather than after.
 *  - **Collateral and debt face each other rather than being summed.** The net
 *    figure — the one that most resembles a balance — is deliberately the
 *    quietest of the three.
 *  - **USD here is Aave's oracle, not Hawkfolio's price feed**, because the
 *    oracle is what decides liquidation. That means this page and the dashboard
 *    total disagree slightly, on purpose, and the provenance note says so. Same
 *    choice, same reasoning as `/defi/xpr`.
 *
 * Read live on every fetch; nothing here is stored.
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
  Gauge,
  Layers,
  RefreshCw,
  Wallet,
} from 'lucide-react';
import Page from '@/client/components/Page';
import { DefiGrowthPanel } from '@/client/components/defi/DefiGrowthPanel';
import { IconButton } from '@/client/components/ui/IconButton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/client/components/ui/Tooltip';
import { formatAgo, formatQuantity } from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import {
  HEALTH_BAND_LABEL,
  HEALTH_BAND_TONE,
  collateralDropToLiquidationPct,
  healthBand,
  liquidationUsedPct,
} from '@/client/lib/healthFactor';
import { cn } from '@/client/lib/utils';
import { LEDGER_DISCLAIMER_SHORT } from '@/shared/ledger';
import type { AaveWalletPosition, EthereumDefiOverview } from '@/shared/portfolio';

const AAVE_APP = 'https://app.aave.com/';

/** Supply green, debt red. Same grammar as gains and losses everywhere else. */
const SUPPLY_TONE = 'var(--color-gain)';
const BORROW_TONE = 'var(--color-loss)';

export default function EthereumPage() {
  const queryClient = useQueryClient();

  const { data, isLoading, isFetching, error } = useQuery({
    ...modelenceQuery<EthereumDefiOverview>('portfolio.getEthereumDefi', {}),
    // The tightest staleness in the app, matching `/defi/xpr`. Interest accrues
    // every block and the health factor moves with the oracle, so this view
    // genuinely does go stale rather than merely looking like it might.
    staleTime: 20_000,
    refetchInterval: 45_000,
  });

  const positions = data?.positions ?? [];
  const active = positions.filter((position) => position.reserves.length > 0);

  const totals = useMemo(() => {
    let collateral = 0;
    let debt = 0;
    let available = 0;
    for (const position of active) {
      collateral += position.collateralUsd;
      debt += position.debtUsd;
      available += position.availableBorrowsUsd;
    }
    return { collateral, debt, available, net: collateral - debt };
  }, [active]);

  return (
    <Page seo={{ title: 'Ethereum DeFi' }}>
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
              <h1 className="text-2xl font-bold text-bone sm:text-[28px]">Ethereum DeFi</h1>
              <p className="mt-1 max-w-2xl text-sm text-mute">
                What each connected Ethereum address has supplied to and borrowed from Aave v3 —
                read from the pool itself, reserve by reserve, with the distance to liquidation
                stated rather than implied.
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <ConnectWallet />
              <div className="flex items-center gap-2 text-xs text-faint">
                {/*
                 * Not hidden on small screens, unlike the equivalent on the
                 * other DeFi pages. Everywhere else the read time is context;
                 * here it is part of the number's meaning.
                 */}
                <span>read {formatAgo(data?.readAt ?? null)}</span>
                <IconButton
                  aria-label="Read again"
                  variant="ghost"
                  size="sm"
                  disabled={isFetching}
                  onClick={() =>
                    queryClient.invalidateQueries({
                      queryKey: createQueryKey('portfolio.getEthereumDefi', {}),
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

        {!isLoading && positions.length === 0 && <NoEthereumWallets />}

        {data && positions.length > 0 && (
          /* Anchor for the overview's Aave liquidation rows. */
          <div id="aave-lending" className="flex scroll-mt-20 flex-col gap-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="flex items-center gap-2 text-base font-semibold text-bone">
                <Layers className="size-4 text-mute" aria-hidden="true" />
                Aave v3
              </h2>
              <a
                href={AAVE_APP}
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex items-center gap-1 text-xs text-mute transition-colors hover:text-gold"
              >
                app.aave.com
                <ExternalLink className="size-3" aria-hidden="true" />
              </a>
            </div>

            <HowItWorks />

            {active.length === 0 && <NoAavePositions addresses={positions.length} />}

            {active.length > 0 && (
              <>
                <Summary totals={totals} overview={data} multi={active.length > 1} />

                <div className="flex flex-col gap-3">
                  {active.map((position, index) => (
                    <PositionCard
                      key={position.walletId}
                      position={position}
                      index={index}
                      multi={active.length > 1}
                    />
                  ))}
                </div>

                {/*
                  After the position cards. Those state the current balances; this
                  states whether the net position is growing, per reserve — which
                  on a lending market is the only way to tell supply interest from
                  the token's own price move.
                */}
                <DefiGrowthPanel
                  history={data.history}
                  animationDelay="200ms"
                  pending={
                    <>
                      Aave answers questions about the current block only and the public RPC
                      won&rsquo;t serve historical state, so there is no way to reconstruct last week
                      after the fact — the series can only begin the first time it is written down.
                    </>
                  }
                />
              </>
            )}

            {positions.some((position) => position.error) && (
              <div className="animate-fade-in flex flex-col gap-2">
                {positions
                  .filter((position) => position.error)
                  .map((position) => (
                    <p
                      key={position.walletId}
                      className="rounded-lg border border-loss-deep bg-loss/10 px-4 py-3 text-sm text-loss"
                    >
                      <span className="font-semibold">{position.label}</span> — {position.error}
                    </p>
                  ))}
              </div>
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
      title: 'Supply and it earns',
      body: 'Your tokens join a pool borrowers draw from, and their interest is your yield. Aave holds them, which is why they vanish from a plain balance read and need this page at all.',
    },
    {
      icon: ArrowDownLeft,
      title: 'Supplies back loans',
      body: 'Each reserve has a loan-to-value ceiling. Supply $100 of ETH at 80% and you can borrow $80 against it, while the ETH keeps earning. The borrowed tokens land in your wallet — the obligation to return them does not.',
    },
    {
      icon: AlertTriangle,
      title: 'Prices move, you do not',
      body: 'If your collateral falls or your debt grows past the liquidation threshold, anyone may repay part of the loan and take collateral at a discount. The health factor below is how far that is from here.',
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
  collateral: number;
  debt: number;
  available: number;
  net: number;
}

function Summary({
  totals,
  overview,
  multi,
}: {
  totals: Totals;
  overview: EthereumDefiOverview;
  multi: boolean;
}) {
  const money = useMoney();
  return (
    <section
      className="animate-rise flex flex-col gap-5 rounded-xl border border-line bg-navy p-5 sm:p-6"
      style={{ animationDelay: '120ms' }}
    >
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        <Figure
          label="Supplied"
          value={money(totals.collateral)}
          note="Earning, and counted as collateral"
          tone={SUPPLY_TONE}
        />
        <Figure
          label="Borrowed"
          value={money(totals.debt)}
          note="Principal plus interest, to this block"
          tone={totals.debt > 0 ? BORROW_TONE : undefined}
        />
        <Figure
          label="Net"
          value={money(totals.net)}
          note="Supplies less debt — what unwinding would leave"
        />
        <Figure
          label="Still borrowable"
          value={money(totals.available)}
          note="What Aave would lend against this collateral today"
        />
      </div>

      {/*
       * No aggregate health factor, deliberately, and this is the one place this
       * page diverges from `/defi/xpr`. Averaging health factors across
       * addresses would produce a figure that describes no account that can
       * actually be liquidated: two addresses are liquidated separately, and a
       * comfortable one cannot rescue a thin one. The per-address cards carry
       * the only version of this number that means anything.
       */}
      {multi && (
        <p className="rounded-lg border border-line bg-navy-light px-3.5 py-2.5 text-xs leading-relaxed text-mute">
          <span className="font-semibold text-bone-dim">Totalled, not merged.</span> These figures
          add up your addresses, but each one is liquidated on its own — a wide margin on one cannot
          protect a narrow margin on another. That is why there is no combined health factor here
          and one per address below.
        </p>
      )}

      {overview.countedInNetWorth ? (
        <p className="rounded-lg border border-line bg-navy-light px-3.5 py-2.5 text-xs leading-relaxed text-mute">
          <span className="font-semibold text-bone-dim">In your net worth.</span> Supplies count as
          assets and borrowings subtract from the total, read in the same sync so the collateral and
          the loan it backs can never be a step out of date with each other. Nothing is counted
          twice: supplied tokens are held by the Aave pool rather than by your address, so they
          appear in no wallet balance — while borrowed tokens are already in your balance, and what
          the sweep cannot see is the obligation to give them back.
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

/* -------------------------------------------------------------- position --- */

function PositionCard({
  position,
  index,
  multi,
}: {
  position: AaveWalletPosition;
  index: number;
  multi: boolean;
}) {
  const money = useMoney();
  const band = healthBand(position.healthFactor);
  const tone = HEALTH_BAND_TONE[band];

  return (
    <section
      className="animate-tile-in overflow-hidden rounded-xl border border-line bg-navy"
      style={{ animationDelay: `${180 + index * 60}ms` }}
    >
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-3.5">
        <div className="flex items-center gap-2.5">
          <span className="flex size-8 items-center justify-center rounded-lg border border-line-bright text-mute">
            <Layers className="size-4" aria-hidden="true" />
          </span>
          <div>
            <p className="text-sm font-semibold text-bone">{position.label}</p>
            {multi && (
              <p className="num text-xs text-faint">
                {position.address.slice(0, 6)}…{position.address.slice(-4)}
              </p>
            )}
          </div>
        </div>
        <div className="text-right">
          <p className="text-xs text-faint">Health factor</p>
          <p className="num text-sm font-semibold" style={{ color: tone }}>
            {position.healthFactor === null ? '—' : position.healthFactor.toFixed(2)}
            <span className="ml-1.5 text-xs font-normal" style={{ color: tone }}>
              {HEALTH_BAND_LABEL[band]}
            </span>
          </p>
        </div>
      </header>

      <div className="grid gap-px bg-line sm:grid-cols-3">
        <Stat label="Supplied" value={money(position.collateralUsd)} tone={SUPPLY_TONE} />
        <Stat
          label="Borrowed"
          value={money(position.debtUsd)}
          tone={position.debtUsd > 0 ? BORROW_TONE : undefined}
        />
        <Stat label="Net" value={money(position.collateralUsd - position.debtUsd)} />
      </div>

      {position.healthFactor !== null && (
        <LiquidationGauge
          healthFactor={position.healthFactor}
          liquidationThresholdPct={position.liquidationThresholdPct}
          ltvPct={position.ltvPct}
        />
      )}

      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs text-faint">
              <th className="px-5 py-2.5 font-medium">Reserve</th>
              <th className="px-5 py-2.5 text-right font-medium">Supplied</th>
              <th className="px-5 py-2.5 text-right font-medium">Borrowed</th>
              <th className="px-5 py-2.5 text-right font-medium">Oracle price</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {position.reserves.map((reserve) => (
              <tr key={reserve.reserve} className="transition-colors hover:bg-navy-light">
                <td className="px-5 py-2.5">
                  <span className="font-medium text-bone">{reserve.symbol}</span>
                  {reserve.supplied > 0 && !reserve.usedAsCollateral && (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <span className="ml-2 cursor-help rounded-pill border border-line px-1.5 py-0.5 text-[11px] text-faint">
                            not collateral
                          </span>
                        }
                      />
                      <TooltipContent className="max-w-xs">
                        Supplied and earning, but switched off as collateral in Aave — so it adds
                        nothing to your borrowing power and nothing to the health factor above.
                      </TooltipContent>
                    </Tooltip>
                  )}
                  {!reserve.hasOwnFeed && (
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <span className="ml-2 cursor-help rounded-pill border border-line px-1.5 py-0.5 text-[11px] text-faint">
                            no feed
                          </span>
                        }
                      />
                      <TooltipContent className="max-w-xs">
                        Hawkfolio has no price feed of its own for this token. The quantity is real
                        and Aave&rsquo;s oracle values it here, but your dashboard total counts it
                        without a dollar value.
                      </TooltipContent>
                    </Tooltip>
                  )}
                </td>
                <td className="px-5 py-2.5 text-right">
                  <Amount
                    quantity={reserve.supplied}
                    usd={reserve.suppliedUsd}
                    symbol={reserve.symbol}
                    tone={SUPPLY_TONE}
                  />
                </td>
                <td className="px-5 py-2.5 text-right">
                  <Amount
                    quantity={reserve.debt}
                    usd={reserve.debtUsd}
                    symbol={reserve.symbol}
                    tone={BORROW_TONE}
                  />
                </td>
                <td className="num px-5 py-2.5 text-right text-mute">
                  {reserve.priceUsd === null ? '—' : money(reserve.priceUsd)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {position.unknownReserves > 0 && (
        <p className="border-t border-line px-5 py-3 text-xs leading-relaxed text-faint">
          {position.unknownReserves === 1
            ? 'One further reserve in this position could not be read or named'
            : `${position.unknownReserves} further reserves in this position could not be read or named`}
          , so it is missing from the rows above. The supplied and borrowed totals at the top come
          from Aave&rsquo;s own aggregate and still include it.
        </p>
      )}
    </section>
  );
}

/** A quantity with its oracle value under it. Quantity leads — it is the exact one. */
function Amount({
  quantity,
  usd,
  symbol,
  tone,
}: {
  quantity: number;
  usd: number | null;
  symbol: string;
  tone: string;
}) {
  const money = useMoney();
  if (quantity <= 0) return <span className="text-faint">—</span>;
  return (
    <>
      <span className="num font-medium" style={{ color: tone }}>
        {formatQuantity(quantity)} {symbol}
      </span>
      {usd !== null && <span className="num block text-xs text-faint">{money(usd)}</span>}
    </>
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
 * The distance to liquidation, twice: as a bar and as a sentence.
 *
 * The bar is what anyone reads at a glance; the fall-in-collateral figure is the
 * form the number is actually usable in, because nobody holds an intuition for
 * what a health factor of 1.4 permits. Both are descriptions. Neither suggests
 * an action, and the caption says what the figure assumes rather than pretending
 * it assumes nothing.
 */
function LiquidationGauge({
  healthFactor,
  liquidationThresholdPct,
  ltvPct,
}: {
  healthFactor: number;
  liquidationThresholdPct: number;
  ltvPct: number;
}) {
  const band = healthBand(healthFactor);
  const tone = HEALTH_BAND_TONE[band];
  const used = liquidationUsedPct(healthFactor) ?? 100;
  const drop = collateralDropToLiquidationPct(healthFactor);

  return (
    <div className="border-t border-line px-5 py-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="flex items-center gap-1.5 text-xs text-faint">
          <Gauge className="size-3.5" aria-hidden="true" />
          Debt against the liquidation threshold
        </p>
        <p className="num text-xs font-semibold" style={{ color: tone }}>
          {used.toFixed(1)}%
        </p>
      </div>
      <div className="mt-2 h-2 overflow-hidden rounded-pill bg-navy-lift">
        <div
          className="animate-bar-grow h-full origin-left rounded-pill"
          style={{ width: `${Math.max(used, 1)}%`, backgroundColor: tone }}
        />
      </div>
      <p className="mt-2 text-xs leading-relaxed text-faint">
        {drop === null ? (
          <>
            The debt has reached the liquidation threshold, which sits at{' '}
            <span className="num">{liquidationThresholdPct.toFixed(1)}%</span> of collateral value.
            At this point part of the loan can be repaid by anyone in exchange for collateral at a
            discount.
          </>
        ) : (
          <>
            Liquidation becomes possible once the debt reaches{' '}
            <span className="num">{liquidationThresholdPct.toFixed(1)}%</span> of collateral value —
            from here, a fall of <span className="num font-semibold text-bone-dim">
              {drop.toFixed(1)}%
            </span>{' '}
            in the collateral&rsquo;s value would get there, if the debt&rsquo;s value held still.
            Borrowing is allowed up to <span className="num">{ltvPct.toFixed(1)}%</span>, which is
            why the two figures differ.
          </>
        )}
      </p>
    </div>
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
            Add address
          </Link>
        }
      />
      <TooltipContent className="max-w-xs">
        Adds an Ethereum address to watch. Read-only — Hawkfolio never asks for a private key, and
        cannot supply, borrow or repay on your behalf.
      </TooltipContent>
    </Tooltip>
  );
}

function NoEthereumWallets() {
  return (
    <div className="animate-fade-in rounded-xl border border-dashed border-line bg-navy/60 px-5 py-10 text-center">
      <p className="text-sm text-bone">No Ethereum addresses connected.</p>
      <p className="mx-auto mt-2 max-w-md text-sm text-mute">
        Add an address on the wallets page and this view fills in — what you have supplied to Aave,
        what you have borrowed against it, and how far the two are from each other.
      </p>
      <Link
        to="/wallets"
        className="mt-5 inline-flex items-center gap-1.5 rounded-md bg-gold px-4 py-2 text-sm font-semibold text-navy-deep transition-colors hover:bg-gold-glow"
      >
        Add an address
        <ArrowUpRight className="size-4" aria-hidden="true" />
      </Link>
    </div>
  );
}

function NoAavePositions({ addresses }: { addresses: number }) {
  return (
    <div className="animate-fade-in rounded-xl border border-dashed border-line bg-navy/60 px-5 py-8 text-center">
      <p className="text-sm text-bone">Nothing supplied to or borrowed from Aave v3.</p>
      <p className="mx-auto mt-2 max-w-lg text-sm text-mute">
        {addresses === 1 ? 'Your address is' : `All ${addresses} of your addresses are`} connected
        and were read successfully — Aave&rsquo;s own record simply shows no position on{' '}
        {addresses === 1 ? 'it' : 'them'}. Your ETH and token balances are unaffected and appear on
        the dashboard as usual.
      </p>
    </div>
  );
}

/* ------------------------------------------------------------ provenance --- */

/**
 * Where the numbers came from, and the two disclosures that matter.
 *
 * The two-prices note is here for the same reason `/defi/xpr` carries one: one
 * token quoted two ways across two pages looks like a bug unless the reason is
 * stated. The disclaimer is the standing informational-only text, in its short
 * form — this page is the strongest case for it anywhere in the app, because a
 * liquidation distance is exactly the sort of figure someone might act on.
 */
function Provenance({ overview }: { overview: EthereumDefiOverview }) {
  return (
    <div className="animate-fade-in flex flex-col gap-3 text-xs leading-relaxed text-faint">
      <p>
        Positions are read straight from Aave v3 by <span className="num">eth_call</span>. The pool,
        its data provider, its oracle and the full reserve list are all resolved from Aave&rsquo;s{' '}
        <span className="num">PoolAddressesProvider</span> at runtime rather than written down here,
        so a reserve added by governance appears without a code change. Which reserves you are in
        comes from your own configuration bitmap on the pool, which is also why an address with no
        Aave history costs a single call.
      </p>
      <p>
        USD figures on this page use {overview.priceSource}, not Hawkfolio&rsquo;s price feed: the
        oracle is what decides liquidation, so it is the only price a health factor can honestly be
        built on. Your dashboard total values the same positions with Hawkfolio&rsquo;s own quotes,
        so expect a small disagreement between the two. Quantities are exact either way. Borrowed
        amounts include interest accrued to the block that answered, including the portion Aave has
        not written down yet.
      </p>
      <p className="text-faint">{LEDGER_DISCLAIMER_SHORT}</p>
    </div>
  );
}
