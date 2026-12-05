/**
 * XPR Network native staking, as a section of the XPR DeFi page.
 *
 * The lending half of that page is about risk. This half is about a quieter
 * problem: XPR pays staking rewards only to accounts that vote for block
 * producers, and an account that stakes without voting looks completely normal
 * everywhere — full staked balance, full lock-up — while earning nothing at all.
 * So the "earning nothing" banner is the loudest thing here, above the numbers,
 * and the four states XPR can be in are drawn as one bar rather than listed,
 * because the point is the proportions.
 *
 * Extracted from the page because the page had two protocols in it and this is
 * the one you can read without knowing what a health factor is.
 */

import {
  AlertTriangle,
  Check,
  Clock,
  Coins,
  ExternalLink,
  Gift,
  Lock,
  Timer,
  Vote,
} from 'lucide-react';
import { formatQuantity } from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import { cn } from '@/client/lib/utils';
import type { XprStakingAccount, XprStakingNetwork, XprStakingOverview } from '@/shared/portfolio';

/**
 * One colour per state XPR can be in. Not the gain/loss palette — none of these
 * are gains or losses, they are four places the same token sits — and never
 * gold, which means interactive.
 */
const STATE_TONES = {
  liquid: 'var(--color-class-stock)',
  staked: 'var(--color-class-crypto)',
  claimable: 'var(--color-gain)',
  unstaking: 'var(--color-class-other)',
} as const;

type StateKey = keyof typeof STATE_TONES;

const STATE_LABELS: Record<StateKey, string> = {
  liquid: 'Liquid',
  staked: 'Staked',
  claimable: 'Claimable',
  unstaking: 'Unstaking',
};

/** "in 4h" / "in 9d" / "now" — the useful half of a countdown. */
function formatUntil(iso: string | null): string | null {
  if (!iso) return null;
  const seconds = (new Date(iso).getTime() - Date.now()) / 1000;
  if (!Number.isFinite(seconds)) return null;
  if (seconds <= 0) return 'now';
  if (seconds < 3600) return `in ${Math.max(1, Math.round(seconds / 60))}m`;
  if (seconds < 86_400) return `in ${Math.round(seconds / 3600)}h`;
  return `in ${Math.round(seconds / 86_400)}d`;
}

function formatDuration(seconds: number): string {
  if (seconds % 86_400 === 0) {
    const days = seconds / 86_400;
    return days === 1 ? '24 hours' : `${days} days`;
  }
  return `${Math.round(seconds / 3600)} hours`;
}

export default function XprStakingSection({
  staking,
  xprPriceUsd,
  delay = 0,
}: {
  staking: XprStakingOverview;
  xprPriceUsd: number | null;
  delay?: number;
}) {
  const money = useMoney();
  const accounts = staking.accounts;
  const usd = (xpr: number) => (xprPriceUsd === null ? null : xpr * xprPriceUsd);

  const totals = accounts.reduce(
    (sum, account) => ({
      liquid: sum.liquid + account.liquidXpr,
      staked: sum.staked + account.stakedXpr,
      claimable: sum.claimable + account.claimableXpr,
      unstaking: sum.unstaking + account.unstakingXpr,
      total: sum.total + account.totalXpr,
    }),
    { liquid: 0, staked: 0, claimable: 0, unstaking: 0, total: 0 }
  );

  // Staking with no votes: the finding this section exists for.
  const idle = accounts.filter((account) => account.stakedXpr > 0 && !account.qualified);
  const idleXpr = idle.reduce((sum, account) => sum + account.stakedXpr, 0);

  const claimReady = accounts.filter(
    (account) =>
      account.claimableXpr > 0 &&
      (!account.claimableFrom || new Date(account.claimableFrom).getTime() <= Date.now())
  );

  if (staking.error) {
    return (
      <Section delay={delay}>
        <p className="text-sm text-loss">Staking could not be read — {staking.error}</p>
      </Section>
    );
  }

  if (accounts.length === 0) return null;

  return (
    <Section delay={delay}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-semibold text-bone">
          <Coins className="size-4 text-mute" aria-hidden="true" />
          Native staking
        </h2>
        <p className="text-xs text-faint">
          {accounts.length === 1 ? '1 account' : `${accounts.length} accounts`}
        </p>
      </div>

      <p className="max-w-2xl text-sm leading-relaxed text-mute">
        Staking XPR locks it against the chain&rsquo;s validator set and pays a share of new
        issuance. Rewards go only to accounts that vote — the stake alone earns nothing.
      </p>

      {idleXpr > 0 && (
        <div className="animate-fade-in flex gap-3 rounded-lg border border-loss-deep bg-loss/10 px-4 py-3">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-loss" aria-hidden="true" />
          <div className="text-sm leading-relaxed text-bone-dim">
            <span className="font-semibold text-loss">
              {formatQuantity(idleXpr)} XPR is staked and earning nothing.
            </span>{' '}
            {idle.length === 1 ? (
              <>
                <span className="num">{idle[0].account}</span> is not voting for any block producer.
              </>
            ) : (
              <>
                {idle.length} accounts are not voting for block producers:{' '}
                <span className="num">{idle.map((a) => a.account).join(', ')}</span>.
              </>
            )}{' '}
            XPR pays staking rewards only to accounts voting for at least{' '}
            {staking.network?.minProducerVotes ?? 4} producers. The stake stays locked either way —
            voting is what switches the yield on.
          </div>
        </div>
      )}

      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        <Figure
          label="Total XPR"
          value={formatQuantity(totals.total)}
          note={usd(totals.total) === null ? undefined : money(usd(totals.total))}
        />
        <Figure
          label="Staked"
          value={formatQuantity(totals.staked)}
          tone={STATE_TONES.staked}
          note={
            totals.total > 0
              ? `${((totals.staked / totals.total) * 100).toFixed(0)}% of your XPR`
              : undefined
          }
        />
        <Figure
          label="Claimable rewards"
          value={formatQuantity(totals.claimable)}
          tone={totals.claimable > 0 ? STATE_TONES.claimable : undefined}
          note={
            claimReady.length > 0
              ? 'Ready to claim now'
              : totals.claimable > 0
                ? 'Accruing — claim window not open'
                : undefined
          }
        />
        <Figure
          label="Unstaking"
          value={formatQuantity(totals.unstaking)}
          tone={totals.unstaking > 0 ? STATE_TONES.unstaking : undefined}
          note={
            staking.network
              ? `${formatDuration(staking.network.unstakeSeconds)} cooldown`
              : undefined
          }
        />
      </div>

      <p className="rounded-lg border border-line bg-navy-light px-3.5 py-2.5 text-xs leading-relaxed text-mute">
        <span className="font-semibold text-bone-dim">Already in your net worth.</span> All four of
        these are the same token in different places, and the dashboard counts them as one XPR
        holding. This is a breakdown of a figure you already have, not an addition to it — the
        account&rsquo;s own balance is read once, whichever of the four it happens to be sitting in.
      </p>

      <div className="flex flex-col gap-3">
        {accounts.map((account, index) => (
          <AccountCard
            key={account.walletId || account.account}
            account={account}
            xprPriceUsd={xprPriceUsd}
            index={index}
          />
        ))}
      </div>

      {staking.network && <NetworkFacts network={staking.network} />}
    </Section>
  );
}

