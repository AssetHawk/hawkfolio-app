/**
 * LOAN locked for sLOAN, as a section of the XPR DeFi page.
 *
 * The design follows from what a lock actually is. Locking LOAN is not a balance
 * that earns — it is a *commitment with a date on it*, weighted by how long you
 * committed for. So the two facts each row leads with are the date it comes back
 * and the multiplier it bought, and everything else is secondary.
 *
 * Tranches are never merged. A holder with a 4× lock running to 2029 and a 1.1×
 * lock that expired last year has two completely different positions, and one of
 * them is asking to be dealt with. Merging them into "650,000 LOAN staked"
 * would hide precisely the actionable half.
 *
 * Expired tranches are called out with a chip, not with a colour alarm. Money you
 * can now withdraw is not a warning — there is nothing wrong — it is simply
 * something you may not have noticed. Gold is the app's only accent and it means
 * "interactive/brand", so the chip is `bone` on `navy-lift`.
 */

import { Info, Lock, LockOpen } from 'lucide-react';
import { formatQuantity } from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import type { LoanLock, LoanStakingOverview, LoanStakingPosition } from '@/shared/portfolio';

/** Locked value. Functional, not decorative — never gold, never gain-green. */
const LOCK_TONE = 'var(--color-class-crypto)';

/** How long until it unlocks, in the units a person would actually say. */
function formatRemaining(days: number): string {
  if (days <= 0) return 'Unlocked';
  if (days < 1) return 'Under a day';
  if (days < 2) return '1 day';
  if (days < 60) return `${Math.round(days)} days`;
  if (days < 730) return `${Math.round(days / 30.44)} months`;
  return `${(days / 365.25).toFixed(1)} years`;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function formatTerm(days: number): string {
  if (days < 60) return `${Math.round(days)}-day term`;
  if (days < 730) return `${Math.round(days / 30.44)}-month term`;
  return `${(days / 365.25).toFixed(1)}-year term`;
}

export default function LoanStakingSection({
  staking,
  delay = 0,
}: {
  staking: LoanStakingOverview;
  delay?: number;
}) {
  const money = useMoney();
  if (staking.error) {
    return (
      <Section delay={delay}>
        <Heading count={0} />
        <p className="text-sm text-loss">LOAN staking could not be read — {staking.error}</p>
      </Section>
    );
  }

  const positions = staking.positions;
  if (positions.length === 0) return null;

  const locks = positions.flatMap((p) => p.locks);
  let totalLoan = 0;
  let totalSloan = 0;
  let unlockableLoan = 0;
  let valueUsd = 0;
  let anyValued = false;
  for (const position of positions) {
    totalLoan += position.totalLoan;
    totalSloan += position.totalSloan;
    unlockableLoan += position.unlockableLoan;
    if (position.valueUsd !== null) {
      valueUsd += position.valueUsd;
      anyValued = true;
    }
  }

  // Weighted, not averaged: a 4× on a million and a 1× on ten are not "2.5×".
  const blendedMultiplier = totalLoan > 0 ? totalSloan / totalLoan : 0;
  const multiAccount = positions.length > 1;

  return (
    <Section delay={delay}>
      <Heading count={locks.length} />

      <p className="max-w-2xl text-sm leading-relaxed text-mute">
        Locking LOAN mints sLOAN against it, at a multiplier set by how long you commit for
        {staking.program &&
          ` — ${staking.program.minMultiplier}× for ${formatTerm(staking.program.minTermDays)}, up to ${staking.program.maxMultiplier}× for ${formatTerm(staking.program.maxTermDays)}`}
        . The sLOAN is what carries weight in farm rewards and governance; the LOAN itself stays
        yours and comes back when the term ends.
      </p>

      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        <Figure
          label="Locked"
          value={formatQuantity(totalLoan)}
          note="LOAN"
          tone={LOCK_TONE}
        />
        <Figure
          label="Value"
          value={anyValued ? money(valueUsd) : '—'}
          note={
            anyValued
              ? 'At the Metal X pool rate'
              : 'No usable pool quote — counted, not valued'
          }
        />
        <Figure
          label="sLOAN held"
          value={formatQuantity(totalSloan)}
          note={blendedMultiplier > 0 ? `${blendedMultiplier.toFixed(2)}× blended weight` : undefined}
        />
        <Figure
          label="Unlocked"
          value={unlockableLoan > 0 ? formatQuantity(unlockableLoan) : '—'}
          note={
            unlockableLoan > 0
              ? 'LOAN past its term — withdrawable now'
              : 'Nothing has reached its term'
          }
        />
      </div>

      <div className="flex flex-col gap-3">
        {positions.map((position, index) => (
          <PositionCard
            key={position.walletId || position.address}
            position={position}
            index={index}
            multiAccount={multiAccount}
          />
        ))}
      </div>

      <Provenance priced={staking.priced} unstakingEnabled={staking.program?.unstakingEnabled} />
    </Section>
  );
}

function Heading({ count }: { count: number }) {
  return (
    <h2 className="flex items-center gap-2 text-base font-semibold text-bone">
      <Lock className="size-4 text-mute" aria-hidden="true" />
      LOAN staking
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
    /* Anchor for the overview's "LOAN is unlocked" row. On the wrapper, so the
       link lands whether or not there are locks to list. */
    <section
      id="loan-staking"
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

function PositionCard({
  position,
  index,
  multiAccount,
}: {
  position: LoanStakingPosition;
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

      {position.locks.map((lock) => (
        <LockRow key={lock.index} lock={lock} />
      ))}
    </div>
  );
}

function LockRow({ lock }: { lock: LoanLock }) {
  const money = useMoney();
  return (
    <div className="flex flex-col gap-3 border-t border-line pt-4 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="flex flex-wrap items-baseline gap-2">
          <p className="num text-sm font-semibold text-bone">
            {formatQuantity(lock.loan)} LOAN
          </p>
          {lock.multiplier > 0 && (
            <span className="num text-xs text-mute">{lock.multiplier.toFixed(2)}×</span>
          )}
          {lock.unlockable && (
            <span className="inline-flex items-center gap-1 rounded-pill bg-navy-lift px-2 py-0.5 text-xs text-bone-dim">
              <LockOpen className="size-3" aria-hidden="true" />
              Withdrawable
            </span>
          )}
        </div>
        <div className="text-right">
          <p className="num text-base font-semibold text-bone">
            {lock.valueUsd === null ? '—' : money(lock.valueUsd)}
          </p>
          {lock.xprEquivalent !== null && (
            <p className="num text-xs text-faint">{formatQuantity(lock.xprEquivalent)} XPR</p>
          )}
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-4">
        <Stat
          label={lock.unlockable ? 'Unlocked' : 'Unlocks'}
          value={formatDate(lock.unlocksAt)}
          note={formatRemaining(lock.daysRemaining)}
        />
        <Stat label="Locked" value={formatDate(lock.lockedAt)} note={formatTerm(lock.termDays)} />
        <Stat label="sLOAN minted" value={formatQuantity(lock.sloan)} />
        <Stat label="Tranche" value={`#${lock.index}`} note="On lock.token" />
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

function Provenance({
  priced,
  unstakingEnabled,
}: {
  priced: boolean;
  unstakingEnabled?: boolean;
}) {
  return (
    <div className="flex gap-3 rounded-lg border border-line bg-navy-light px-3.5 py-2.5">
      <Info className="mt-0.5 size-3.5 shrink-0 text-faint" aria-hidden="true" />
      <p className="text-xs leading-relaxed text-mute">
        <span className="font-semibold text-bone-dim">
          {priced ? 'Counted in your net worth.' : 'Counted, not valued.'}
        </span>{' '}
        Read from the <span className="num">lock.token</span> contract, one row per lock. The LOAN is
        held by that contract rather than by your account, so a plain balance check reports zero —
        which is why this was invisible until now.{' '}
        {priced
          ? 'Held in your portfolio as LOAN, priced per unit at the Metal X pool rate and counted once. The sLOAN minted against it is deliberately left unvalued wherever it appears, because it is a receipt for this same LOAN and pricing both would count it twice.'
          : 'No Metal X pool can price LOAN right now, so the quantities above stand alone. A dollar figure would be invented.'}
        {unstakingEnabled === false && (
          <> Unstaking is currently disabled on the contract, so a term that has ended may not be
          withdrawable yet.</>
        )}
      </p>
    </div>
  );
}
