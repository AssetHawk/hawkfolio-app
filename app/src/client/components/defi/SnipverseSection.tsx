/**
 * SNIPS on Snipverse, as a section of the XPR DeFi page.
 *
 * Held and staked SNIPS lead, in dollars: both are balances a contract keeps
 * and the pool can price. Unclaimed staking rewards come last and carry no
 * dollar figure at all, because `snipstke` settles a stake's reward only when
 * the account touches it — so the number is a floor of known age rather than a
 * balance, and a dollar sign is this app saying "we stand behind this".
 *
 * Locked is a line under the stake, never a fourth figure. It is part of the
 * staked amount already on screen, and putting it beside that amount would read
 * as more money than there is.
 */

import { Coins, Info } from 'lucide-react';
import SnipsPriceLine from './SnipsPriceLine';
import { formatQuantity } from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import type { SnipverseAccount, SnipverseOverview } from '@/shared/portfolio';

/** Token value. Functional, not decorative — never gold, never gain-green. */
const SNIPS_TONE = 'var(--color-class-crypto)';

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export default function SnipverseSection({
  snipverse,
  delay = 0,
}: {
  snipverse: SnipverseOverview;
  delay?: number;
}) {
  const money = useMoney();
  if (snipverse.error) {
    return (
      <Section delay={delay}>
        <Heading count={0} />
        <p className="text-sm text-loss">SNIPS could not be read — {snipverse.error}</p>
      </Section>
    );
  }

  const accounts = snipverse.accounts;
  if (accounts.length === 0) return null;

  let liquid = 0;
  let staked = 0;
  let locked = 0;
  let valueUsd = 0;
  let anyValued = false;
  let rewards = 0;
  let stakeCount = 0;
  let nextUnlockAt: string | null = null;
  for (const account of accounts) {
    liquid += account.liquid;
    staked += account.staked;
    locked += account.locked;
    rewards += account.rewards;
    stakeCount += account.stakeCount;
    if (account.valueUsd !== null) {
      valueUsd += account.valueUsd;
      anyValued = true;
    }
    // The soonest unlock across every account: the one date a holder can act on.
    if (account.nextUnlockAt && (!nextUnlockAt || account.nextUnlockAt < nextUnlockAt)) {
      nextUnlockAt = account.nextUnlockAt;
    }
  }

  const multiAccount = accounts.length > 1;
  const usdPerSnips = snipverse.price.usdPerSnips;

  return (
    <Section delay={delay}>
      <Heading count={accounts.length} />

      <p className="max-w-2xl text-sm leading-relaxed text-mute">
        SNIPS is the token behind Snipverse. What sits in your wallet is spendable now; what is
        staked is held by the <span className="num">snipstke</span> contract
        {snipverse.aprPct !== null && ` at a current ${snipverse.aprPct}% APY`}
        {snipverse.minStakeDays !== null &&
          `, over lock terms from ${Math.round(snipverse.minStakeDays)} days`}
        {snipverse.maxMultiplier !== null && ` up to a ${snipverse.maxMultiplier}× multiplier`}
        .{snipverse.suspended && ' Staking is currently paused on the contract.'}
      </p>

      {/* Staking is keyed by XPR account, and the account you post from on
          Snipverse need not be the one you added here. Worth one line: a flat
          zero otherwise reads as "you have no stake" when it may mean "you have
          not shown us the account holding it". */}
      {staked === 0 && liquid > 0 && (
        <p className="max-w-2xl text-sm leading-relaxed text-mute">
          No stake is recorded on <span className="num">snipstke</span> for
          {accounts.length > 1 ? ' these accounts' : ' this account'}. If you stake from a different
          XPR account, add that account as a wallet and its stake will appear here.
        </p>
      )}

      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        <Figure
          label="Held"
          value={formatQuantity(liquid)}
          note="SNIPS in your wallet"
          tone={SNIPS_TONE}
        />
        <Figure
          label="Staked"
          value={formatQuantity(staked)}
          note={
            locked > 0
              ? `${formatQuantity(locked)} still locked${
                  nextUnlockAt ? `, next frees ${formatDate(nextUnlockAt)}` : ''
                }`
              : staked > 0
                ? `Held by snipstke${stakeCount > 1 ? ` across ${stakeCount} stakes` : ''}, unlocked`
                : 'No stake on snipstke for this account'
          }
        />
        <Figure
          label="Value"
          value={anyValued ? money(valueUsd) : '—'}
          note={
            anyValued
              ? usdPerSnips !== null
                ? `At $${usdPerSnips.toFixed(6)} per SNIPS`
                : 'At the Metal X pool rate'
              : (snipverse.price.reason ?? 'No usable pool quote — counted, not valued')
          }
        />
        {/* "Staking rewards", not "earnings": what you earn for posting on
            Snipverse never touches the chain until you withdraw it, and this
            figure is only the staking side. See the note below. */}
        <Figure
          label="Staking rewards"
          value={rewards > 0 ? formatQuantity(rewards) : '—'}
          note={
            rewards > 0
              ? 'Settled and unclaimed. Not counted in net worth.'
              : 'Nothing settled — the contract totals a stake only when you touch it'
          }
        />
      </div>

      <SnipsPriceLine points={snipverse.priceHistory} />

      <div className="flex flex-col gap-3">
        {accounts.map((account, index) => (
          <AccountCard
            key={account.walletId || account.account}
            account={account}
            index={index}
            multiAccount={multiAccount}
          />
        ))}
      </div>

      <Provenance priced={anyValued} pool={snipverse.price.pool} />
    </Section>
  );
}

