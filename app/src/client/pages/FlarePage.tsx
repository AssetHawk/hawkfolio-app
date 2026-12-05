/**
 * Flare: FLR staking and delegation, plus FXRP put to work.
 *
 * The rest of Hawkfolio answers "what is this worth". This page answers "is it
 * working" — because on Flare the same FLR earns rewards or earns nothing
 * depending entirely on what you did with it, and the balance sheet looks
 * identical either way. So idle FLR is called out rather than just counted, and
 * every number is labelled with what actually produced it. FXRP gets the same
 * treatment: loose in the wallet earns nothing, in a vault it compounds.
 *
 * Read live off chain on each fetch. Nothing here is stored or estimated; where
 * the chain won't say (FTSO reward *amounts*, which sit behind Merkle proofs)
 * the page says so instead of filling the gap.
 */

import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createQueryKey, modelenceQuery } from '@modelence/react-query';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  ChevronLeft,
  Coins,
  ExternalLink,
  Gift,
  Lock,
  RefreshCw,
  Server,
  Shield,
  Sprout,
  Users,
  Wallet,
  Waves,
} from 'lucide-react';
import Page from '@/client/components/Page';
import FlareLiquiditySection from '@/client/components/defi/FlareLiquiditySection';
import KineticSection from '@/client/components/defi/KineticSection';
import { FootprintRing, type RingSegment } from '@/client/components/portfolio/FootprintRing';
import { IconButton } from '@/client/components/ui/IconButton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/client/components/ui/Tooltip';
import { AT_WORK_CLASS, isAtWork, useClaimPulse } from '@/client/lib/atWork';
import { deltaClass, formatAgo, formatPct, formatQuantity } from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import { cn } from '@/client/lib/utils';
import {
  countKineticMarkets,
  kineticNetUsd,
  splitFlareHoldings,
  totalFlrHeld,
  totalFxrpHeld,
  type FAssetPoolPosition,
  type FlareDelegate,
  type FlareGrowth,
  type FlareHistory,
  type FlareHoldingKey,
  type FlareStakingOverview,
  type FlareStakingPosition,
  type FxrpVaultPosition,
} from '@/shared/portfolio';

/** Where a user actually goes to claim. Flare's own first-party interface. */
const FLARE_PORTAL = 'https://portal.flare.network/';

/**
 * Every form FLR can be held in, in the order they appear in the bar.
 *
 * These seven are exhaustive and disjoint, which is the whole point: they sum
 * to every FLR these addresses own, each counted once, and that sum is the same
 * one net worth arrives at from the holdings table. The trap the split exists
 * to avoid is `delegated` — delegating moves no tokens, it points vote power at
 * a provider, so it is a *view of* the wrapped balance rather than a balance of
 * its own. `wrappedIdle` is the rest of that same balance.
 *
 * Colours come from the asset-class hues rather than the gold accent on
 * purpose: gold means "interactive" everywhere else in this app, and a bar
 * segment is not a button. They run earning → idle, so a healthy wallet reads
 * left-weighted at a glance.
 *
 * `earning: null` means the chain does not say. rFLR is WNat held in an RNat
 * account, and whether that account delegates is not something this page reads
 * — so it is left out of the earning ratio rather than guessed at in either
 * direction.
 */
const FORMS: {
  key: FormKey;
  label: string;
  color: string;
  earning: boolean | null;
  /** Listed in the breakdown even at zero — for the five where zero is news. */
  always?: boolean;
  hint?: string;
}[] = [
  { key: 'delegated', label: 'Delegated', color: '#35BFA4', earning: true, always: true },
  { key: 'validator', label: 'Validator stake', color: '#8FB4E8', earning: true, always: true },
  { key: 'liquid', label: 'Liquid staked', color: '#BE8CF2', earning: true, always: true },
  {
    key: 'pool',
    label: 'FAsset collateral',
    color: '#A8748C',
    earning: true,
    hint: 'FLR posted to an FAsset agent collateral pool. Still yours and counted in the total, but locked behind somebody else\u2019s minted FXRP — it cannot be delegated, moved or unwrapped while it sits there. It earns minting fees instead.',
  },
  {
    key: 'rnat',
    label: 'rFLR in RNat',
    color: '#B08968',
    earning: null,
    hint: 'RNat programme rewards, already distributed into your RNat account and counted in the total. Whether that account delegates its vote power is not something this page reads, so it is left out of the earning percentage rather than guessed at.',
  },
  {
    key: 'wrappedIdle',
    label: 'Wrapped, not delegated',
    color: '#8A93A8',
    earning: false,
    always: true,
  },
  { key: 'native', label: 'Unwrapped FLR', color: '#7E7457', earning: false, always: true },
];

/**
 * Aliased to the shared union rather than re-derived from `FORMS`, so that
 * adding a form here without adding it to the shared list is a type error. The
 * keys have to stay in lockstep with the history recorder — a bar and a chart
 * that disagree about what "delegated" means is a bug nobody would spot.
 */
type FormKey = FlareHoldingKey;

/**
 * FXRP gets the page's own neutral rather than a chart hue: it is the only
 * segment that isn't FLR at all, so standing outside the palette is the point.
 */
const FXRP_TONE = '#D5CDB8';

/**
 * Lending's slice. A cool slate-blue, kept clear of all seven FLR form colours
 * and of FXRP's bone, so the one segment on this ring that isn't FLR or FXRP
 * doesn't read as a variation of either.
 */
const KINETIC_TONE = '#4F8AA8';

