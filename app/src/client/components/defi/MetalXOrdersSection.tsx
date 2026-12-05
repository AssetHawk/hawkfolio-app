/**
 * Resting orders on the Metal X book, as a section of the XPR DeFi page.
 *
 * What is locked leads, because that is the part of the account this page
 * exists to make visible: a limit order transfers its funds to the `dex`
 * contract, so an account running a ladder reads as nearly empty everywhere
 * else. The ladder itself is folded to one row per market and side — sixteen
 * rows each saying "2,000 XPR at 0.0025" tell a reader less than one row
 * saying "8 sells, 16,000 XPR, 0.0025 to 0.0032".
 *
 * Buy and sell are not coloured. Green and red mean gain and loss everywhere
 * else in Hawkfolio, and a resting buy is neither — it is a side, not an
 * outcome.
 */

import { Info, ScrollText } from 'lucide-react';
import { formatQuantity } from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import type {
  MetalXOrderGroup,
  MetalXOrdersAccount,
  MetalXOrdersOverview,
} from '@/shared/portfolio';

/** Token value. Functional, not decorative — never gold, never gain-green. */
const TOKEN_TONE = 'var(--color-class-crypto)';

/**
 * Limit prices run to six decimals on XMD markets, and the whole point of the
 * range is telling 0.002500 from 0.003200 — so this does not go through
 * `formatQuantity`, which would round the difference away.
 */
function formatPrice(price: number): string {
  return price.toLocaleString(undefined, { maximumSignificantDigits: 6 });
}

