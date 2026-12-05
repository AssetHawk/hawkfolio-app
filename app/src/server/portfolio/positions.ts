/**
 * DeFi position history — the reader.
 *
 * Reads the position-shaped events out of the ledger and stitches them back
 * into the positions they belong to. The whole difficulty is that the ledger
 * records *transactions*, which know nothing about each other, and a position is
 * a relationship between several of them. Everything below is about inferring
 * that relationship without inventing it.
 *
 * See `src/shared/positions.ts` for the three rules that govern the figures.
 */

import { dbLedgerEntries } from './db';
import { feedFor, normalizeAssetId } from './ledgerAssets';
import { closeOn, loadDailyCloses, utcDay, FMV_METHOD_NOTE } from './dailyPrices';
import type { Owner } from './owner';
import { LEDGER_KIND_LABELS, type LedgerKind } from '@/shared/ledger';
import {
  type Position,
  type PositionCategory,
  type PositionEvent,
  type PositionFilters,
  type PositionLeg,
  type PositionShape,
  type PositionStatus,
  type PositionsPage,
  type PositionsSummary,
} from '@/shared/positions';

/**
 * Which kinds open and close which kind of position.
 *
 * `delegate` is deliberately absent. Delegating FTSO votes commits nothing —
 * the WFLR never leaves the wallet and there is no exit event — so a delegation
 * has no entry value, no exit value and no size. Listing it here would produce
 * rows whose every column read "unknown", which teaches the reader to ignore the
 * column rather than to trust it. Delegations live on `/flare` and `/history`.
 *
 * `wrap`/`unwrap` are absent for the same reason they are not disposals: the
 * asset does not go anywhere, it changes container.
 */
const ROLES: Partial<Record<LedgerKind, { category: PositionCategory; role: 'entry' | 'exit' }>> = {
  lp_add: { category: 'liquidity', role: 'entry' },
  lp_remove: { category: 'liquidity', role: 'exit' },
  stake: { category: 'farm', role: 'entry' },
  unstake: { category: 'farm', role: 'exit' },
  borrow: { category: 'lending', role: 'entry' },
  repay: { category: 'lending', role: 'exit' },
  fasset_mint: { category: 'fasset', role: 'entry' },
  fasset_redeem: { category: 'fasset', role: 'exit' },
};

const POSITION_KINDS = Object.keys(ROLES) as LedgerKind[];

/**
 * Legs at or below this share of the largest leg in the same event are treated
 * as dust for *identity* purposes only — their value still counts.
 *
 * Example: a farm deposit of 1,000 JOULE that also paid
 * back 1e-18 JOULE. Without this, JOULE appears on both sides of the event, its
 * net flips, and the asset that actually measures the position stops being
 * uniquely identifiable. One 1e-18 leg would silently turn a known position
 * into an unknown one.
 */
const DUST_SHARE = 1e-9;

/** Float slack. Below this a remaining balance is rounding, not a holding. */
const EPSILON = 1e-9;

const DAY_MS = 24 * 60 * 60 * 1000;

/*
 * A ceiling, not a page size. Positions cannot be paged at the database level —
 * dropping one exit event would report a closed pool as still open — so the read
 * is all-or-nothing and this is the point at which it would be honest to say the
 * history is too large rather than quietly truncate it. This account has ~300.
 */
const MAX_EVENTS = 20_000;

interface RawLeg {
  address: string;
  symbol: string | null;
  amount: number;
  direction: 'in' | 'out';
  verified: boolean;
}

interface RawEvent {
  id: string;
  chain: string;
  txHash: string;
  timestamp: Date;
  kind: LedgerKind;
  category: PositionCategory;
  role: 'entry' | 'exit';
  protocol: string | null;
  counterparty: string | null;
  label: string;
  fee: number;
  legs: RawLeg[];
}

function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/**
 * Match the effective kind, so a user's reclassification on `/history` counts.
 *
 * Returned loosely typed, like the same helper in `claims.ts`: the store's
 * generated filter type has no way to express "this field is absent", which is
 * exactly the case an untouched row is in.
 */
function kindFilter(kinds: readonly LedgerKind[]): Record<string, unknown> {
  return {
    $or: [
      { kindOverride: { $in: kinds } },
      { kind: { $in: kinds }, kindOverride: { $in: [null, undefined] } },
    ],
  };
}

/**
 * Legs big enough to be part of the position's identity.
 *
 * Compared against the largest leg in the *same* event rather than an absolute
 * threshold, because "small" only means anything relative to what else moved:
 * 0.001 is dust beside 10,000 FLR and is the whole event beside 0.002 APS.
 */