export default function FlarePage() {
  const queryClient = useQueryClient();

  const { data, isLoading, isFetching, error } = useQuery({
    ...modelenceQuery<FlareStakingOverview>('portfolio.getFlareStaking', {}),
    // Rewards accrue continuously and a delegation can change at any moment, so
    // this view goes stale fast — but every refresh is a fistful of RPC calls,
    // so a minute is the compromise rather than something tighter.
    staleTime: 30_000,
    refetchInterval: 60_000,
  });

  const kinetic = data?.kinetic ?? null;

  const positions = data?.positions ?? [];

  /**
   * Every FLR these addresses hold, in seven disjoint forms.
   *
   * `flr` is the whole of it — the figure the page leads with, and the same
   * quantity the dashboard counts for these wallets. Nothing here is left out
   * as "not really a balance": collateral you cannot withdraw today is still
   * yours, and rFLR sitting in an RNat account is still yours.
   */
  const totals = useMemo(() => {
    const byForm = Object.fromEntries(FORMS.map((f) => [f.key, 0])) as Record<FormKey, number>;
    let stakingUnclaimed = 0;
    let unclaimedEpochs = 0;
    let legacyEpochs = 0;

    for (const position of positions) {
      const split = splitFlareHoldings(position);
      for (const form of FORMS) byForm[form.key] += split[form.key];
      stakingUnclaimed += position.stakingRewardsUnclaimed;
      unclaimedEpochs += position.unclaimedEpochs;
      legacyEpochs += position.legacyUnclaimedEpochs;
    }

    const sum = (match: boolean | null) =>
      FORMS.filter((f) => f.earning === match).reduce((total, f) => total + byForm[f.key], 0);

    const flr = FORMS.reduce((total, form) => total + byForm[form.key], 0);
    const earning = sum(true);
    const idle = sum(false);
    // Ratio over what the chain will actually classify, not over the total.
    // rFLR is the exception (see `FORMS`), and quietly counting it as idle
    // would invent a problem the user may not have.
    const classified = earning + idle;

    return {
      byForm,
      flr,
      earning,
      idle,
      unclassified: sum(null),
      earningPct: classified > 0 ? (earning / classified) * 100 : null,
      stakingUnclaimed,
      unclaimedEpochs,
      legacyEpochs,
    };
  }, [positions]);

  /**
   * FXRP, flattened across addresses.
   *
   * Kept out of `totals` because it is a different asset in a different unit —
   * folding FXRP into an FLR figure would produce a number that means nothing.
   *
   * Three places, not two: loose, vaulted, and minting fees accrued inside the
   * collateral pools. The fees belong in the total because they are already in
   * the pool to this address's credit and leave with the position — the pools
   * section below is where they are broken out.
   */
  const fxrp = useMemo(() => {
    const rows: { position: FlareStakingPosition; vault: FxrpVaultPosition }[] = [];
    let loose = 0;
    let vaulted = 0;
    let fees = 0;

    for (const position of positions) {
      loose += position.fxrp;
      for (const vault of position.fxrpVaults) {
        vaulted += vault.fxrp;
        rows.push({ position, vault });
      }
      for (const pool of position.fassetPools) fees += pool.feesEarned - pool.feeDebt;
    }

    fees = Math.max(0, fees);
    const total = loose + vaulted + fees;
    return {
      rows: rows.sort((a, b) => b.vault.fxrp - a.vault.fxrp),
      loose,
      vaulted,
      fees,
      total,
      workingPct: total > 0 ? (vaulted / total) * 100 : null,
    };
  }, [positions]);

  /**
   * FAsset collateral pools, flattened across addresses.
   *
   * Counted in `totals` as its own form, and broken out again here. The FLR in
   * a pool is collateral behind somebody's minted FXRP — still owned, but not
   * FLR this address can delegate, move or unwrap while it sits there, which is
   * why it gets a form of its own rather than being lumped in with the wrapped
   * balance. `fees` is gross; the net figure after fee debt is what the FXRP
   * total uses, and this section shows both.
   */
  const pools = useMemo(() => {
    const rows: { position: FlareStakingPosition; pool: FAssetPoolPosition }[] = [];
    let flr = 0;
    let fees = 0;
    let locked = 0;
    let debt = 0;

    for (const position of positions) {
      for (const pool of position.fassetPools) {
        flr += pool.flr;
        fees += pool.feesEarned;
        locked += Math.max(0, pool.tokens - pool.transferable);
        debt += pool.feeDebt;
        rows.push({ position, pool });
      }
    }

    return {
      rows: rows.sort((a, b) => b.pool.flr - a.pool.flr),
      flr,
      fees,
      locked,
      debt,
      feeAsset: rows[0]?.pool.feeAsset ?? 'FXRP',
    };
  }, [positions]);

  const price = data?.flrPriceUsd ?? null;
  const usd = (amount: number) => (price === null ? null : amount * price);
  // FXRP on the XRP reference price — the same one the FXRP section uses, so a
  // card and the section above it can never quote two different figures.
  const xrpPrice = data?.xrpPriceUsd ?? null;
  const fxrpUsd = (amount: number) => (xrpPrice === null ? null : amount * xrpPrice);

  /**
   * The whole Flare footprint on one axis.
   *
   * The stacked bar in the summary already tells the seven-way FLR story better
   * than a ring could — ordered parts of one quantity is a bar's job. What no
   * chart on this page can do yet is put FLR next to FXRP, because they are
   * different assets in different units and neither quantity is comparable to
   * the other. Dollars are the only axis where they are, and the result is
   * routinely a surprise: a small FXRP balance can outweigh a six-figure pile
   * of FLR.
   */
  const allocation = useMemo(() => {
    const flrPrice = data?.flrPriceUsd ?? null;
    const xrpPrice = data?.xrpPriceUsd ?? null;

    // A ring is a comparison, so a missing price isn't a missing slice — it
    // would silently re-weight every other slice. Rather than draw a ring that
    // is quietly wrong, don't draw one.
    if (flrPrice === null) return null;
    if (fxrp.total > 0 && xrpPrice === null) return null;
    const segments: RingSegment[] = FORMS.map((form) => ({
      key: form.key,
      label: form.label,
      sublabel: `${formatQuantity(totals.byForm[form.key])} FLR`,
      value: totals.byForm[form.key] * flrPrice,
      tone: form.color,
      // Only the forms measured as earning swell; `rnat`'s unknown state stays
      // still, exactly as it stays out of the earning percentage.
      atWork: isAtWork(form.earning),
    }));

    // Loose, vaulted and accrued FXRP are one segment: the FXRP section
    // directly below already splits them, and repeating that split here would
    // spend slices re-answering a question the page has answered.
    if (fxrp.total > 0 && xrpPrice !== null) {
      segments.push({
        key: 'fxrp',
        label: 'FXRP',
        sublabel: `${formatQuantity(fxrp.total)} FXRP`,
        value: fxrp.total * xrpPrice,
        tone: FXRP_TONE,
        // No swell, deliberately: this one segment merges vaulted FXRP (earning)
        // with loose FXRP (not), so a glow over the whole arc would claim more
        // than the arc knows. The FXRP section below draws the split properly.
      });
    }

    // Kinetic is one segment worth supplied less borrowed, because a borrow is
    // spent back into the wallet and the swept balance already counts it there.
    // Netting is the only way to avoid saying the same dollar twice.
    const kineticUsd = kineticNetUsd(kinetic);
    if (kineticUsd > 0) {
      const markets = countKineticMarkets(kinetic);
      segments.push({
        key: 'kinetic',
        label: 'Lent on Kinetic',
        sublabel: `${markets} market${markets === 1 ? '' : 's'}`,
        value: kineticUsd,
        tone: KINETIC_TONE,
        atWork: true,
      });
    }

    const priced = segments.filter((segment) => segment.value > 0);
    const total = priced.reduce((sum, segment) => sum + segment.value, 0);
    // One slice is a circle, and a circle divided into one part is a statement
    // the summary already made. Two is the minimum for a comparison to exist.
    return priced.length > 1 ? { segments: priced, total } : null;
  }, [data, totals, fxrp, kinetic]);

  return (
    <Page seo={{ title: 'Flare DeFi' }}>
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
              <h1 className="text-2xl font-bold text-bone sm:text-[28px]">Flare DeFi</h1>
              <p className="mt-1 max-w-2xl text-sm text-mute">
                What every connected Flare address is doing with its FLR and FXRP — wrapped,
                delegated, bonded to a validator, posted as FAsset collateral, deposited in a yield
                vault, or sitting idle — including the smart account an XRPL address controls. Read
                straight off the C-Chain.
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
                      queryKey: createQueryKey('portfolio.getFlareStaking', {}),
                    })
                  }
                >
                  <RefreshCw className={cn('size-4', isFetching && 'animate-spin')} />
                </IconButton>
              </div>
            </div>
          </div>
        </div>

        <ProtocolOverview />

        {error && (
          <div className="animate-fade-in rounded-lg border border-loss-deep bg-loss/10 px-4 py-3 text-sm text-loss">
            {(error as Error).message}
          </div>
        )}

        {isLoading && (
          <div className="flex flex-col gap-4">
            <div className="h-36 animate-pulse rounded-xl border border-line bg-navy" />
            <div className="h-24 animate-pulse rounded-xl border border-line bg-navy" />
            <div className="h-48 animate-pulse rounded-xl border border-line bg-navy" />
          </div>
        )}

        {!isLoading && positions.length === 0 && (
          <NoFlareAddresses checkedXrpl={data?.xrplSmartAccounts.checked ?? 0} />
        )}

        {positions.length > 0 && (
          <>
            <Summary totals={totals} overview={data!} usd={usd} />

            {/* Sits directly under the summary rather than at the foot of the
                page: it is the only thing here that describes the whole, and it
                doubles as a contents list for the sections below it. */}
            {allocation && <Allocation allocation={allocation} />}

            {/* Immediately after the ring: the ring says what the footprint
                is, this says whether it is going anywhere. */}
            <Growth history={data!.history} />

            {fxrp.total > 0 && (
              <Fxrp fxrp={fxrp} overview={data!} multiAddress={positions.length > 1} />
            )}

            {pools.rows.length > 0 && (
              <Pools
                pools={pools}
                overview={data!}
                totalFlr={totals.flr}
                usd={usd}
                multiAddress={positions.length > 1}
              />
            )}

            {/* After the FAsset pools, which are also "pools" but a different
                animal — those are collateral posted to an agent, these are
                two-sided liquidity on a DEX. Ordered by how much of the
                position is at the user's discretion. */}
            <FlareLiquiditySection pools={data!.pools} delay={140} />

            {/* After the pools, which are two-sided and entirely at the user's
                discretion, because lending is the one position on this page
                that can be liquidated. It fetches its own data: a slow lending
                read should cost this section, not the page. */}
            <KineticSection data={kinetic} delay={160} />

            <Claims
              overview={data!}
              stakingUnclaimed={totals.stakingUnclaimed}
              unclaimedEpochs={totals.unclaimedEpochs}
              legacyEpochs={totals.legacyEpochs}
              usd={usd}
            />

            <div className="flex flex-col gap-3">
              {positions.map((position, index) => (
                <PositionCard
                  key={position.walletId}
                  position={position}
                  index={index}
                  usd={usd}
                  fxrpUsd={fxrpUsd}
                  epochId={data!.currentEpochId}
                />
              ))}
            </div>

            {/* Only when the lookup ran and found nothing. With a smart account
                present the cards say so themselves, and repeating it here would
                be noise on a page that already has a lot to say. */}
            {data!.xrplSmartAccounts.checked > 0 && data!.xrplSmartAccounts.found === 0 && (
              <p className="animate-fade-in text-xs leading-relaxed text-faint">
                No Flare smart account has been created for{' '}
                {data!.xrplSmartAccounts.checked === 1
                  ? 'your XRPL address'
                  : `any of your ${data!.xrplSmartAccounts.checked} XRPL addresses`}{' '}
                yet. One appears here the first time an XRPL payment mints FXRP or enters a vault
                through it — nothing needs to be added.
              </p>
            )}

            <Provenance overview={data!} />
          </>
        )}
      </div>
    </Page>
  );
}

