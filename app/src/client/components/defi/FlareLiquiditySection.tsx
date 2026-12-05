/**
 * Concentrated-liquidity positions on Flare DEXes, as a section of the Flare
 * DeFi page.
 *
 * Two things drive the design, and both come from what a V3 position actually
 * is rather than from what looks tidy.
 *
 * **Range is the headline, not value.** A concentrated-liquidity position that
 * has drifted out of its range has silently stopped earning and has converted
 * entirely into whichever token was falling. That is the thing an LP needs to
 * see from across the room, so every position gets a range bar with a marker
 * for the current price, and out-of-range positions are labelled in loss red
 * even when they are worth something. A dollar figure cannot express it: an
 * out-of-range position and a healthy one can be worth exactly the same.
 *
 * **Unrecognised tokens are shown as addresses and nothing else.** Some of the
 * positions on a real account can be airdropped phishing lures whose token names
 * are the attacker's domain — see `flarePools.ts`. The server refuses to send
 * their text, so this section renders the hex address, values them at nothing,
 * keeps them out of every total, and folds them into a collapsed block that
 * explains why. Silently dropping them would be worse: the user can see them
 * in any block explorer, and an unexplained absence reads as a bug.
 */

import { useState } from 'react';
import { AlertTriangle, ChevronDown, Layers, ShieldAlert } from 'lucide-react';
import { cn } from '@/client/lib/utils';
import { useMoney } from '@/client/lib/currency';
import { formatQuantity } from '@/client/lib/format';
import type {
  FlarePoolPosition,
  FlarePoolToken,
  FlarePoolWallet,
  FlarePoolsOverview,
} from '@/shared/portfolio';

/** One tone per side of a pool. Neither is a gain or a loss; never gold. */
const SIDE_TONES = ['var(--color-class-crypto)', 'var(--color-class-stock)'] as const;

export default function FlareLiquiditySection({
  pools,
  delay = 0,
}: {
  pools: FlarePoolsOverview;
  delay?: number;
}) {
  const money = useMoney();
  const wallets = pools.wallets.filter(
    (wallet) => wallet.positions.length > 0 || wallet.closedCount > 0 || wallet.error
  );
  if (wallets.length === 0) return null;

  const positions = wallets.flatMap((wallet) => wallet.positions);
  const open = positions.filter((position) => position.verified);
  // An address that failed to read still renders: a silent absence is
  // indistinguishable from "you have no positions", which is the one wrong
  // answer this section must never give.
  const anyError = wallets.some((wallet) => wallet.error);
  if (open.length === 0 && pools.unverifiedCount === 0 && !anyError) return null;

  const inRange = open.filter((position) => position.inRange).length;
  const closed = wallets.reduce((sum, wallet) => sum + wallet.closedCount, 0);
  const totalUsd = wallets.reduce((sum, wallet) => sum + wallet.valueUsd, 0);
  const multiAddress = wallets.length > 1;

  return (
    /* Anchor for the overview's out-of-range rows. */
    <section
      id="flare-pools"
      className="animate-rise flex scroll-mt-20 flex-col gap-5 rounded-xl border border-line bg-navy p-5 sm:p-6"
      style={{ animationDelay: `${delay}ms` }}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-bone">
          <Layers className="size-4 text-mute" aria-hidden="true" />
          Liquidity pools
          {open.length > 0 && (
            <span className="num rounded-pill bg-navy-lift px-2 py-0.5 text-xs font-normal text-mute">
              {open.length}
            </span>
          )}
        </h2>
        <p className="text-xs text-faint">Enosys DEX · SparkDEX</p>
      </div>

      <p className="max-w-2xl text-sm leading-relaxed text-mute">
        Concentrated liquidity supplied to a Flare DEX. Each position earns swap fees only while the
        pool trades inside its range — outside it, the position has converted entirely to one token
        and stopped earning. Both tokens stay yours; this is a share of a pool, not a deposit.
      </p>

      <div className="grid gap-5 sm:grid-cols-3">
        <Figure
          label="Liquidity value"
          value={totalUsd > 0 ? money(totalUsd) : '—'}
          note={totalUsd > 0 ? 'Both sides, at today’s pool price' : 'Nothing priceable open'}
        />
        <Figure
          label="Open positions"
          value={String(open.length)}
          note={
            open.length === 0
              ? undefined
              : `${inRange} in range · ${open.length - inRange} out of range`
          }
          tone={open.length > 0 && inRange === 0 ? 'var(--color-loss)' : undefined}
        />
        <Figure
          label="Closed"
          value={String(closed)}
          note={closed > 0 ? 'Withdrawn — the NFT was kept, the liquidity was not' : undefined}
        />
      </div>

      <div className="flex flex-col gap-3">
        {wallets.map((wallet, index) => (
          <WalletCard
            key={wallet.walletId || wallet.address}
            wallet={wallet}
            index={index}
            multiAddress={multiAddress}
          />
        ))}
      </div>

      <Provenance pools={pools} />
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
  wallet,
  index,
  multiAddress,
}: {
  wallet: FlarePoolWallet;
  index: number;
  multiAddress: boolean;
}) {
  if (wallet.error) {
    return (
      <div className="rounded-lg border border-loss-deep bg-loss/10 px-4 py-3 text-sm text-loss">
        <span className="num">{shorten(wallet.address)}</span> — {wallet.error}
      </div>
    );
  }

  const verified = wallet.positions.filter((position) => position.verified);
  const unverified = wallet.positions.filter((position) => !position.verified);
  if (verified.length === 0 && unverified.length === 0 && wallet.closedCount === 0) return null;

  return (
    <div
      className="animate-tile-in flex flex-col gap-4 rounded-lg border border-line bg-navy-light p-4 transition-colors hover:border-line-bright sm:p-5"
      style={{ animationDelay: `${index * 50}ms` }}
    >
      {multiAddress && (
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-sm font-medium text-bone">{wallet.label}</p>
          <p className="num text-xs text-faint">{shorten(wallet.address)}</p>
        </div>
      )}

      {verified.length === 0 && (
        <p className="text-sm text-faint">
          {wallet.closedCount > 0
            ? `No open liquidity. ${wallet.closedCount} position NFT${
                wallet.closedCount === 1 ? '' : 's'
              } here ${wallet.closedCount === 1 ? 'has' : 'have'} been withdrawn.`
            : 'No open liquidity.'}
        </p>
      )}

      {verified.map((position) => (
        <PositionRow key={`${position.venue}-${position.tokenId}`} position={position} />
      ))}

      {unverified.length > 0 && <Unverified positions={unverified} />}
    </div>
  );
}