export default function MetalXOrdersSection({
  orders,
  delay = 0,
}: {
  orders: MetalXOrdersOverview;
  delay?: number;
}) {
  const money = useMoney();

  // Accounts with nothing on the book are dropped rather than shown empty: most
  // XPR accounts never place an order, and a wall of zeroes on every one of them
  // would push the sections that do have something below the fold.
  const accounts = orders.accounts.filter(
    (account) => account.error || account.orderCount > 0 || account.idle.length > 0,
  );
  if (accounts.length === 0) return null;

  let orderCount = 0;
  let lockedUsd = 0;
  let anyPriced = false;
  let unpriced = 0;
  const markets = new Set<string>();
  for (const account of accounts) {
    orderCount += account.orderCount;
    unpriced += account.unpriced;
    if (account.lockedUsd !== null) {
      lockedUsd += account.lockedUsd;
      anyPriced = true;
    }
    for (const group of account.groups) markets.add(group.market);
  }

  const multiAccount = accounts.length > 1;

  return (
    <section
      id="metalx-orders"
      className="animate-rise flex scroll-mt-20 flex-col gap-5 rounded-xl border border-line bg-navy p-5 sm:p-6"
      style={{ animationDelay: `${delay}ms` }}
    >
      <h2 className="flex items-center gap-2 text-base font-semibold text-bone">
        <ScrollText className="size-4 text-mute" aria-hidden="true" />
        Metal X open orders
        {orderCount > 0 && (
          <span className="num rounded-pill bg-navy-lift px-2 py-0.5 text-xs font-normal text-mute">
            {orderCount}
          </span>
        )}
      </h2>

      <p className="max-w-2xl text-sm leading-relaxed text-mute">
        Placing a limit order on Metal X hands the funds to the{' '}
        <span className="num">dex</span> contract until it fills or you cancel it. They are still
        yours, but no balance read on the account can see them — so an account resting a ladder
        looks empty everywhere else. This is where they are.
      </p>

      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        <Figure
          label="Locked in orders"
          value={anyPriced ? money(lockedUsd) : '—'}
          note={
            anyPriced
              ? unpriced > 0
                ? `${unpriced} row${unpriced === 1 ? '' : 's'} carries no price`
                : 'Counted in your net worth'
              : 'No pinned feed prices these tokens'
          }
          tone={TOKEN_TONE}
        />
        <Figure
          label="Resting orders"
          value={orderCount > 0 ? String(orderCount) : '—'}
          note={orderCount > 0 ? 'Waiting to fill or be cancelled' : 'Nothing on the book'}
        />
        <Figure
          label="Markets"
          value={markets.size > 0 ? String(markets.size) : '—'}
          note={markets.size > 0 ? [...markets].join(', ') : 'No market has an order'}
        />
        <Figure
          label="Accounts"
          value={String(accounts.length)}
          note={multiAccount ? 'XPR accounts with book activity' : accounts[0].account}
        />
      </div>

      <div className="flex flex-col gap-3">
        {accounts.map((account, index) => (
          <AccountCard
            key={account.walletId}
            account={account}
            index={index}
            multiAccount={multiAccount}
          />
        ))}
      </div>

      <Provenance priced={anyPriced} unpriced={unpriced} />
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
  account: MetalXOrdersAccount;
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
          {account.orderCount} resting order{account.orderCount === 1 ? '' : 's'}
        </p>
        <p className="num text-base font-semibold text-bone">
          {account.lockedUsd === null ? '—' : money(account.lockedUsd)}
        </p>
      </div>

      {account.groups.length > 0 && (
        <div className="flex flex-col gap-px overflow-hidden rounded-lg border border-line">
          {account.groups.map((group) => (
            <GroupRow key={`${group.marketId}:${group.side}`} group={group} />
          ))}
        </div>
      )}

      {/* Kept visually apart from the ladder: this is settled or deposited
          money sitting with `dex`, free to withdraw, not committed to a price. */}
      {account.idle.length > 0 && (
        <div>
          <p className="text-xs text-faint">Held on the contract, not in an order</p>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
            {account.idle.map((held) => (
              <p key={held.symbol} className="num text-sm text-bone-dim">
                {formatQuantity(held.quantity)} {held.symbol}
                <span className="text-faint">
                  {' '}
                  · {held.valueUsd === null ? '—' : money(held.valueUsd)}
                </span>
              </p>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function GroupRow({ group }: { group: MetalXOrderGroup }) {
  const money = useMoney();
  const range =
    group.priceLow === null || group.priceHigh === null
      ? null
      : group.priceLow === group.priceHigh
        ? formatPrice(group.priceLow)
        : `${formatPrice(group.priceLow)} – ${formatPrice(group.priceHigh)}`;

  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 bg-navy px-3.5 py-2.5">
      <div className="flex items-baseline gap-2">
        <span className="num text-sm font-medium text-bone">{group.market}</span>
        <span className="rounded-pill bg-navy-lift px-2 py-0.5 text-xs text-mute">
          {group.side === 'buy' ? 'Buy' : 'Sell'}
        </span>
        <span className="text-xs text-faint">
          {group.orders} order{group.orders === 1 ? '' : 's'}
        </span>
      </div>
      <div className="flex items-baseline gap-4">
        {range && <span className="num text-xs text-faint">{range}</span>}
        <span className="num text-sm text-bone-dim">
          {formatQuantity(group.locked)} {group.lockedSymbol}
        </span>
        <span className="num w-20 text-right text-sm font-medium text-bone">
          {group.valueUsd === null ? '—' : money(group.valueUsd)}
        </span>
      </div>
    </div>
  );
}

function Provenance({ priced, unpriced }: { priced: boolean; unpriced: number }) {
  return (
    <div className="flex gap-3 rounded-lg border border-line bg-navy-light px-3.5 py-2.5">
      <Info className="mt-0.5 size-3.5 shrink-0 text-faint" aria-hidden="true" />
      <p className="text-xs leading-relaxed text-mute">
        <span className="font-semibold text-bone-dim">
          {priced
            ? 'Funds locked in orders are counted in your net worth.'
            : 'Counted, not valued.'}
        </span>{' '}
        Markets come from the <span className="num">dex</span> contract's own table and orders from
        the Metal X API. A sell locks the base token, a buy locks the quote, and the quantity shown
        is what is still unfilled. Near-identical orders on the same market and side are folded into
        one row with the price range they span — the ladder is the bot's business, its shape is
        yours.{' '}
        {unpriced > 0 &&
          `${unpriced} row${unpriced === 1 ? '' : 's'} holds a token no pinned feed prices, so it is left out of the total rather than guessed at. `}
        <span className="font-semibold text-bone-dim">
          There is no profit figure here, and there will not be one.
        </span>{' '}
        Reconstructing it needs every fill, the inventory behind it and the fees paid — Hawkfolio
        can see resting orders, not that history, and a number built from the gaps would be a guess
        wearing a dollar sign.{' '}
        <span className="font-semibold text-bone-dim">
          Hawkfolio only watches this book.
        </span>{' '}
        It cannot place, cancel or sign anything, and never asks for a key.
      </p>
    </div>
  );
}