function significant(legs: RawLeg[]): RawLeg[] {
  const largest = legs.reduce((max, leg) => Math.max(max, Math.abs(leg.amount)), 0);
  if (largest === 0) return legs;
  return legs.filter((leg) => Math.abs(leg.amount) >= largest * DUST_SHARE);
}

/**
 * The key a position is grouped by.
 *
 * The asset set, not the counterparty. On Flare every Enosys pool is entered
 * through one router, so grouping by counterparty would collapse the WFLR/APS
 * and WFLR/BNZ pools into a single row — and on XRPL there is no counterparty at
 * all. The tokens that moved are the only thing that actually distinguishes one
 * pool from another, and they are the same set on the way in and the way out,
 * which is what makes an entry and its exit recognisable as the same position.
 *
 * The cost of this choice is stated on the page: a single-sided withdrawal
 * touches a different set of tokens than the deposit did, so it lands as its own
 * position rather than closing the original.
 */
function positionKey(event: RawEvent): string {
  const assets = significant(event.legs)
    .map((leg) => normalizeAssetId(event.chain, leg.address))
    .filter(Boolean);
  const set = [...new Set(assets)].sort().join('+');
  return `${event.chain}|${event.category}|${set || 'no-assets'}`;
}

/** Net signed quantity per asset over a set of events: positive means it came to the user. */
function netByAsset(events: RawEvent[]): Map<string, number> {
  const net = new Map<string, number>();
  for (const event of events) {
    for (const leg of significant(event.legs)) {
      const key = normalizeAssetId(event.chain, leg.address);
      const delta = leg.direction === 'in' ? leg.amount : -leg.amount;
      net.set(key, (net.get(key) ?? 0) + delta);
    }
  }
  return net;
}

/**
 * Which asset measures this position, and which way round it works.
 *
 * The signature of a position token is that it travels *against* the value: on
 * the way in you either receive it (an LP token, sFLR, a vault share) or you
 * surrender it (a farm deposit). Everything else — the underlying tokens — goes
 * the other way. So:
 *
 * - exactly one asset with a net inflow on the entry events → `receipt`
 * - exactly one asset with a net outflow on the entry events → `committed`
 *
 * When both are true the shape is genuinely ambiguous from the entries alone (a
 * farm deposit that pays a pending reward on the way in looks exactly like a
 * deposit that mints a receipt). The exits break the tie when they exist,
 * because a position token comes back the *other* way and a reward does not. If
 * they do not exist, we say so with `confident: false` rather than pick.
 */
function identifySize(
  entries: RawEvent[],
  exits: RawEvent[]
): { shape: PositionShape; address: string | null; confident: boolean } {
  const net = netByAsset(entries);
  const inbound = [...net.entries()].filter(([, value]) => value > 0).map(([key]) => key);
  const outbound = [...net.entries()].filter(([, value]) => value < 0).map(([key]) => key);

  const receipt = inbound.length === 1 ? inbound[0] : null;
  const committed = outbound.length === 1 ? outbound[0] : null;

  if (receipt && !committed) return { shape: 'receipt', address: receipt, confident: true };
  if (committed && !receipt) return { shape: 'committed', address: committed, confident: true };
  if (!receipt && !committed) return { shape: 'unknown', address: null, confident: false };

  // Both fitted. Ask the exits which one actually came back the other way.
  if (exits.length > 0) {
    const exitNet = netByAsset(exits);
    const receiptReturns = receipt !== null && (exitNet.get(receipt) ?? 0) < 0;
    const committedReturns = committed !== null && (exitNet.get(committed) ?? 0) > 0;
    if (receiptReturns && !committedReturns) {
      return { shape: 'receipt', address: receipt, confident: true };
    }
    if (committedReturns && !receiptReturns) {
      return { shape: 'committed', address: committed, confident: true };
    }
  }

  return { shape: 'receipt', address: receipt, confident: false };
}

/**
 * How much of the size asset the position still represents.
 *
 * One expression for both shapes, which is the point of `shape` existing: a
 * receipt accumulates in the user's hands while the position is open, a
 * committed asset accumulates in the venue's. The sign is the only difference,
 * and hard-coding the wrong one would report every closed position as open at a
 * negative size.
 */