/* -------------------------------------------------------------- position --- */

function PositionRow({ position }: { position: FlarePoolPosition }) {
  const money = useMoney();
  const pair = `${position.token0.symbol}/${position.token1.symbol}`;

  return (
    <div className="flex flex-col gap-3.5 border-t border-line pt-4 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="flex flex-wrap items-baseline gap-2">
          <p className="text-sm font-semibold text-bone">{pair}</p>
          <span className="rounded-pill bg-navy-lift px-2 py-0.5 text-[11px] text-mute">
            {position.venue}
          </span>
          <span className="num rounded-pill bg-navy-lift px-2 py-0.5 text-[11px] text-mute">
            {position.feePct}% fee
          </span>
          <span className="num text-xs text-faint">#{position.tokenId}</span>
        </div>
        <div className="flex items-baseline gap-2.5">
          <span
            className={cn(
              'rounded-pill px-2 py-0.5 text-[11px] font-medium',
              position.inRange ? 'bg-gain/15 text-gain' : 'bg-loss/15 text-loss'
            )}
          >
            {position.inRange ? 'In range' : 'Out of range'}
          </span>
          <span className="num text-sm font-semibold text-bone">
            {position.valueUsd === null ? '—' : money(position.valueUsd)}
          </span>
        </div>
      </div>

      <RangeBar position={position} />

      <div className="grid gap-3 sm:grid-cols-2">
        <Side token={position.token0} tone={SIDE_TONES[0]} />
        <Side token={position.token1} tone={SIDE_TONES[1]} />
      </div>

      {!position.inRange && (
        <p className="text-xs leading-relaxed text-faint">
          Earning nothing until the pool trades back inside this range.
        </p>
      )}
    </div>
  );
}

/**
 * The range, drawn.
 *
 * Ticks are a log scale of price, so a linear bar over ticks is a *correct*
 * picture of relative price distance — which is why the numbers themselves are
 * never printed. A tick is meaningless to read; the picture is not.
 */