function Heading({ count }: { count: number }) {
  return (
    <h2 className="flex items-center gap-2 text-base font-semibold text-bone">
      <Coins className="size-4 text-mute" aria-hidden="true" />
      SNIPS on Snipverse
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
      id="snipverse"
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

/* --------------------------------------------------------------- account --- */

function AccountCard({
  account,
  index,
  multiAccount,
}: {
  account: SnipverseAccount;
  index: number;
  multiAccount: boolean;
}) {
  const money = useMoney();
  if (account.error) {
    return (
      <div className="rounded-lg border border-loss-deep bg-loss/10 px-4 py-3 text-sm text-loss">
        <span className="num">{account.account}</span> — {account.error}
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
          <p className="text-sm font-medium text-bone">{account.label}</p>
          <p className="num text-xs text-faint">{account.account}</p>
        </div>
      )}

      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="num text-sm font-semibold text-bone">
          {formatQuantity(account.liquid + account.staked)} SNIPS
        </p>
        <div className="text-right">
          <p className="num text-base font-semibold text-bone">
            {account.valueUsd === null ? '—' : money(account.valueUsd)}
          </p>
          {account.xprEquivalent !== null && (
            <p className="num text-xs text-faint">{formatQuantity(account.xprEquivalent)} XPR</p>
          )}
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-4">
        <Stat label="Held" value={formatQuantity(account.liquid)} note="Spendable now" />
        <Stat
          label="Staked"
          value={formatQuantity(account.staked)}
          note={
            account.locked > 0
              ? `${formatQuantity(account.locked)} locked${
                  account.nextUnlockAt ? ` to ${formatDate(account.nextUnlockAt)}` : ''
                }`
              : account.stakeCount > 0
                ? `${account.stakeCount} stake${account.stakeCount === 1 ? '' : 's'}, unlocked`
                : undefined
          }
        />
        <Stat
          label="Staking rewards"
          value={account.rewards > 0 ? formatQuantity(account.rewards) : '—'}
          note={account.updatedAt ? `Settled to ${formatDate(account.updatedAt)}` : undefined}
        />
        <Stat
          label="Level"
          value={account.level === null ? '—' : String(account.level)}
          note={account.level === null ? 'Below tier 1' : 'Snipverse tier'}
        />
      </div>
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

function Provenance({ priced, pool }: { priced: boolean; pool: string }) {
  return (
    <div className="flex gap-3 rounded-lg border border-line bg-navy-light px-3.5 py-2.5">
      <Info className="mt-0.5 size-3.5 shrink-0 text-faint" aria-hidden="true" />
      <p className="text-xs leading-relaxed text-mute">
        <span className="font-semibold text-bone-dim">
          {priced ? 'Held and staked SNIPS are counted in your net worth.' : 'Counted, not valued.'}
        </span>{' '}
        Balances come from the <span className="num">snipcoins</span> token and the{' '}
        <span className="num">snipstke</span> contract. SNIPS has no exchange listing, so the price
        is the reserve ratio of the <span className="num">{pool}</span> pool on Metal X, converted at
        the same XPR rate the rest of Hawkfolio uses.{' '}
        {priced
          ? 'Locked SNIPS is part of the staked figure, not an addition to it.'
          : 'No pool can price SNIPS right now, so the quantities above stand alone. A dollar figure would be invented.'}{' '}
        Staking rewards are left out of net worth on purpose: the contract settles a stake's reward
        only when you touch that stake, so the figure is a floor of known age rather than a live
        balance.{' '}
        <span className="font-semibold text-bone-dim">
          What you earn for posting on Snipverse is not on this page.
        </span>{' '}
        The <span className="num">snipsrewards</span> contract that pays it out has no tables at all
        — Snipverse keeps that ledger in its own systems and only touches the chain when you
        withdraw — so there is nothing here to read. Withdraw it and it lands in the held figure
        above.
      </p>
    </div>
  );
}