function Section({ children, delay }: { children: React.ReactNode; delay: number }) {
  return (
    /* `id` sits on the wrapper rather than on one branch, so a deep link from
       the overview lands here whether or not there are positions to show. The
       scroll margin clears the sticky header. */
    <section
      id="xpr-staking"
      className="animate-rise flex scroll-mt-20 flex-col gap-5 rounded-xl border border-line bg-navy p-5 sm:p-6"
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

/* ---------------------------------------------------------------- account --- */

function AccountCard({
  account,
  xprPriceUsd,
  index,
}: {
  account: XprStakingAccount;
  xprPriceUsd: number | null;
  index: number;
}) {
  const money = useMoney();
  const parts: { key: StateKey; value: number }[] = [
    { key: 'liquid', value: account.liquidXpr },
    { key: 'staked', value: account.stakedXpr },
    { key: 'claimable', value: account.claimableXpr },
    { key: 'unstaking', value: account.unstakingXpr },
  ];
  const present = parts.filter((part) => part.value > 0);
  const earning = account.stakedXpr > 0 && account.qualified;
  const idle = account.stakedXpr > 0 && !account.qualified;

  return (
    <div
      className="animate-tile-in rounded-lg border border-line bg-navy-light p-4"
      style={{ animationDelay: `${140 + index * 70}ms` }}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-bone">{account.label}</p>
          <p className="num truncate text-xs text-faint">@{account.account}</p>
        </div>
        <div className="text-right">
          <p className="num text-sm font-semibold text-bone">
            {formatQuantity(account.totalXpr)} XPR
          </p>
          {xprPriceUsd !== null && (
            <p className="num text-xs text-faint">{money(account.totalXpr * xprPriceUsd)}</p>
          )}
        </div>
      </div>

      {account.error && <p className="mt-3 text-xs text-loss">Could not read — {account.error}</p>}

      {!account.error && account.totalXpr === 0 && (
        <p className="mt-3 text-xs text-faint">No XPR held, staked or unstaking on this account.</p>
      )}

      {present.length > 0 && (
        <>
          <div className="mt-4 flex h-2 gap-0.5 overflow-hidden rounded-pill">
            {present.map((part) => (
              <div
                key={part.key}
                className="animate-bar-grow h-full origin-left first:rounded-l-pill last:rounded-r-pill"
                style={{
                  width: `${(part.value / account.totalXpr) * 100}%`,
                  backgroundColor: STATE_TONES[part.key],
                }}
                title={`${STATE_LABELS[part.key]}: ${formatQuantity(part.value)} XPR`}
              />
            ))}
          </div>

          <dl className="mt-3 grid gap-x-4 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
            {present.map((part) => (
              <div key={part.key} className="flex items-baseline gap-2">
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: STATE_TONES[part.key] }}
                  aria-hidden="true"
                />
                <dt className="text-xs text-faint">{STATE_LABELS[part.key]}</dt>
                <dd className="num ml-auto text-xs font-medium text-bone-dim">
                  {formatQuantity(part.value)}
                </dd>
              </div>
            ))}
          </dl>
        </>
      )}

      {(earning || idle || account.unstakingXpr > 0 || account.claimableXpr > 0) && (
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line pt-3">
          {earning && (
            <Chip icon={Check} tone="var(--color-gain)">
              Earning
            </Chip>
          )}
          {idle && (
            <Chip icon={AlertTriangle} tone="var(--color-loss)">
              Not voting — earns nothing
            </Chip>
          )}

          {account.measuredApyPct !== null && (
            <span className="text-xs text-faint">
              Measured{' '}
              <span className="num font-semibold text-gain">
                {account.measuredApyPct.toFixed(2)}%
              </span>{' '}
              a year, over the last {(account.measuredOverDays ?? 0).toFixed(1)} days
            </span>
          )}

          {account.claimableXpr > 0 && account.claimableFrom && (
            <span className="inline-flex items-center gap-1.5 text-xs text-faint">
              <Gift className="size-3.5" aria-hidden="true" />
              {new Date(account.claimableFrom).getTime() <= Date.now()
                ? 'Claimable now'
                : `Claimable ${formatUntil(account.claimableFrom)}`}
            </span>
          )}

          {account.unstakingXpr > 0 && account.unstakeReadyAt && (
            <span className="inline-flex items-center gap-1.5 text-xs text-faint">
              <Timer className="size-3.5" aria-hidden="true" />
              {formatQuantity(account.unstakingXpr)} XPR unlocks{' '}
              {formatUntil(account.unstakeReadyAt)}
            </span>
          )}
        </div>
      )}

      {account.producers.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <Vote className="size-3.5 text-faint" aria-hidden="true" />
          <span className="mr-1 text-xs text-faint">Voting for</span>
          {account.producers.map((vote) =>
            vote.url ? (
              <a
                key={vote.producer}
                href={vote.url}
                target="_blank"
                rel="noreferrer noopener"
                className="num inline-flex items-center gap-1 rounded-pill border border-line-bright px-2 py-0.5 text-[11px] text-bone-dim transition-colors hover:border-gold/50 hover:text-bone"
              >
                {vote.producer}
                <ExternalLink className="size-2.5" aria-hidden="true" />
              </a>
            ) : (
              <span
                key={vote.producer}
                className="num rounded-pill border border-line px-2 py-0.5 text-[11px] text-mute"
              >
                {vote.producer}
              </span>
            )
          )}
        </div>
      )}
    </div>
  );
}