/* --------------------------------------------------------------- summary --- */

function Summary({
  totals,
  overview,
  usd,
}: {
  totals: {
    byForm: Record<FormKey, number>;
    flr: number;
    earning: number;
    idle: number;
    unclassified: number;
    earningPct: number | null;
  };
  overview: FlareStakingOverview;
  usd: (amount: number) => number | null;
}) {
  const money = useMoney();
  return (
    <section
      className="animate-rise rounded-xl border border-line bg-navy p-5 sm:p-6"
      style={{ animationDelay: '60ms' }}
    >
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <p className="text-xs text-faint">
            <Tooltip>
              <TooltipTrigger
                render={
                  <span className="cursor-help border-b border-dotted border-line-bright">
                    Total FLR
                  </span>
                }
              />
              <TooltipContent>
                Every FLR these addresses hold, in any form — wrapped, delegated, bonded to a
                validator, liquid staked, posted as pool collateral, or held in an RNat account.
                Each is counted once: delegating moves no tokens, so delegated and wrapped-idle are
                two parts of the same WFLR balance rather than two balances. This is the same
                figure your net worth counts. Rewards still sitting in a reward manager are not in
                it — those are in claims, below.
              </TooltipContent>
            </Tooltip>{' '}
            across {overview.positions.length} address
            {overview.positions.length === 1 ? '' : 'es'}
          </p>
          <p className="num mt-1 text-3xl font-bold leading-none text-bone sm:text-4xl">
            {formatQuantity(totals.flr)}
          </p>
          <p className="num mt-2 text-sm text-mute">
            {money(usd(totals.flr), { compact: true })}
            {overview.flrChange24hPct !== null && (
              <span className={cn('ml-2', deltaClass(overview.flrChange24hPct))}>
                {formatPct(overview.flrChange24hPct, { signed: true })} 24h
              </span>
            )}
          </p>
        </div>

        <div className="text-right">
          <p className="text-xs text-faint">Earning rewards</p>
          <p
            className={cn(
              'num mt-1 text-2xl font-semibold leading-none',
              totals.earningPct !== null && totals.earningPct > 99 ? 'text-gain' : 'text-bone'
            )}
          >
            {formatPct(totals.earningPct)}
          </p>
          <p className="num mt-2 text-xs text-faint">
            {formatQuantity(totals.idle)} FLR idle
          </p>
          {/* Named rather than folded in, so the percentage above is a ratio of
              FLR whose state is actually known. */}
          {totals.unclassified > 0 && (
            <p className="num mt-1 text-xs text-faint/70">
              {formatQuantity(totals.unclassified)} rFLR not counted either way
            </p>
          )}
        </div>
      </div>

      <FormBar byForm={totals.byForm} total={totals.flr} />

      <dl className="mt-5 grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-4">
        {FORMS.filter((form) => form.always || totals.byForm[form.key] > 0).map((form) => (
          <div key={form.key}>
            <dt className="flex items-center gap-1.5 text-xs text-faint">
              <span
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: form.color }}
                aria-hidden="true"
              />
              {form.hint ? (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span className="cursor-help border-b border-dotted border-line-bright">
                        {form.label}
                      </span>
                    }
                  />
                  <TooltipContent>{form.hint}</TooltipContent>
                </Tooltip>
              ) : (
                form.label
              )}
            </dt>
            <dd className="num mt-1 text-sm text-bone-dim">
              {formatQuantity(totals.byForm[form.key])}
            </dd>
          </div>
        ))}
      </dl>

      {totals.idle > 0 && <IdleNudge byForm={totals.byForm} />}
    </section>
  );
}