function sizeOf(
  events: RawEvent[],
  shape: PositionShape,
  address: string | null
): { remaining: number | null; opened: number | null } {
  if (shape === 'unknown' || !address) return { remaining: null, opened: null };
  const sign = shape === 'receipt' ? 1 : -1;

  let running = 0;
  let peak = 0;
  for (const event of events) {
    for (const leg of significant(event.legs)) {
      if (normalizeAssetId(event.chain, leg.address) !== address) continue;
      running += sign * (leg.direction === 'in' ? leg.amount : -leg.amount);
    }
    peak = Math.max(peak, running);
  }

  return { remaining: Math.max(running, 0), opened: peak };
}

/**
 * Open, partly exited, closed, or unknown.
 *
 * The threshold is relative to how large the position ever was, not absolute.
 * An LP token balance of 1e-12 left behind by a "remove all" is closed; the same
 * 1e-12 would be the entire position in a pool whose tokens are that small.
 *
 * A history that begins with a withdrawal is `unknown`, whatever the arithmetic
 * says. A few positions can be in that state — an FXRP redemption
 * whose mint is not in the ledger, a vault exit whose deposit was made through a
 * contract we do not classify. "Partly exited" would be a claim about how much is
 * left, and with no opening event on file there is no such figure.
 */
function statusOf(
  entries: number,
  exits: number,
  remaining: number | null,
  opened: number | null
): PositionStatus {
  if (remaining === null || opened === null) return 'unknown';
  if (entries === 0) return 'unknown';
  const dust = Math.max(opened * 1e-6, EPSILON);
  if (remaining <= dust) return 'closed';
  return exits > 0 ? 'partial' : 'open';
}

/**
 * Which legs a position's *value* is measured from.
 *
 * The size asset is excluded — but only when the event has something else to
 * measure instead.
 *
 * Excluding it is necessary because it usually duplicates the value beside it:
 * an XRPL AMM deposit of 115 XRP and 500 XCORE also issues an LP token whose
 * market value *is* those two amounts, so counting all three reports twice the
 * money that moved. On Flare the LP token is unpriced and that mistake would be
 * invisible; on XRPL the LP tokens are registry-verified, so it would be a silent
 * doubling of every pool deposit.
 *
 * The fallback is just as necessary. A farm deposit is one leg — the LP token
 * leaving — and a loan drawdown is one leg — the borrowed token arriving. In
 * neither case is there a receipt to strip, so an unconditional exclusion leaves
 * nothing behind and reports every farm and every loan as unpriced. The
 * duplication only exists when both the receipt and the thing it stands for are
 * on the same event, so that is the only condition under which to strip it.
 */
function valueLegs(event: RawEvent, sizeAddress: string | null): RawLeg[] {
  const legs = significant(event.legs);
  if (!sizeAddress) return legs;
  const others = legs.filter((leg) => normalizeAssetId(event.chain, leg.address) !== sizeAddress);
  return others.length > 0 ? others : legs;
}