function Chip({
  icon: Icon,
  tone,
  children,
}: {
  icon: typeof Check;
  tone: string;
  children: React.ReactNode;
}) {
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-pill border px-2 py-0.5 text-[11px] font-medium"
      style={{ borderColor: `color-mix(in srgb, ${tone} 45%, transparent)`, color: tone }}
    >
      <Icon className="size-3" aria-hidden="true" />
      {children}
    </span>
  );
}

/* ---------------------------------------------------------------- network --- */

/**
 * The protocol's own numbers, stated rather than turned into a yield.
 *
 * There is deliberately no network APY here — see `xprStaking.ts` for why the
 * obvious derivation is measurably wrong. The distribution size and the stake it
 * is shared across are facts; the rate a reader wants is on their own card,
 * measured from what actually landed.
 */
function NetworkFacts({ network }: { network: XprStakingNetwork }) {
  const qualifiedShare =
    network.totalStakedXpr > 0 ? (network.qualifiedStakedXpr / network.totalStakedXpr) * 100 : null;

  const facts = [
    {
      icon: Lock,
      label: 'Staked network-wide',
      value: `${formatQuantity(Math.round(network.totalStakedXpr))} XPR`,
      note:
        qualifiedShare === null
          ? undefined
          : `${qualifiedShare.toFixed(1)}% of it votes and earns, across ${network.qualifiedVoters.toLocaleString()} accounts`,
    },
    {
      icon: Gift,
      label: 'Each distribution',
      value: `${formatQuantity(Math.round(network.poolPerCycleXpr))} XPR`,
      note: `Shared by stake, every ${formatDuration(network.cycleSeconds)}`,
    },
    {
      icon: Clock,
      label: 'Next distribution',
      value: formatUntil(network.nextDistributionAt) ?? '—',
      note: `Claims allowed once every ${formatDuration(network.claimIntervalSeconds)}`,
    },
  ];

  return (
    <div className="grid gap-4 border-t border-line pt-4 sm:grid-cols-3">
      {facts.map((fact) => (
        <div key={fact.label} className="flex gap-2.5">
          <fact.icon className="mt-0.5 size-3.5 shrink-0 text-faint" aria-hidden="true" />
          <div className="min-w-0">
            <p className="text-xs text-faint">{fact.label}</p>
            <p className={cn('num mt-0.5 text-sm font-semibold text-bone-dim')}>{fact.value}</p>
            {fact.note && <p className="mt-0.5 text-xs leading-relaxed text-faint">{fact.note}</p>}
          </div>
        </div>
      ))}
    </div>
  );
}
