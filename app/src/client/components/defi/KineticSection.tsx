/**
 * Kinetic Market lending, as a section of the Flare DeFi page.
 *
 * Three things drive the design, and each comes from what Compound lending
 * actually is rather than from what looks tidy.
 *
 * **Borrow limit is the headline, not value.** A supplier with no debt is in no
 * danger and needs one number; a borrower needs to know how much of their limit
 * is spent, because that is the distance between them and a liquidation. So the
 * summary changes shape depending on whether anything is owed, and the used bar
 * only appears when there is something to use.
 *
 * **Isolated markets are shown apart.** Collateral in Kinetic's FXRP market
 * cannot support a borrow in the main one — `getAccountLiquidity` is a
 * per-market call for exactly that reason. Merging them would print a borrow
 * limit that exists nowhere.
 *
 * **Supplied but not enabled is said out loud.** A deposit that never called
 * `enterMarkets` still earns interest but backs no borrowing, and Kinetic
 * reports zero liquidity for it. Rendering that as "no headroom" would read as
 * a warning; it is a switch that was never flipped.
 */

import { AlertTriangle, Landmark } from 'lucide-react';
import { formatQuantity } from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import type {
  KineticMarketGroup,
  KineticMarketRow,
  KineticOverview,
  KineticWalletPosition,
} from '@/shared/portfolio';