function RangeBar({ position }: { position: FlarePoolPosition }) {
  const { tickLower, tickUpper, currentTick, inRange } = position;
  const low = Math.min(tickLower, currentTick);
  const high = Math.max(tickUpper, currentTick);
  const pad = Math.max((high - low) * 0.12, 1);
  const from = low - pad;
  const span = high + pad - from;
  const at = (tick: number) => ((tick - from) / span) * 100;

  const left = at(tickLower);
  const width = Math.max(at(tickUpper) - left, 0.8);
  const marker = at(currentTick);

  return (
    <div className="relative h-6">
      <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-pill bg-navy-deep" />
      <div
        className="absolute top-1/2 h-1 -translate-y-1/2 rounded-pill transition-all duration-500"
        style={{
          left: `${left}%`,
          width: `${width}%`,
          background: inRange ? 'var(--color-gain)' : 'var(--color-line-bright)',
        }}
      />
      <div
        className="absolute top-0 h-6 w-0.5 rounded-pill transition-all duration-500"
        style={{
          left: `${marker}%`,
          background: inRange ? 'var(--color-bone)' : 'var(--color-loss)',
        }}
        title="Pool price now"
      />
    </div>
  );
}

function Side({ token, tone }: { token: FlarePoolToken; tone: string }) {
  const money = useMoney();
  return (
    <div className="rounded-lg border border-line bg-navy p-3">
      <div className="flex items-center gap-2">
        <span className="size-2 rounded-pill" style={{ background: tone }} aria-hidden="true" />
        <p className="text-xs text-mute">{token.symbol}</p>
      </div>
      <p className="num mt-1.5 text-base font-semibold text-bone">
        {formatQuantity(token.amount)}
      </p>
      <p className="num mt-0.5 text-xs text-faint">
        {token.valueUsd === null ? 'no price feed' : money(token.valueUsd)}
        {token.fees > 0 && ` · ${formatQuantity(token.fees)} unclaimed fees`}
      </p>
    </div>
  );
}

/* ------------------------------------------------------------ unverified --- */

/**
 * Positions holding a token this app does not recognise.
 *
 * Collapsed by default and never showing chain-provided text. The copy names
 * the reason rather than hedging: these are usually airdropped
 * counterfeits, and a user who is told "unrecognised" without being told what
 * that usually means will go looking for the missing money.
 */
function Unverified({ positions }: { positions: FlarePoolPosition[] }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="rounded-lg border border-line bg-navy p-3">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2 text-left transition-colors hover:text-bone"
      >
        <ShieldAlert className="size-4 shrink-0 text-loss" aria-hidden="true" />
        <span className="flex-1 text-xs leading-relaxed text-mute">
          {positions.length} position{positions.length === 1 ? '' : 's'} hidden — unrecognised
          tokens, valued at nothing
        </span>
        <ChevronDown
          className={cn('size-4 shrink-0 text-faint transition-transform', open && 'rotate-180')}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div className="animate-slide-down mt-3 flex flex-col gap-2 border-t border-line pt-3">
          <p className="text-xs leading-relaxed text-faint">
            These are real pool positions in tokens that are not on this app’s verified Flare list.
            Airdropped positions in counterfeit tokens are common on Flare — they copy the name of a
            real asset, and some carry a web address as their token name to lure holders into
            connecting a wallet. Names are not shown here for that reason. Nothing below is counted
            in your net worth.
          </p>
          {positions.map((position) => (
            <div
              key={`${position.venue}-${position.tokenId}`}
              className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[11px] text-faint"
            >
              <span className="num text-mute">#{position.tokenId}</span>
              <span>{position.venue}</span>
              <span className="num">{shorten(position.token0.address)}</span>
              <span aria-hidden="true">/</span>
              <span className="num">{shorten(position.token1.address)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------ provenance --- */

function Provenance({ pools }: { pools: FlarePoolsOverview }) {
  const notes: string[] = [
    'Read from each DEX’s position manager on the C-Chain. Token amounts are what the position would return if closed at the pool’s current price, including fees already checkpointed to it.',
  ];
  if (pools.unvaluedSymbols.length > 0) {
    notes.push(
      `${pools.unvaluedSymbols.join(', ')} ${
        pools.unvaluedSymbols.length === 1 ? 'has' : 'have'
      } no price feed this app trusts, so ${
        pools.unvaluedSymbols.length === 1 ? 'that side is' : 'those sides are'
      } shown in tokens only. A guessed price would be worse than a blank.`
    );
  }
  if (pools.unverifiedCount > 0) {
    notes.push(
      'Tokens are matched by contract address against a verified list, never by ticker — counterfeits copy tickers, not addresses.'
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
      </div>
    </div>
  );
}

function shorten(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}