/** A single stacked bar. Cheaper to read than a donut for ordered parts. */
function FormBar({ byForm, total }: { byForm: Record<FormKey, number>; total: number }) {
  if (total <= 0) return null;

  return (
    <div className="mt-5 flex h-2.5 w-full overflow-hidden rounded-pill bg-navy-light">
      {FORMS.map((form) => {
        const share = byForm[form.key] / total;
        if (share <= 0) return null;
        return (
          <Tooltip key={form.key}>
            <TooltipTrigger
              render={
                <div
                  className="animate-bar-grow relative h-full origin-left transition-opacity hover:opacity-80"
                  style={{ width: `${share * 100}%`, backgroundColor: form.color }}
                >
                  {/* Same swell as the ring bands, same reasoning: bone light
                      added on top, so the segment's own hue and width — the two
                      things carrying the data — are untouched. Idle forms and
                      `rnat`'s unknown state stay flat. */}
                  {isAtWork(form.earning) && (
                    <span
                      className={cn(AT_WORK_CLASS, 'pointer-events-none absolute inset-0 bg-bone/25')}
                      aria-hidden="true"
                    />
                  )}
                </div>
              }
            />
            <TooltipContent>
              {form.label} — {formatQuantity(byForm[form.key])} FLR ({(share * 100).toFixed(1)}%)
            </TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
}

/**
 * The one piece of advice on the page, and it only appears when it applies.
 *
 * Both idle states look identical to a balance checker but have different
 * fixes, so they are named separately rather than lumped into "some FLR isn't
 * earning".
 */
function IdleNudge({ byForm }: { byForm: Record<FormKey, number> }) {
  return (
    <div className="mt-5 flex items-start gap-3 rounded-lg border border-gold-deep bg-gold/[0.07] px-4 py-3">
      <Coins className="mt-0.5 size-4 shrink-0 text-gold" aria-hidden="true" />
      <div className="text-sm text-bone-dim">
        {byForm.native > 0 && (
          <p>
            <span className="num font-medium text-bone">{formatQuantity(byForm.native)} FLR</span> is
            unwrapped. Plain FLR carries no vote power at all — it has to be wrapped to WFLR before
            it can be delegated to an FTSO provider.
          </p>
        )}
        {byForm.wrappedIdle > 0 && (
          <p className={cn(byForm.native > 0 && 'mt-2')}>
            <span className="num font-medium text-bone">
              {formatQuantity(byForm.wrappedIdle)} WFLR
            </span>{' '}
            is wrapped but not delegated. It is already eligible — the vote power just isn&rsquo;t
            pointed at anyone, so it earns nothing.
          </p>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ allocation --- */

/**
 * The one section on this page that is about the whole rather than a part.
 *
 * Everything else here is quantities — FLR in five states, FXRP in vaults,
 * tokens in pools. Quantities are the right unit for "is it working", which is
 * what the page is for, but they make the page impossible to weigh: 150,000
 * looks enormous next to 1,500 until both are dollars and the small number
 * turns out to be the larger position.
 */
function Allocation({
  allocation,
}: {
  allocation: { segments: RingSegment[]; total: number };
}) {
  const nonFlr = allocation.segments
    .filter((segment) => segment.key === 'fxrp')
    .reduce((sum, segment) => sum + segment.value, 0);
  const nonFlrPct = allocation.total > 0 ? (nonFlr / allocation.total) * 100 : null;

  return (
    <section
      className="animate-rise rounded-xl border border-line bg-navy p-5 sm:p-6"
      style={{ animationDelay: '75ms' }}
    >
      <div className="mb-5">
        <h2 className="text-sm font-semibold text-bone">Flare footprint</h2>
        <p className="mt-1 max-w-2xl text-xs text-mute">
          Every Flare position on one axis. FLR, FXRP and dollars lent on Kinetic are different
          assets in different quantities, so dollars are the only measure on which they can be set
          side by side.
          {nonFlrPct !== null && nonFlrPct > 0 && (
            <>
              {' '}
              Right now{' '}
              <span className="num font-medium text-bone-dim">{formatPct(nonFlrPct)}</span> of it is
              FXRP rather than FLR.
            </>
          )}
        </p>
      </div>

      <FootprintRing
        segments={allocation.segments}
        hubLabel={`${allocation.segments.length} position types`}
        scopeLabel="Flare"
        sweepKey="flare"
        caption="Everything these addresses hold, each counted once — the same set your net worth counts. Rewards still sitting in a reward manager are left out: validator and FTSO rewards need a claim to move them, and the claims section below is where they are counted."
      />
    </section>
  );
}

/* ---------------------------------------------------------------- growth --- */

/**
 * Whether the footprint is actually growing, and which of the two possible
 * reasons is responsible.
 *
 * The rest of the page is a photograph: correct, and silent on the only
 * question that matters over time. A staking position is supposed to compound,
 * and the way to tell whether it is compounding is not the dollar figure — that
 * moves when FLR moves, and FLR moves a lot. It is whether the *token count*
 * went up. So the change is split, exactly, into tokens gained and price moved,
 * and the token half is stated first because it is the half the user controls.
 *
 * Nothing was recorded before this feature existed, so on day one this section
 * says exactly that rather than drawing a flat line from an assumed start.
 */
function Growth({ history }: { history: FlareHistory }) {
  const latest = history.points.at(-1);
  if (!latest) return null;

  return (
    <section
      className="animate-rise rounded-xl border border-line bg-navy p-5 sm:p-6"
      style={{ animationDelay: '110ms' }}
    >
      <div className="mb-4 flex items-start justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold text-bone">Growth</h2>
          <p className="mt-1 max-w-2xl text-xs text-mute">
            Rewards land as more tokens, not as a higher price. Splitting the two is the only way
            to tell a working position from a lucky one.
          </p>
        </div>
        <span className="shrink-0 rounded-md border border-line px-2 py-1 text-[11px] text-mute">
          {history.totalDays} day{history.totalDays === 1 ? '' : 's'} recorded
        </span>
      </div>

      {history.growth ? <GrowthBreakdown growth={history.growth} /> : <GrowthPending />}
    </section>
  );
}

/**
 * Day one. Deliberately not a chart with one point, and deliberately not a
 * zero — an empty comparison is not a comparison of zero.
 */
function GrowthPending() {
  return (
    <div className="rounded-lg border border-dashed border-line px-4 py-5">
      <p className="text-xs leading-relaxed text-mute">
        <span className="font-medium text-bone-dim">Tracking starts now.</span> Today&rsquo;s
        balances have been recorded. Flare only answers questions about the current block and the
        public RPC won&rsquo;t serve historical logs, so there is no way to reconstruct last week
        after the fact — the series can only begin the first time it is written down.
      </p>
      <p className="mt-2 text-xs leading-relaxed text-mute">
        The first comparison appears tomorrow. Delegation rewards settle once per reward epoch
        (about 3.5 days), so a full picture takes roughly a week.
      </p>
    </div>
  );
}

function GrowthBreakdown({ growth }: { growth: FlareGrowth }) {
  const money = useMoney();
  const priced = growth.totalUsd !== null;

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <GrowthFigure
          label="Total change"
          value={priced ? money(growth.totalUsd, { compact: true }) : '—'}
          tone={growth.totalUsd}
          note={
            growth.totalPct === null
              ? `over ${growth.spanDays} day${growth.spanDays === 1 ? '' : 's'}`
              : `${formatPct(growth.totalPct, { signed: true })} over ${growth.spanDays} day${growth.spanDays === 1 ? '' : 's'}`
          }
          emphasis
        />
        <GrowthFigure
          label="From more tokens"
          value={priced ? money(growth.quantityUsd, { compact: true }) : '—'}
          tone={growth.quantityUsd}
          note="rewards, deposits, vault accrual"
        />
        <GrowthFigure
          label="From price"
          value={priced ? money(growth.priceUsd, { compact: true }) : '—'}
          tone={growth.priceUsd}
          note="the market, not the strategy"
        />
      </div>

      {/*
        Token deltas are shown even when the dollar split isn't available:
        they need no price to be true, and they are the more durable answer.
      */}
      <div className="flex flex-wrap gap-x-6 gap-y-2 rounded-lg border border-line px-4 py-3 text-xs">
        <TokenDelta label="FLR" delta={growth.flrDelta} />
        <TokenDelta label="FXRP" delta={growth.fxrpDelta} />
        <span className="text-mute">since {growth.from}</span>
      </div>

      {!priced && (
        <p className="text-xs text-mute">
          Dollar amounts are unavailable for this span — a price feed was down when one of the two
          days was recorded. The token counts above are unaffected.
        </p>
      )}
    </div>
  );
}

function GrowthFigure({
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

/* ------------------------------------------------------------------ fxrp --- */

/**
 * Vault share prices open at exactly 1.000000 FXRP and only ever drift up as
 * yield accrues, so the premium over par is real growth — but growth *since the
 * vault launched*, not since this holder deposited. This app has never seen a
 * deposit, so it says the former and doesn't imply the latter.
 */
function formatPremium(rate: number) {
  const pct = (rate - 1) * 100;
  if (!Number.isFinite(pct)) return '—';
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(pct !== 0 && Math.abs(pct) < 0.01 ? 4 : 3)}%`;
}

type FxrpTotals = {
  rows: { position: FlareStakingPosition; vault: FxrpVaultPosition }[];
  loose: number;
  vaulted: number;
  /** Pool minting fees, net of fee debt. Part of `total`. */
  fees: number;
  total: number;
  workingPct: number | null;
};

function Fxrp({
  fxrp,
  overview,
  multiAddress,
}: {
  fxrp: FxrpTotals;
  overview: FlareStakingOverview;
  multiAddress: boolean;
}) {
  const money = useMoney();
  const xrpPrice = overview.xrpPriceUsd;
  const usdOf = (amount: number) => (xrpPrice === null ? null : amount * xrpPrice);

  return (
    <section
      className="animate-rise rounded-xl border border-line bg-navy p-5 sm:p-6"
      style={{ animationDelay: '90ms' }}
    >
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <h2 className="flex items-center gap-2 text-xs text-faint">
            <Waves className="size-3.5" aria-hidden="true" />
            <Tooltip>
              <TooltipTrigger
                render={
                  <span className="cursor-help border-b border-dotted border-line-bright">
                    Total FXRP
                  </span>
                }
              />
              <TooltipContent>
                Loose in the wallet, deposited in vaults, and accrued as pool minting fees net of
                fee debt — each counted once. The same figure your net worth counts.
              </TooltipContent>
            </Tooltip>
          </h2>
          <p className="num mt-1 text-3xl font-bold leading-none text-bone sm:text-4xl">
            {formatQuantity(fxrp.total)}
          </p>
          <p className="num mt-2 text-sm text-mute">
            {money(usdOf(fxrp.total), { compact: true })}
            {overview.xrpChange24hPct !== null && (
              <span className={cn('ml-2', deltaClass(overview.xrpChange24hPct))}>
                {formatPct(overview.xrpChange24hPct, { signed: true })} 24h
              </span>
            )}
          </p>
        </div>

        <div className="text-right">
          <p className="text-xs text-faint">Deposited in vaults</p>
          <p
            className={cn(
              'num mt-1 text-2xl font-semibold leading-none',
              fxrp.workingPct !== null && fxrp.workingPct > 99 ? 'text-gain' : 'text-bone'
            )}
          >
            {formatPct(fxrp.workingPct)}
          </p>
          <p className="num mt-2 text-xs text-faint">
            {formatQuantity(fxrp.loose)} FXRP in wallet
            {fxrp.fees > 0 && ` · ${formatQuantity(fxrp.fees)} in pool fees`}
          </p>
        </div>
      </div>

      {fxrp.rows.length > 0 && (
        <ul className="mt-5 flex flex-col gap-2">
          {fxrp.rows.map(({ position, vault }) => (
            <VaultRow
              key={`${position.walletId}:${vault.token}`}
              vault={vault}
              label={multiAddress ? position.label : null}
              usd={usdOf}
            />
          ))}
        </ul>
      )}

      {fxrp.loose > 0 && (
        <div className="mt-5 flex items-start gap-3 rounded-lg border border-gold-deep bg-gold/[0.07] px-4 py-3">
          <Coins className="mt-0.5 size-4 shrink-0 text-gold" aria-hidden="true" />
          <p className="text-sm text-bone-dim">
            <span className="num font-medium text-bone">{formatQuantity(fxrp.loose)} FXRP</span> is
            sitting loose in the wallet. FXRP earns nothing by being held — the yield comes from
            depositing it somewhere that lends or market-makes with it.
          </p>
        </div>
      )}

      <p className="mt-4 border-t border-line pt-3 text-xs leading-relaxed text-faint">
        Vault balances are converted to FXRP by asking each vault what these exact shares redeem
        for, not by multiplying by a published rate.{' '}
        {xrpPrice === null
          ? 'No XRP price available, so no dollar value is shown.'
          : `Valued at the XRP price (${money(xrpPrice)}) — FXRP is FAssets-collateralised and redeemable one-for-one for XRP, so that is the reference, not a quote for FXRP itself.`}
      </p>
    </section>
  );
}

function VaultRow({
  vault,
  label,
  usd,
}: {
  vault: FxrpVaultPosition;
  label: string | null;
  usd: (amount: number) => number | null;
}) {
  const money = useMoney();
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-line bg-navy-light px-3 py-2.5 transition-colors hover:border-line-bright">
      <Sprout className="size-4 shrink-0 text-gain" aria-hidden="true" />

      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2 text-sm text-bone">
          {vault.protocol}
          {vault.discovered && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span className="cursor-help rounded-pill border border-line-bright px-1.5 py-0.5 text-[10px] text-mute">
                    unnamed
                  </span>
                }
              />
              <TooltipContent>
                Found by scanning this address rather than from the built-in list, then proved on
                chain — the vault&rsquo;s own <span className="num">asset()</span> returns FXRP. Its
                own token symbol stands in for a protocol name.
              </TooltipContent>
            </Tooltip>
          )}
        </p>
        <p className="num mt-0.5 truncate text-xs text-faint">
          {formatQuantity(vault.shares)} {vault.symbol}
          {label && ` · ${label}`}
        </p>
      </div>

      <div className="shrink-0 text-right">
        <p className="num text-sm text-bone">{formatQuantity(vault.fxrp)} FXRP</p>
        <p className="num mt-0.5 text-xs text-faint">{money(usd(vault.fxrp))}</p>
      </div>

      <div className="w-20 shrink-0 text-right">
        <Tooltip>
          <TooltipTrigger
            render={
              <p
                className={cn(
                  'num cursor-help border-b border-dotted border-line-bright text-sm',
                  vault.rate > 1 ? 'text-gain' : 'text-mute'
                )}
              >
                {formatPremium(vault.rate)}
              </p>
            }
          />
          <TooltipContent>
            One {vault.symbol} redeems for {vault.rate.toFixed(6)} FXRP. Shares are issued at
            exactly 1.000000, so this is the vault&rsquo;s growth since it launched — not your
            return, which depends on when you deposited.
          </TooltipContent>
        </Tooltip>
      </div>
    </li>
  );
}

/* --------------------------------------------------- fasset collateral --- */

type PoolTotals = {
  rows: { position: FlareStakingPosition; pool: FAssetPoolPosition }[];
  flr: number;
  fees: number;
  locked: number;
  debt: number;
  feeAsset: string;
};

/**
 * FLR posted as collateral behind FAsset agents.
 *
 * The awkward, interesting thing about these positions is that they are
 * denominated in two assets at once: the stake is FLR, the yield is FXRP. And
 * the FLR figure is not the token balance — pool tokens drift above par as the
 * pool accrues collateral, so a balance of 40,000 tokens is 45,000 FLR.
 */
function Pools({
  pools,
  overview,
  totalFlr,
  usd,
  multiAddress,
}: {
  pools: PoolTotals;
  overview: FlareStakingOverview;
  /** Every FLR these addresses hold, pool collateral included. */
  totalFlr: number;
  usd: (amount: number) => number | null;
  multiAddress: boolean;
}) {
  const money = useMoney();
  const xrpPrice = overview.xrpPriceUsd;
  const feeUsd = xrpPrice === null ? null : pools.fees * xrpPrice;
  const sharePct = totalFlr > 0 ? (pools.flr / totalFlr) * 100 : null;

  return (
    <section
      className="animate-rise rounded-xl border border-line bg-navy p-5 sm:p-6"
      style={{ animationDelay: '105ms' }}
    >
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div>
          <h2 className="flex items-center gap-2 text-xs text-faint">
            <Shield className="size-3.5" aria-hidden="true" />
            FLR in FAsset collateral pools
          </h2>
          <p className="num mt-1 text-3xl font-bold leading-none text-bone sm:text-4xl">
            {formatQuantity(pools.flr)}
          </p>
          <p className="num mt-2 text-sm text-mute">{money(usd(pools.flr))}</p>
        </div>

        <div className="text-right">
          <p className="text-xs text-faint">Fees earned</p>
          <p className="num mt-1 text-2xl font-semibold leading-none text-gain">
            {formatQuantity(pools.fees)} {pools.feeAsset}
          </p>
          <p className="num mt-2 text-xs text-faint">{money(feeUsd)}</p>
        </div>
      </div>

      {/* The single most important sentence in this section. Without it the two
          big FLR numbers on this page look like one of them is a duplicate. */}
      <p className="mt-4 rounded-lg border border-line bg-navy-light px-4 py-3 text-sm leading-relaxed text-bone-dim">
        This is <span className="font-medium text-bone">part of</span> the{' '}
        <span className="num font-medium text-bone">{formatQuantity(totalFlr)} FLR</span> above
        {sharePct !== null && (
          <>
            {' '}
            — <span className="num font-medium text-bone">{formatPct(sharePct)}</span> of it
          </>
        )}
        , counted once, in its own segment of the bar. It is still your FLR, but not FLR these
        addresses can move, delegate or unwrap: it is locked behind an agent&rsquo;s minted FXRP
        until you exit the pool.
      </p>

      <ul className="mt-4 flex flex-col gap-2">
        {pools.rows.map(({ position, pool }) => (
          <PoolRow
            key={`${position.walletId}:${pool.token}`}
            pool={pool}
            label={multiAddress ? position.label : null}
            usd={usd}
          />
        ))}
      </ul>

      {pools.debt > 0 && pools.locked > 0 && (
        <div className="mt-4 flex items-start gap-3 rounded-lg border border-gold-deep bg-gold/[0.07] px-4 py-3">
          <Lock className="mt-0.5 size-4 shrink-0 text-gold" aria-hidden="true" />
          <p className="text-sm text-bone-dim">
            <span className="num font-medium text-bone">
              {formatQuantity(pools.locked)} pool tokens
            </span>{' '}
            are locked against{' '}
            <span className="num font-medium text-bone">
              {formatQuantity(pools.debt)} {pools.feeAsset}
            </span>{' '}
            of fee debt
            {xrpPrice !== null && ` (about ${money(pools.debt * xrpPrice)})`}. A pool will not
            release collateral while the holder owes fees on it, so a few dollars of debt is what
            stands between you and exiting a large position.
          </p>
        </div>
      )}

      <p className="mt-4 border-t border-line pt-3 text-xs leading-relaxed text-faint">
        Pool tokens are found without any address list: a token counts only if its{' '}
        <span className="num">collateralPool()</span> resolves and that pool names the same token
        back as its <span className="num">poolToken()</span>. FLR value is this holder&rsquo;s share
        of the pool&rsquo;s total collateral, read live — pool tokens are not one-for-one with FLR.
      </p>
    </section>
  );
}

function PoolRow({
  pool,
  label,
  usd,
}: {
  pool: FAssetPoolPosition;
  label: string | null;
  usd: (amount: number) => number | null;
}) {
  const money = useMoney();
  const locked = Math.max(0, pool.tokens - pool.transferable);
  const lockedPct = pool.tokens > 0 ? (locked / pool.tokens) * 100 : 0;

  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-line bg-navy-light px-3 py-2.5 transition-colors hover:border-line-bright">
      {/* Deliberately not one of the FORMS hues: those belong to the FLR bar
          above, and pool collateral is explicitly not part of that split. */}
      <Shield className="size-4 shrink-0 text-bone-dim" aria-hidden="true" />

      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2 text-sm text-bone">
          {pool.agent}
          {pool.exitCrPct !== null && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span className="num cursor-help rounded-pill border border-line-bright px-1.5 py-0.5 text-[10px] text-mute">
                    {pool.exitCrPct.toFixed(0)}% exit CR
                  </span>
                }
              />
              <TooltipContent>
                The agent must stay above {pool.exitCrPct.toFixed(0)}% collateralisation for you to
                exit freely. A higher ratio means the agent is required to hold more FLR behind each
                minted FXRP — safer for you, and harder to leave when it slips.
              </TooltipContent>
            </Tooltip>
          )}
        </p>
        <p className="num mt-0.5 truncate text-xs text-faint">
          {formatQuantity(pool.tokens)} tokens · {formatPct(pool.sharePct)} of pool
          {label && ` · ${label}`}
        </p>
      </div>

      <div className="shrink-0 text-right">
        <p className="num text-sm text-bone">{formatQuantity(pool.flr)} FLR</p>
        <p className="num mt-0.5 text-xs text-faint">{money(usd(pool.flr))}</p>
      </div>

      <div className="w-28 shrink-0 text-right">
        <Tooltip>
          <TooltipTrigger
            render={
              <p className="num cursor-help border-b border-dotted border-line-bright text-sm text-gain">
                +{formatQuantity(pool.feesEarned)} {pool.feeAsset}
              </p>
            }
          />
          <TooltipContent>
            Your share of the minting fees this agent has collected. Paid in {pool.feeAsset}, not
            FLR — the stake and the yield are different assets.
          </TooltipContent>
        </Tooltip>
        {locked > 0 && (
          <Tooltip>
            <TooltipTrigger
              render={
                <p className="num mt-0.5 cursor-help text-xs text-mute">
                  {formatPct(lockedPct)} locked
                </p>
              }
            />
            <TooltipContent>
              {formatQuantity(locked)} of these tokens cannot be moved or exited until{' '}
              {formatQuantity(pool.feeDebt)} {pool.feeAsset} of fee debt is repaid.
            </TooltipContent>
          </Tooltip>
        )}
      </div>
    </li>
  );
}

/* ---------------------------------------------------------------- claims --- */

/**
 * Claimable rewards, told in two halves because the chain treats them
 * differently, and pretending otherwise would mean inventing a number.
 */
function Claims({
  overview,
  stakingUnclaimed,
  unclaimedEpochs,
  legacyEpochs,
  usd,
}: {
  overview: FlareStakingOverview;
  stakingUnclaimed: number;
  unclaimedEpochs: number;
  legacyEpochs: number;
  usd: (amount: number) => number | null;
}) {
  const money = useMoney();
  const nothing = stakingUnclaimed <= 0 && unclaimedEpochs === 0 && legacyEpochs === 0;

  /* One quiet gold pulse when something first becomes claimable, and only on the
     crossing — a claim that was already waiting on load gets the section's
     entrance instead, and one that stays unclaimed is not re-announced every
     refetch. Gold rather than the value-flash treatment because this is an
     opportunity to act, not a figure that moved. */
  const claimPulse = useClaimPulse(!nothing);

  return (
    <section
      className="animate-rise relative rounded-xl border border-line bg-navy p-5"
      style={{ animationDelay: '120ms' }}
    >
      {/* Overlaid rather than applied to the section's own border, so the pulse
          can fade back to nothing without leaving the panel permanently gold. */}
      {claimPulse.pulseClass && (
        <span
          key={claimPulse.pulseKey}
          className={cn(
            claimPulse.pulseClass,
            'pointer-events-none absolute inset-0 rounded-xl border border-gold bg-gold/[0.05]'
          )}
          aria-hidden="true"
        />
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-bone">
          <Gift className="size-4 text-gold" aria-hidden="true" />
          Claimable rewards
        </h2>
        <a
          href={FLARE_PORTAL}
          target="_blank"
          rel="noreferrer noopener"
          className="flex items-center gap-1.5 rounded-md border border-gold-deep bg-gold/10 px-3 py-1.5 text-xs font-medium text-gold transition-colors hover:bg-gold/20"
        >
          Claim on Flare Portal
          <ExternalLink className="size-3" aria-hidden="true" />
        </a>
      </div>

      {nothing ? (
        <p className="mt-4 flex items-center gap-2 text-sm text-gain">
          <Check className="size-4 shrink-0" aria-hidden="true" />
          Nothing outstanding — every finished epoch has been claimed on all addresses.
        </p>
      ) : (
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          {stakingUnclaimed > 0 && (
            <div className="rounded-lg border border-gold-deep bg-gold/[0.07] p-4">
              <p className="text-xs text-faint">Validator staking rewards</p>
              <p className="num mt-1 text-2xl font-bold leading-none text-gold">
                {formatQuantity(stakingUnclaimed)} FLR
              </p>
              <p className="num mt-1.5 text-xs text-mute">
                {money(usd(stakingUnclaimed))}
              </p>
              <p className="mt-2 text-xs text-faint">
                Exact — ValidatorRewardManager publishes the amount on chain.
              </p>
            </div>
          )}

          {unclaimedEpochs > 0 && (
            <div className="rounded-lg border border-line bg-navy-light p-4">
              <p className="text-xs text-faint">FTSO delegation rewards</p>
              <p className="num mt-1 text-2xl font-bold leading-none text-bone">
                {unclaimedEpochs} epoch{unclaimedEpochs === 1 ? '' : 's'}
              </p>
              <p className="mt-2 text-xs text-mute">
                Unclaimed, and the amount is not readable here: Flare V2 keeps per-epoch reward
                figures off chain behind Merkle proofs. The portal can show the number — this page
                will not guess it.
              </p>
            </div>
          )}

          {legacyEpochs > 0 && (
            <div className="rounded-lg border border-loss-deep bg-loss/10 p-4 sm:col-span-2">
              <p className="flex items-center gap-2 text-sm font-medium text-loss">
                <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
                {legacyEpochs} legacy FTSO epoch{legacyEpochs === 1 ? '' : 's'} unclaimed
              </p>
              <p className="mt-1.5 text-xs text-bone-dim">
                These are on the original FtsoRewardManager, where unclaimed rewards expire and are
                burned. Unlike the V2 rewards above, this one has a deadline.
              </p>
            </div>
          )}
        </div>
      )}

      {overview.currentEpochId !== null && (
        <p className="mt-4 border-t border-line pt-3 text-xs text-faint">
          Reward epoch {overview.currentEpochId} in progress
          {overview.epochDurationDays !== null && ` · ${overview.epochDurationDays} days per epoch`}.
        </p>
      )}
    </section>
  );
}

/* -------------------------------------------------------------- position --- */

function PositionCard({
  position,
  index,
  usd,
  fxrpUsd,
  epochId,
}: {
  position: FlareStakingPosition;
  index: number;
  usd: (amount: number) => number | null;
  fxrpUsd: (amount: number) => number | null;
  epochId: number | null;
}) {
  const money = useMoney();
  // Same seven-way split as the summary, per address — so the cards add up to
  // the headline instead of quietly falling short of it.
  const forms = splitFlareHoldings(position);
  const total = totalFlrHeld(position);
  const fxrp = totalFxrpHeld(position);

  /**
   * An address holding FXRP and no FLR at all.
   *
   * Common on smart accounts, whose entire purpose is minting FXRP from XRP —
   * they never need FLR, not even for gas. The FLR headline is right for every
   * other address and badly wrong for these: it prints "0 FLR — $0.00" over a
   * card that in fact holds several thousand dollars of FXRP, which reads as a
   * failed read rather than as an accurate one. So the card denominates itself
   * in whichever asset the address actually holds.
   *
   * Deliberately not a general "biggest holding wins" rule: an address with both
   * keeps the FLR headline, because the five-way split beneath it is a statement
   * about FLR and a headline in another unit would not be its total.
   */
  const fxrpOnly = total <= 0 && fxrp > 0;

  return (
    <article
      className="animate-rise rounded-xl border border-line bg-navy p-5 transition-colors hover:border-line-bright"
      style={{ animationDelay: `${Math.min(index, 6) * 50 + 180}ms` }}
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="truncate font-medium text-bone">{position.label}</h2>
            {/* Hairline, not gold: this labels where the address came from, and
                it is not something to click or celebrate. */}
            {position.viaXrplAddress && (
              <span className="shrink-0 rounded border border-line-bright px-1.5 py-0.5 text-[10px] text-mute">
                via XRPL smart account
              </span>
            )}
          </div>
          <p className="num mt-1 truncate text-xs text-faint">{position.address}</p>
          {position.viaXrplAddress && (
            <p className="mt-1 truncate text-xs text-faint">
              Controlled by <span className="num">{position.viaXrplAddress}</span> — no separate
              Flare wallet.
            </p>
          )}
        </div>
        <div className="text-right">
          <p className="num text-lg font-semibold leading-none text-bone">
            {fxrpOnly ? `${formatQuantity(fxrp)} FXRP` : `${formatQuantity(total)} FLR`}
          </p>
          <p className="num mt-1 text-xs text-faint">
            {money(fxrpOnly ? fxrpUsd(fxrp) : usd(total), { compact: true })}
          </p>
        </div>
      </div>

      {position.error ? (
        <p className="mt-4 flex items-start gap-2 rounded-md border border-loss-deep bg-loss/10 px-3 py-2 text-xs text-loss">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>Could not read this address: {position.error}</span>
        </p>
      ) : (
        <>
          <FormBar byForm={forms} total={total} />

          {/* Both panels are about what FLR is doing, and both read as prompts
              when they are empty ("not delegating", "no validator stake"). On an
              address holding no FLR at all that is advice about an asset the
              address does not have, so the card says nothing instead. The FXRP
              this address does hold is broken out in the section above. */}
          {fxrpOnly ? (
            <p className="mt-4 text-xs text-mute">
              Holds FXRP only — no FLR to wrap, delegate or stake. Its FXRP is listed above.
            </p>
          ) : (
            <div className="mt-5 grid gap-5 lg:grid-cols-2">
              <Delegation position={position} epochId={epochId} />
              <Validator position={position} usd={usd} />
            </div>
          )}
        </>
      )}
    </article>
  );
}

function Delegation({
  position,
  epochId,
}: {
  position: FlareStakingPosition;
  epochId: number | null;
}) {
  return (
    <div>
      <h3 className="flex items-center justify-between text-xs font-medium text-mute">
        <span className="flex items-center gap-1.5">
          <Users className="size-3.5" aria-hidden="true" />
          FTSO delegation
        </span>
        {position.delegatedPct !== null && (
          <span className="num text-faint">{formatPct(position.delegatedPct)} of vote power</span>
        )}
      </h3>

      {position.delegates.length === 0 ? (
        <p className="mt-3 rounded-md border border-dashed border-line px-3 py-4 text-xs text-mute">
          Not delegating. Wrapped FLR earns FTSO rewards only once its vote power is pointed at a
          provider — up to two of them, in any split.
        </p>
      ) : (
        <ul className="mt-3 flex flex-col gap-2">
          {position.delegates.map((delegate) => (
            <DelegateRow key={delegate.address} delegate={delegate} epochId={epochId} />
          ))}
        </ul>
      )}

      {position.delegationMode === 'amount' && (
        <p className="mt-2 text-xs text-faint">
          Delegated by explicit amount rather than percentage, so no share is shown.
        </p>
      )}
    </div>
  );
}

function DelegateRow({ delegate, epochId }: { delegate: FlareDelegate; epochId: number | null }) {
  return (
    <li className="flex items-center gap-3 rounded-lg border border-line bg-navy-light px-3 py-2.5">
      {delegate.logoUrl ? (
        <img
          src={delegate.logoUrl}
          alt=""
          loading="lazy"
          className="size-7 shrink-0 rounded-full bg-navy object-cover"
          onError={(event) => {
            event.currentTarget.style.visibility = 'hidden';
          }}
        />
      ) : (
        <span className="size-7 shrink-0 rounded-full border border-line bg-navy" aria-hidden="true" />
      )}

      <div className="min-w-0 flex-1">
        <p className="truncate text-sm text-bone">
          {delegate.name ?? (
            <span className="num text-bone-dim">
              {delegate.address.slice(0, 10)}…{delegate.address.slice(-6)}
            </span>
          )}
        </p>
        <p className="num mt-0.5 text-xs text-faint">
          {formatQuantity(delegate.amount)} WFLR
          {delegate.feePct !== null && ` · ${formatPct(delegate.feePct)} fee`}
        </p>
      </div>

      <div className="shrink-0 text-right">
        {delegate.sharePct !== null && (
          <p className="num text-sm text-bone-dim">{formatPct(delegate.sharePct)}</p>
        )}
        {delegate.observedAnnualPct !== null && (
          <Tooltip>
            <TooltipTrigger
              render={
                <p className="num mt-0.5 cursor-help border-b border-dotted border-line-bright text-xs text-mute">
                  {formatPct(delegate.observedAnnualPct)} obs.
                </p>
              }
            />
            <TooltipContent>
              This provider&rsquo;s reward rate in epoch {delegate.rateEpochId ?? '—'}, annualised.
              One observed epoch
              {epochId !== null && delegate.rateEpochId !== null && delegate.rateEpochId < epochId - 1
                ? ' — and not the most recent one'
                : ''}
              . Not a forecast, and not what you will earn.
            </TooltipContent>
          </Tooltip>
        )}
      </div>
    </li>
  );
}

function Validator({
  position,
  usd,
}: {
  position: FlareStakingPosition;
  usd: (amount: number) => number | null;
}) {
  const money = useMoney();
  const hasStake = position.validatorStakes.length > 0 || position.pChainStake > 0;
  const hasHistory = position.stakingRewardsTotal > 0;

  if (!hasStake && !hasHistory && position.sflr <= 0) {
    return (
      <div>
        <h3 className="flex items-center gap-1.5 text-xs font-medium text-mute">
          <Server className="size-3.5" aria-hidden="true" />
          Validator &amp; liquid staking
        </h3>
        <p className="mt-3 rounded-md border border-dashed border-line px-3 py-4 text-xs text-mute">
          No validator stake and no sFLR. Bonding to a validator needs at least 50,000 FLR for at
          least 14 days; liquid staking has no minimum but issues a separate token.
        </p>
      </div>
    );
  }

  return (
    <div>
      <h3 className="flex items-center gap-1.5 text-xs font-medium text-mute">
        <Server className="size-3.5" aria-hidden="true" />
        Validator &amp; liquid staking
      </h3>

      <ul className="mt-3 flex flex-col gap-2">
        {position.validatorStakes.map((stake) => (
          <li
            key={stake.nodeId}
            className="rounded-lg border border-line bg-navy-light px-3 py-2.5"
          >
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-xs text-faint">Bonded to node</span>
              <span className="num text-sm text-bone">{formatQuantity(stake.amount)} FLR</span>
            </div>
            <p className="num mt-1 truncate text-xs text-mute" title={stake.nodeId}>
              {stake.nodeId}
            </p>
          </li>
        ))}

        {position.sflr > 0 && (
          <li className="flex items-baseline justify-between gap-3 rounded-lg border border-line bg-navy-light px-3 py-2.5">
            <div>
              <p className="text-xs text-faint">sFLR (Sceptre)</p>
              <p className="num mt-0.5 text-xs text-mute">{formatQuantity(position.sflr)} sFLR</p>
            </div>
            <span className="num text-sm text-bone">
              {formatQuantity(position.sflrAsFlr ?? 0)} FLR
            </span>
          </li>
        )}

        {hasHistory && (
          <li className="flex items-baseline justify-between gap-3 px-1 pt-1 text-xs">
            <span className="text-faint">Staking rewards earned to date</span>
            <span className="num text-bone-dim">
              {formatQuantity(position.stakingRewardsTotal)} FLR
              <span className="ml-1.5 text-faint">
                {money(usd(position.stakingRewardsTotal), { compact: true })}
              </span>
            </span>
          </li>
        )}
      </ul>

      {position.validatorStakes.length > 0 && (
        <p className="mt-2 text-xs text-faint">
          Bond start and end dates live on the P-Chain, which this page does not read — so no
          unlock countdown is shown rather than a guessed one.
        </p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------ scaffolding --- */

/**
 * What Flare is and which of its protocols this page reads.
 *
 * Placed above the numbers because the numbers are meaningless without it:
 * "delegated", "pool collateral" and "rFLR" are Flare-specific states, not
 * general finance words, and a reader who doesn't know what an FTSO is cannot
 * tell whether their own summary is good news.
 *
 * Renders whether or not any address is connected — with none connected it is
 * the only thing on the page that explains what connecting one would get you.
 */
function ProtocolOverview() {
  const protocols = [
    {
      icon: Users,
      name: 'FTSO delegation',
      body: 'Wrapped FLR points its vote power at price providers and earns a share of their rewards. The tokens never move.',
    },
    {
      icon: Server,
      name: 'Validator staking',
      body: 'FLR bonded on the P-chain and mirrored to the C-Chain. Locked for a fixed term, rewards claimed separately.',
    },
    {
      icon: Waves,
      name: 'Liquid staking',
      body: 'sFLR: a receipt token that appreciates against FLR instead of paying out, so it stays tradeable while it earns.',
    },
    {
      icon: Shield,
      name: 'FAsset collateral',
      body: 'FLR supplied to an agent pool that backs minted FXRP, earning minting fees and locked behind that mint.',
    },
    {
      icon: Sprout,
      name: 'FXRP yield vaults',
      body: 'Bridged XRP deposited into ERC-4626 vaults — Upshift, Firelight — that compound the deposit share.',
    },
  ];

  return (
    <section
      className="animate-rise overflow-hidden rounded-xl border border-line bg-navy"
      style={{ animationDelay: '60ms' }}
    >
      <div className="flex flex-col gap-4 p-5 sm:p-6 lg:flex-row lg:items-start lg:justify-between">
        <div className="max-w-2xl">
          <h2 className="text-sm font-semibold text-bone">Protocol overview</h2>
          <p className="mt-2 text-sm leading-relaxed text-mute">
            Flare is an EVM chain whose native token is useful in five different ways at once, and
            it is the only chain here where <span className="text-bone-dim">holding</span> and{' '}
            <span className="text-bone-dim">earning</span> come apart completely: FLR sitting idle
            and FLR earning rewards show the same wallet balance. Everything on this page is read
            from public addresses over the Flare C-Chain RPC, with contract addresses resolved from
            the on-chain registry rather than hardcoded.
          </p>
        </div>

        <dl className="grid shrink-0 grid-cols-2 gap-x-6 gap-y-3 lg:grid-cols-1 lg:gap-y-2.5">
          {[
            ['Network', 'Flare mainnet'],
            ['Chain ID', '14'],
            ['Protocols read', '5'],
            ['Access', 'Read-only'],
          ].map(([label, value]) => (
            <div key={label} className="flex items-baseline justify-between gap-4 lg:w-44">
              <dt className="text-xs text-faint">{label}</dt>
              <dd className="num text-xs font-medium text-bone-dim">{value}</dd>
            </div>
          ))}
        </dl>
      </div>

      <div className="grid gap-px border-t border-line bg-line sm:grid-cols-2 lg:grid-cols-5">
        {protocols.map((protocol, index) => (
          <div
            key={protocol.name}
            className="animate-fade-in bg-navy p-4"
            style={{ animationDelay: `${140 + index * 60}ms` }}
          >
            <protocol.icon className="size-4 text-mute" aria-hidden="true" />
            <h3 className="mt-2 text-xs font-semibold text-bone">{protocol.name}</h3>
            <p className="mt-1 text-[11px] leading-relaxed text-faint">{protocol.body}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

/**
 * The wallet control — and the one place this app has to be blunt about what it
 * is not.
 *
 * Hawkfolio never asks for a signature, so there is nothing for a wallet
 * *session* to authorise: connecting via WalletConnect would hand back an
 * address, which is the same thing you get by pasting one, at the cost of a
 * signing-capable connection this app would then be holding for no reason. So
 * the button does the honest equivalent — adds a watch-only address — and says
 * so directly rather than letting the wording imply custody it doesn't take.
 */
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
            Connect wallet
          </Link>
        }
      />
      <TooltipContent className="max-w-xs">
        Adds a Flare address to watch. Read-only — Hawkfolio never asks for a private key, a seed
        phrase or a signature, and cannot move funds.
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * `checkedXrpl` is how many XRPL addresses were looked up for a smart account.
 * When it is non-zero the lookup ran and came back empty, and saying so is the
 * difference between "nothing found" and "never tried" — the second is what
 * silence would imply.
 */
function NoFlareAddresses({ checkedXrpl }: { checkedXrpl: number }) {
  return (
    <div className="animate-fade-in rounded-xl border border-dashed border-line bg-navy/60 px-5 py-10 text-center">
      <p className="text-sm text-bone">No Flare addresses connected.</p>
      <p className="mx-auto mt-2 max-w-md text-sm text-mute">
        Add a Flare address on the wallets page and this view fills in — delegation, validator
        stake, liquid staking and claimable rewards, all read from a public address.
      </p>
      {checkedXrpl > 0 && (
        <p className="mx-auto mt-3 max-w-md text-xs text-faint">
          {checkedXrpl === 1 ? 'Your XRPL address was' : `All ${checkedXrpl} XRPL addresses were`}{' '}
          checked for a Flare smart account. None has been created yet — one appears here the first
          time an XRPL payment mints FXRP or enters a vault.
        </p>
      )}
      <Link
        to="/wallets"
        className="mt-5 inline-flex items-center gap-1.5 rounded-md bg-gold px-4 py-2 text-sm font-semibold text-navy-deep transition-colors hover:bg-gold-glow"
      >
        Connect an address
        <ArrowUpRight className="size-4" aria-hidden="true" />
      </Link>
    </div>
  );
}

/**
 * Where the numbers came from.
 *
 * On a page whose whole claim is "nothing here is estimated", saying which
 * contracts were read is the part that makes the claim checkable.
 */
function Provenance({ overview }: { overview: FlareStakingOverview }) {
  return (
    <p className="animate-fade-in text-xs leading-relaxed text-faint">
      Balances, delegations and stakes are read from the contracts Flare&rsquo;s own registry
      resolves — WNat, PChainStakeMirror, RewardManager and ValidatorRewardManager — with provider
      names and observed rates from the Flare Systems Explorer. FXRP vaults are checked against the
      chain before they are shown: a contract only appears here if its own{' '}
      <span className="num">asset()</span> is the FXRP token.
      {overview.xrplSmartAccounts.checked > 0 && (
        <>
          {' '}
          Smart accounts come from <span className="num">MasterAccountController</span>, also
          resolved from the registry, and one is only shown once the chain confirms the contract
          exists — the address it derives is predictable whether or not it has been created.
        </>
      )}
      {overview.sflrRate !== null && (
        <> The sFLR rate used is {overview.sflrRate.toFixed(4)} FLR per sFLR, read live.</>
      )}{' '}
      {!overview.claimableAmountsReadable &&
        'FTSO reward amounts are not published on chain and are shown as a count of unclaimed epochs.'}
    </p>
  );
}