export default function KineticSection({
  data,
  delay = 0,
}: {
  /**
   * Handed down rather than fetched here. It arrives inside the Flare overview
   * because the history recorder has to write the same dollars this section
   * prints — see `FlareStakingOverview.kinetic`.
   */
  data: KineticOverview | null;
  delay?: number;
}) {
  const money = useMoney();
  const positions = (data?.positions ?? []).filter(
    (position) => position.groups.length > 0 || position.error
  );
  if (positions.length === 0) return null;

  const suppliedUsd = positions.reduce((sum, position) => sum + position.suppliedUsd, 0);
  const borrowedUsd = positions.reduce((sum, position) => sum + position.borrowedUsd, 0);
  const multiAddress = positions.length > 1;

  return (
    <section
      id="kinetic"
      className="animate-rise flex scroll-mt-20 flex-col gap-5 rounded-xl border border-line bg-navy p-5 sm:p-6"
      style={{ animationDelay: `${delay}ms` }}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-bone">
          <Landmark className="size-4 text-mute" aria-hidden="true" />
          Kinetic lending
        </h2>
        <p className="text-xs text-faint">Kinetic Market</p>
      </div>

      <p className="max-w-2xl text-sm leading-relaxed text-mute">
        Tokens supplied to Kinetic earn interest and can back borrowing. The deposit is held by the
        protocol rather than by your wallet, so it is invisible to an ordinary balance check — what
        you see here is the amount your kTokens would redeem for today, interest included.
      </p>

      <div className="grid gap-5 sm:grid-cols-3">
        <Figure
          label="Supplied"
          value={suppliedUsd > 0 ? money(suppliedUsd) : '—'}
          note="What your kTokens redeem for now"
        />
        <Figure
          label="Borrowed"
          value={borrowedUsd > 0 ? money(borrowedUsd) : '—'}
          note={borrowedUsd > 0 ? 'Interest accrued to this block' : 'Nothing owed'}
          tone={borrowedUsd > 0 ? 'var(--color-bone)' : undefined}
        />
        <Figure
          label="Net"
          value={money(suppliedUsd - borrowedUsd)}
          note="Supplied less borrowed"
        />
      </div>

      <div className="flex flex-col gap-3">
        {positions.map((position, index) => (
          <WalletCard
            key={position.walletId}
            position={position}
            index={index}
            multiAddress={multiAddress}
          />
        ))}
      </div>

      <Provenance overview={data!} />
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

/* --------------------------------------------------------------- address --- */

function WalletCard({
  position,
  index,
  multiAddress,
}: {
  position: KineticWalletPosition;
  index: number;
  multiAddress: boolean;
}) {
  if (position.error) {
    return (
      <div className="rounded-lg border border-loss-deep bg-loss/10 px-4 py-3 text-sm text-loss">
        <span className="num">{shorten(position.address)}</span> — {position.error}
      </div>
    );
  }

  return (
    <div
      className="animate-tile-in flex flex-col gap-4 rounded-lg border border-line bg-navy-light p-4 transition-colors hover:border-line-bright sm:p-5"
      style={{ animationDelay: `${index * 50}ms` }}
    >
      {multiAddress && (
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-sm font-medium text-bone">{position.label}</p>
          <p className="num text-xs text-faint">{shorten(position.address)}</p>
        </div>
      )}

      {position.groups.map((group) => (
        <MarketGroup key={group.label ?? 'main'} group={group} />
      ))}
    </div>
  );
}

/* ---------------------------------------------------------------- market --- */

function MarketGroup({ group }: { group: KineticMarketGroup }) {
  const money = useMoney();
  const usedPct =
    group.borrowLimitUsd && group.borrowLimitUsd > 0
      ? Math.min(100, (group.borrowedUsd / group.borrowLimitUsd) * 100)
      : null;
  const liquidatable = group.shortfallUsd > 0;

  return (
    <div className="flex flex-col gap-3.5 border-t border-line pt-4 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="flex flex-wrap items-baseline gap-2">
          <p className="text-sm font-semibold text-bone">
            {group.label ? `${group.label} market` : 'Main market'}
          </p>
          {group.label && (
            <span className="rounded-pill bg-navy-lift px-2 py-0.5 text-[11px] text-mute">
              Isolated
            </span>
          )}
        </div>
        {liquidatable && (
          <span className="rounded-pill bg-loss/15 px-2 py-0.5 text-[11px] font-medium text-loss">
            Liquidatable now
          </span>
        )}
      </div>

      {group.borrowedUsd > 0 ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs">
            <span className="text-faint">
              {usedPct === null ? (
                'Borrow limit unavailable'
              ) : (
                <>
                  <span className="num text-mute">{usedPct.toFixed(1)}%</span> of borrow limit used
                </>
              )}
            </span>
            <span className="num text-faint">
              {money(group.borrowedUsd)}
              {group.borrowLimitUsd !== null && ` of ${money(group.borrowLimitUsd)}`}
            </span>
          </div>
          {usedPct !== null && (
            <div className="h-1.5 overflow-hidden rounded-pill bg-navy-lift">
              <div
                className="h-full rounded-pill transition-[width] duration-500"
                style={{
                  width: `${Math.max(usedPct, 1)}%`,
                  background:
                    usedPct >= 90 || liquidatable
                      ? 'var(--color-loss)'
                      : usedPct >= 75
                        ? 'var(--color-gold)'
                        : 'var(--color-gain)',
                }}
              />
            </div>
          )}
        </div>
      ) : (
        <p className="text-xs leading-relaxed text-faint">
          Nothing borrowed here, so nothing can be liquidated.
        </p>
      )}

      <div className="flex flex-col gap-2">
        {group.rows.map((row) => (
          <MarketRow key={row.kToken} row={row} />
        ))}
      </div>
    </div>
  );
}

function MarketRow({ row }: { row: KineticMarketRow }) {
  const money = useMoney();
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="text-sm font-medium text-bone">{row.symbol}</span>
        {row.borrowed > 0 && (
          <span className="rounded-pill bg-navy-lift px-2 py-0.5 text-[11px] text-mute">
            Borrowed
          </span>
        )}
        {row.supplied > 0 && !row.collateralEnabled && (
          <span className="rounded-pill bg-navy-lift px-2 py-0.5 text-[11px] text-mute">
            Not used as collateral
          </span>
        )}
        {row.supplied > 0 && row.collateralEnabled && row.collateralFactorPct !== null && (
          <span className="num rounded-pill bg-navy-lift px-2 py-0.5 text-[11px] text-mute">
            {row.collateralFactorPct.toFixed(0)}% collateral
          </span>
        )}
      </div>
      <div className="flex items-baseline gap-3">
        <span className="num text-xs text-faint">
          {row.supplied > 0 && `${formatQuantity(row.supplied)} supplied`}
          {row.supplied > 0 && row.borrowed > 0 && ' · '}
          {row.borrowed > 0 && `${formatQuantity(row.borrowed)} owed`}
        </span>
        <span
          className="num text-sm font-semibold"
          style={{
            color: row.borrowed > 0 && row.supplied === 0 ? 'var(--color-loss)' : 'var(--color-bone)',
          }}
        >
          {row.priceUsd === null
            ? '—'
            : money((row.suppliedUsd ?? 0) - (row.borrowedUsd ?? 0))}
        </span>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------ provenance --- */

function Provenance({ overview }: { overview: KineticOverview }) {
  const unfed = overview.positions
    .flatMap((position) => position.groups)
    .flatMap((group) => group.rows)
    .filter((row) => !row.hasOwnFeed)
    .map((row) => row.symbol);
  const unique = [...new Set(unfed)];

  const notes = [
    `Read live from Kinetic’s markets on the C-Chain. Dollar figures use ${overview.priceSource}, not this app’s price feed, because the oracle is what decides liquidation — so these totals can differ by a cent or two from your dashboard.`,
    'Supplied amounts include interest earned: Kinetic stores your position as kTokens, and what they redeem for grows with every block.',
  ];
  if (unique.length > 0) {
    notes.push(
      `${unique.join(', ')} ${unique.length === 1 ? 'has' : 'have'} no price feed this app trusts, so ${
        unique.length === 1 ? 'that position is' : 'those positions are'
      } counted in tokens only and left out of net worth. A guessed price would be worse than a blank.`
    );
  }

  return (
    <div className="flex gap-2.5 border-t border-line pt-4">
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-faint" aria-hidden="true" />
      <div className="flex flex-col gap-1.5">
        {notes.map((note) => (
          <p key={note} className="text-xs leading-relaxed text-faint">
            {note}
          </p>
        ))}
        <p className="text-xs leading-relaxed text-faint">
          Read at {new Date(overview.readAt).toLocaleTimeString()}.
        </p>
      </div>
    </div>
  );
}

function shorten(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}