export async function readPositions(
  owner: Owner,
  query: PositionFilters
): Promise<PositionsPage> {
  /*
   * Read in ascending time order. Everything downstream — which event opened the
   * position, how the size asset's running balance moved, when it hit zero —
   * depends on replaying the events in the order they happened.
   */
  const filter: Record<string, unknown> = {
    $and: [
      { ...owner.filter },
      kindFilter(POSITION_KINDS),
      // A move between the user's own wallets never opens a position.
      { internalTransfer: { $ne: true } },
    ],
  };

  const [docs, latest] = await Promise.all([
    dbLedgerEntries.fetch(filter, { sort: { timestamp: 1 }, limit: MAX_EVENTS }),
    dbLedgerEntries.fetch({ ...owner.filter }, { sort: { ingestedAt: -1 }, limit: 1 }),
  ]);

  const raw: RawEvent[] = [];
  for (const doc of docs as any[]) {
    const kind: LedgerKind = doc.kindOverride ?? doc.kind;
    const role = ROLES[kind];
    if (!role) continue;

    raw.push({
      id: String(doc._id),
      chain: doc.chain,
      txHash: doc.txHash,
      timestamp: doc.timestamp,
      kind,
      category: role.category,
      role: role.role,
      protocol: doc.protocol ?? null,
      counterparty: doc.counterparty ?? null,
      label: doc.userLabel ?? doc.autoLabel ?? LEDGER_KIND_LABELS[kind],
      fee: typeof doc.fee === 'number' ? doc.fee : 0,
      legs: (doc.assets ?? []).map((asset: any) => ({
        address: asset.address,
        symbol: asset.symbol ?? null,
        amount: typeof asset.amount === 'number' ? asset.amount : 0,
        direction: asset.direction === 'out' ? 'out' : 'in',
        verified: Boolean(asset.verified),
      })),
    });
  }

  /*
   * Every feed any leg might need, resolved before valuing anything, so the
   * whole page costs one round of price loads regardless of how many positions
   * there are.
   */
  const feeds = new Set<string>();
  for (const event of raw) {
    for (const leg of event.legs) {
      if (!leg.verified) continue;
      const feed = feedFor(event.chain, leg.address);
      if (feed) feeds.add(feed);
    }
  }
  const closes = await loadDailyCloses(feeds);

  const grouped = new Map<string, RawEvent[]>();
  for (const event of raw) {
    const key = positionKey(event);
    const bucket = grouped.get(key);
    if (bucket) bucket.push(event);
    else grouped.set(key, [event]);
  }

  const now = Date.now();
  const positions: Position[] = [];

  for (const [key, events] of grouped) {
    const entries = events.filter((event) => event.role === 'entry');
    const exits = events.filter((event) => event.role === 'exit');

    const size = identifySize(entries.length > 0 ? entries : events, exits);
    const { remaining, opened } = sizeOf(events, size.shape, size.address);
    const status = statusOf(entries.length, exits.length, remaining, opened);

    const first = events[0];
    const sizeLeg = size.address
      ? events
          .flatMap((event) => event.legs)
          .find((leg) => normalizeAssetId(first.chain, leg.address) === size.address)
      : undefined;

    /*
     * The title is the underlying tokens — what the user thinks of the position
     * as — which means the size asset is excluded even though it is the thing
     * that identifies the pool. "FLR + APS" is a pool a person recognises;
     * "WFLR-APS_LP" is a receipt they have never looked at.
     */
    const underlying: string[] = [];
    for (const event of events) {
      for (const leg of significant(event.legs)) {
        const id = normalizeAssetId(event.chain, leg.address);
        if (size.address && id === size.address) continue;
        const name = leg.symbol ?? shortAddress(leg.address);
        if (!underlying.includes(name)) underlying.push(name);
      }
    }

    let contributedUsd = 0;
    let withdrawnUsd = 0;
    let unpricedEvents = 0;
    let feeTotal = 0;
    const shaped: PositionEvent[] = [];

    for (const event of events) {
      const day = utcDay(event.timestamp);
      const legs: PositionLeg[] = event.legs.map((leg) => {
        const feed = leg.verified ? feedFor(event.chain, leg.address) : null;
        const quote = closeOn(closes, feed, day);
        return {
          address: leg.address,
          symbol: leg.symbol,
          amount: leg.amount,
          direction: leg.direction,
          verified: leg.verified,
          valueUsd: quote ? quote.price * leg.amount : null,
        };
      });

      /*
       * Rule 1 in shared/positions.ts: all of the event or none of it. A missing
       * leg does not reduce the figure, it withdraws it.
       */
      const priced = valueLegs(event, size.address).map((leg) => {
        const feed = leg.verified ? feedFor(event.chain, leg.address) : null;
        const quote = closeOn(closes, feed, day);
        return quote ? quote.price * leg.amount : null;
      });

      const valueUsd =
        priced.length > 0 && priced.every((value) => value !== null)
          ? (priced as number[]).reduce((total, value) => total + value, 0)
          : null;

      if (valueUsd === null) unpricedEvents += 1;
      else if (event.role === 'entry') contributedUsd += valueUsd;
      else withdrawnUsd += valueUsd;

      feeTotal += event.fee;

      shaped.push({
        id: event.id,
        txHash: event.txHash,
        timestamp: event.timestamp.toISOString(),
        kind: event.kind,
        kindLabel: LEDGER_KIND_LABELS[event.kind],
        label: event.label,
        role: event.role,
        legs,
        valueUsd,
        fee: event.fee,
      });
    }

    const exitTimes = exits.map((event) => event.timestamp.getTime()).sort((a, b) => a - b);
    const openedAt = events[0].timestamp;
    const lastEventAt = events[events.length - 1].timestamp;
    const closedAt = status === 'closed' && exitTimes.length > 0 ? new Date(exitTimes[exitTimes.length - 1]) : null;

    /*
     * Rule 2: a net result exists only for a closed position every event of
     * which we could value. Anything else and the subtraction is missing a term.
     */
    const netUsd =
      status === 'closed' && unpricedEvents === 0 ? withdrawnUsd - contributedUsd : null;

    const venue =
      first.protocol ??
      (first.counterparty ? `Unnamed contract ${shortAddress(first.counterparty)}` : 'Unknown venue');

    positions.push({
      id: key,
      chain: first.chain,
      category: first.category,
      venue,
      venueAddress: first.counterparty,
      title: underlying.length > 0 ? underlying.join(' + ') : (sizeLeg?.symbol ?? 'Unnamed position'),
      status,
      shape: size.shape,
      sizeSymbol: sizeLeg?.symbol ?? (size.address ? shortAddress(size.address) : null),
      sizeAddress: size.address,
      sizeRemaining: remaining,
      sizeOpened: opened,
      sizeConfident: size.confident,
      openedAt: openedAt.toISOString(),
      lastEventAt: lastEventAt.toISOString(),
      firstExitAt: exitTimes.length > 0 ? new Date(exitTimes[0]).toISOString() : null,
      closedAt: closedAt ? closedAt.toISOString() : null,
      heldDays: Math.max(
        0,
        Math.floor(((closedAt?.getTime() ?? now) - openedAt.getTime()) / DAY_MS)
      ),
      entryCount: entries.length,
      exitCount: exits.length,
      openingMissing: entries.length === 0,
      contributedUsd,
      withdrawnUsd,
      netUsd,
      unpricedEvents,
      feeTotal,
      events: shaped,
    });
  }

  /*
   * Open first, then by most recent activity. A tax reader is usually looking
   * for a specific closed position and a portfolio reader for what is still
   * live; putting the live ones on top serves the second without hiding the
   * first, and the status filter serves the first directly.
   */
  const statusRank: Record<PositionStatus, number> = { open: 0, partial: 1, unknown: 2, closed: 3 };
  positions.sort(
    (a, b) =>
      statusRank[a.status] - statusRank[b.status] ||
      Date.parse(b.lastEventAt) - Date.parse(a.lastEventAt)
  );

  const chains = [...new Set(positions.map((position) => position.chain))].sort();
  const categories = [...new Set(positions.map((position) => position.category))].sort();

  const filtered = positions.filter((position) => {
    if (query.status && position.status !== query.status) return false;
    if (query.category && position.category !== query.category) return false;
    if (query.chain && position.chain !== query.chain) return false;
    return true;
  });

  const closedValued = filtered.filter((position) => position.netUsd !== null);
  const summary: PositionsSummary = {
    total: filtered.length,
    open: filtered.filter((position) => position.status === 'open').length,
    partial: filtered.filter((position) => position.status === 'partial').length,
    closed: filtered.filter((position) => position.status === 'closed').length,
    unknown: filtered.filter((position) => position.status === 'unknown').length,
    contributedUsd: filtered.reduce((total, position) => total + position.contributedUsd, 0),
    withdrawnUsd: filtered.reduce((total, position) => total + position.withdrawnUsd, 0),
    closedNetUsd: closedValued.reduce((total, position) => total + (position.netUsd ?? 0), 0),
    closedValuedCount: closedValued.length,
    closedUnvaluedCount: filtered.filter(
      (position) => position.status === 'closed' && position.netUsd === null
    ).length,
    unpricedEvents: filtered.reduce((total, position) => total + position.unpricedEvents, 0),
    feeTotal: filtered.reduce((total, position) => total + position.feeTotal, 0),
    eventCount: filtered.reduce((total, position) => total + position.events.length, 0),
  };

  return {
    positions: filtered,
    summary,
    chains,
    categories,
    fmvNote: FMV_METHOD_NOTE,
    lastSyncedAt: (latest[0] as any)?.ingestedAt?.toISOString?.() ?? null,
    caveats: [
      'Positions are matched by the tokens that moved, not by a pool registry. A withdrawal that took only one side of a pool out touches a different set of tokens than the deposit did, so it is listed as its own position rather than closing the original.',
      'Rewards a position earned are not counted here. They are income, with their own value on the day they arrived, and they live on the claims page.',
      'A position still open holds value on-chain that this page does not read. Contributed and withdrawn are what moved, not what it is worth now.',
      'Venues that issue a receipt this app cannot read — a concentrated liquidity NFT, for instance — are shown with an unknown status rather than being guessed either way. So is a position whose deposit is not in your history at all, which happens when only the withdrawal was ingested.',
      'A farm holding an LP token has no dollar figure. The only thing that moved was the LP token itself, and there is no price feed for one, so the deposit is listed by quantity and left unvalued rather than estimated.',
      'FTSO delegation is not a position: nothing leaves your wallet and there is no exit event. It is on the Flare page.',
    ],
  };
}
