/**
 * The pure part of the cost-basis engine: the event model, the treatment
 * decision, and the lot replay.
 *
 * Split out of `costBasis.ts` so it can be tested. Everything in here is a
 * function of its arguments — no database, no price fetch, no clock — which is
 * what makes a test of it meaningful: the assertions are about arithmetic and
 * lot-matching, not about what happened to be in Mongo. `costBasis.ts` keeps
 * everything that reads the world (loading ledger rows, resolving daily closes,
 * the sFLR share rate) and calls in here to do the actual replay.
 *
 * The reasoning behind the four treatments, why lots are per taxpayer rather
 * than per wallet, and where the treatment of LP deposits is honestly uncertain
 * are all documented at the top of `costBasis.ts`. This file is the mechanism;
 * that file is the argument.
 */

import type { BasisFlag, BasisMethod } from '@/shared/costBasis';
import type { LedgerKind } from '@/shared/ledger';

const DAY_MS = 24 * 60 * 60 * 1000;

/* ------------------------------------------------------------- event model --- */

export type Treatment = 'acquire' | 'dispose' | 'carry' | 'swap' | 'income' | 'ignore';

export interface EventAsset {
  key: string;
  chain: string;
  address: string;
  symbol: string;
  amount: number;
  /** Daily close on the event's day, USD per unit. Null when unpriceable. */
  priceUsd: number | null;
  priceDate: string | null;
}

export interface BasisEvent {
  id: string;
  chain: string;
  walletId: string;
  txHash: string;
  at: Date;
  day: string;
  kind: LedgerKind;
  label: string;
  treatment: Treatment;
  received: EventAsset[];
  given: EventAsset[];
  flags: BasisFlag[];
}

/**
 * How a row is handled, from its effective kind and the shape of its assets.
 *
 * The shape matters as much as the kind: `stake` with tokens leaving and none
 * arriving is a validator delegation (ownership retained — ignore), while
 * `stake` with sFLR arriving as FLR leaves is a liquid-staking swap of one
 * container for another (carry). One kind, two treatments, decided by what
 * actually moved.
 */
export function treatmentFor(kind: LedgerKind, hasIn: boolean, hasOut: boolean): {
  treatment: Treatment;
  flags: BasisFlag[];
} {
  if (!hasIn && !hasOut) return { treatment: 'ignore', flags: [] };

  switch (kind) {
    case 'reward_claim':
    case 'reward_auto':
      // Both directions means a reward was converted, not received. The tokens
      // given up were already income when granted; their basis carries over.
      if (hasIn && hasOut) return { treatment: 'carry', flags: [] };
      return hasIn ? { treatment: 'income', flags: [] } : { treatment: 'ignore', flags: [] };

    case 'wrap':
    case 'stake':
      if (hasIn && hasOut) return { treatment: 'carry', flags: [] };
      // Tokens left and nothing came back: the user still owns them, held by a
      // validator or a contract. Nothing about the lots changes.
      return { treatment: 'ignore', flags: [] };

    case 'unwrap':
    case 'unstake':
      if (hasIn && hasOut) return { treatment: 'carry', flags: [] };
      // Coming back from somewhere the ledger never saw them go. The tokens are
      // real and ours; what they cost is not visible from this row alone.
      return hasIn
        ? { treatment: 'acquire', flags: ['basis_unknown'] }
        : { treatment: 'ignore', flags: [] };

    case 'swap':
      if (hasIn && hasOut) return { treatment: 'swap', flags: [] };
      return hasIn
        ? { treatment: 'acquire', flags: ['basis_unknown'] }
        : { treatment: 'dispose', flags: ['assumed_disposal'] };

    case 'lp_add':
    case 'lp_remove':
    case 'fasset_mint':
    case 'fasset_redeem':
      // Restructurings. Treated as carries — see the file header on why this is
      // a position rather than an answer.
      if (hasIn && hasOut) return { treatment: 'carry', flags: ['contested_treatment'] };
      return hasIn
        ? { treatment: 'acquire', flags: ['basis_unknown', 'contested_treatment'] }
        : { treatment: 'ignore', flags: ['contested_treatment'] };

    case 'borrow':
      // Borrowed tokens are not income, but they do have a basis: what they
      // were worth when drawn. Repaying them later disposes of them.
      return hasIn
        ? { treatment: 'acquire', flags: ['contested_treatment'] }
        : { treatment: 'ignore', flags: [] };

    case 'repay':
      return hasOut
        ? { treatment: 'dispose', flags: ['contested_treatment'] }
        : { treatment: 'ignore', flags: [] };

    case 'transfer_in':
      return { treatment: 'acquire', flags: ['basis_unknown'] };

    case 'transfer_out':
      return { treatment: 'dispose', flags: ['assumed_disposal'] };

    case 'escrow_lock':
    case 'escrow_release':
      /*
       * XRPL escrow, and the two halves must be treated the same way or the
       * quantity double-counts.
       *
       * Locking is clearly not a disposal: the XRP leaves the spendable balance
       * but not the user's ownership — it is theirs, time-locked, returning to
       * them or to a party they named. So locking is ignored and the lots keep
       * holding it.
       *
       * Which forces the release to be ignored too. If a release counted as an
       * acquisition, the XRP would sit in the lots while escrowed *and* be
       * acquired again when it came back — the same coins twice. Symmetry is not
       * a preference here, it is what makes the XRP quantity reconcile to the
       * on-chain balance.
       *
       * The case this gets wrong: an escrow somebody *else* funded, released to
       * this account, is a genuine receipt and is ignored along with the rest.
       * It is indistinguishable on the row from the user's own escrow returning,
       * and under-counting an acquisition leaves a basis to fill in, while
       * double-counting one inflates the holding and understates every later
       * gain. Recorded in `XRPL_KNOWN_GAPS`; the user can reclassify the row.
       */
      return { treatment: 'ignore', flags: [] };

    case 'nft_trade':
      /*
       * Only the fungible leg is here — the NFT itself is not an `assets` entry,
       * because it has no divisible amount and no price series. So an NFT bought
       * for XRP looks like XRP going out with nothing coming back, and an NFT
       * sold looks like XRP arriving from nowhere. Both are true disposals and
       * acquisitions of the *XRP*, which is the part with a basis, so this maps
       * the same way a one-sided swap does. The flag records that the other half
       * of the trade is not on the row.
       */
      if (hasIn && hasOut) return { treatment: 'swap', flags: ['contested_treatment'] };
      return hasIn
        ? { treatment: 'acquire', flags: ['basis_unknown', 'contested_treatment'] }
        : { treatment: 'dispose', flags: ['assumed_disposal', 'contested_treatment'] };

    case 'offer_create':
    case 'offer_cancel':
    case 'trustline':
      /*
       * Book-keeping on the XRPL order book and trust lines. These moved
       * nothing: the only balance change was the network fee, which the ingester
       * adds back precisely so these rows arrive here empty. An offer that
       * *did* fill is classified `swap`, not `offer_create`.
       *
       * They are ignored rather than absent so the history still shows them —
       * many of them in a busy account — and so the fee remains visible on the row.
       */
      return { treatment: 'ignore', flags: [] };

    case 'delegate':
    case 'approve':
    case 'contract_call':
    case 'unclassified':
    default:
      return { treatment: 'ignore', flags: [] };
  }
}
/* -------------------------------------------------------------- lot engine --- */

export interface WorkingLot {
  id: string;
  key: string;
  chain: string;
  address: string;
  symbol: string;
  walletId: string;
  acquiredAt: Date;
  txHash: string;
  origin: LedgerKind;
  originLabel: string;
  originalQuantity: number;
  quantity: number;
  /** USD per unit at acquisition. Null when unknown or unpriceable. */
  costPerUnit: number | null;
  priceDate: string | null;
  flags: Set<BasisFlag>;
  carriedFrom: string | null;
}

/**
 * One matched disposal.
 *
 * Carries the identity of both sides — the event that sold and the lot that was
 * sold — because the export has to be auditable row by row. A realized total
 * nobody can trace back to a transaction hash and an acquisition date is not
 * something anyone should file against.
 */
export interface Realized {
  proceedsUsd: number;
  costUsd: number;
  longTerm: boolean;
  chain: string;
  address: string;
  symbol: string;
  quantity: number;
  at: Date;
  txHash: string;
  kind: LedgerKind;
  label: string;
  acquiredAt: Date;
  holdingDays: number;
  flags: BasisFlag[];
}

export interface ReplayResult {
  lots: WorkingLot[];
  realized: Realized[];
  /**
   * Proceeds of disposals no gain could be computed for, because the lots
   * behind them had no basis. Kept separate so the page can say how much of
   * what was sold the gain figure actually covers.
   */
  unmatchedProceedsUsd: number;
  /** Disposals where the pool ran dry before the amount was covered. */
  unmatched: number;
  disposals: number;
}

/**
 * Downgrade `basis_unknown` to `basis_estimated` when the market can supply a
 * stand-in.
 *
 * The two flags mean different things and the difference is the whole point:
 * *unknown* is "we have no number for this", *estimated* is "here is a number
 * you should replace". Deciding between them per asset rather than per event is
 * what stops a priced token inheriting the pessimism of an unpriced sibling.
 */
export function resolveFlags(flags: BasisFlag[], asset: EventAsset): BasisFlag[] {
  if (!flags.includes('basis_unknown') || asset.priceUsd === null) return flags;
  return flags.map((flag) => (flag === 'basis_unknown' ? 'basis_estimated' : flag));
}

/**
 * Order lots for consumption. Unknown-basis lots sort last under HIFO: with no
 * cost to compare they cannot be "highest", and using them first would report
 * the full proceeds as gain while a lot with a real basis sat untouched.
 */
export function consumptionOrder(lots: WorkingLot[], method: BasisMethod): WorkingLot[] {
  const sorted = [...lots];
  if (method === 'lifo') {
    sorted.sort((a, b) => b.acquiredAt.getTime() - a.acquiredAt.getTime());
  } else if (method === 'hifo') {
    sorted.sort((a, b) => {
      const left = a.costPerUnit ?? -Infinity;
      const right = b.costPerUnit ?? -Infinity;
      return right - left || a.acquiredAt.getTime() - b.acquiredAt.getTime();
    });
  } else {
    sorted.sort((a, b) => a.acquiredAt.getTime() - b.acquiredAt.getTime());
  }
  return sorted;
}

export interface Taken {
  lot: WorkingLot;
  quantity: number;
}

/**
 * Remove `amount` of an asset from the pool, returning which lots gave it up.
 *
 * Shortfall is reported rather than clamped: running out of lots means history
 * is missing from before the first tracked transaction, and the page needs to
 * say so rather than quietly show a gain equal to the whole proceeds.
 */
export function consume(
  pools: Map<string, WorkingLot[]>,
  key: string,
  amount: number,
  method: BasisMethod
): { taken: Taken[]; shortfall: number } {
  const pool = pools.get(key);
  if (!pool || pool.length === 0) return { taken: [], shortfall: amount };

  let remaining = amount;
  const taken: Taken[] = [];

  for (const lot of consumptionOrder(pool, method)) {
    if (remaining <= 1e-12) break;
    const use = Math.min(lot.quantity, remaining);
    if (use <= 0) continue;
    lot.quantity -= use;
    remaining -= use;
    taken.push({ lot, quantity: use });
  }

  pools.set(
    key,
    pool.filter((lot) => lot.quantity > 1e-12)
  );

  return { taken, shortfall: Math.max(0, remaining) };
}

export function openLot(
  pools: Map<string, WorkingLot[]>,
  lot: WorkingLot
): void {
  const pool = pools.get(lot.key);
  if (pool) pool.push(lot);
  else pools.set(lot.key, [lot]);
}

/** Total FMV of a side of an event, or null when any part is unpriceable. */
export function sideValue(assets: EventAsset[]): number | null {
  if (assets.length === 0) return null;
  let total = 0;
  for (const asset of assets) {
    if (asset.priceUsd === null) return null;
    total += asset.priceUsd * asset.amount;
  }
  return total;
}

/**
 * Replay every event under one method.
 *
 * Run once per method being compared. The pools are rebuilt from scratch each
 * time because the choice of which lots a past disposal consumed changes what
 * is left today — the open lots under FIFO and HIFO are genuinely different
 * sets, not the same set sorted differently.
 */
export function replay(events: BasisEvent[], method: BasisMethod): ReplayResult {
  const pools = new Map<string, WorkingLot[]>();
  const realized: Realized[] = [];
  let unmatchedProceedsUsd = 0;
  let unmatched = 0;
  let disposals = 0;
  let serial = 0;

  const nextId = (event: BasisEvent) => `${event.id}:${serial++}`;

  const acquire = (
    event: BasisEvent,
    asset: EventAsset,
    costPerUnit: number | null,
    priceDate: string | null,
    flags: BasisFlag[],
    carriedFrom: string | null,
    acquiredAt: Date
  ) => {
    const lotFlags = new Set<BasisFlag>(flags);
    if (costPerUnit === null && !lotFlags.has('basis_unknown')) lotFlags.add('basis_unpriced');
    openLot(pools, {
      id: nextId(event),
      key: asset.key,
      chain: asset.chain,
      address: asset.address,
      symbol: asset.symbol,
      walletId: event.walletId,
      acquiredAt,
      txHash: event.txHash,
      origin: event.kind,
      originLabel: event.label,
      originalQuantity: asset.amount,
      quantity: asset.amount,
      costPerUnit,
      priceDate,
      flags: lotFlags,
      carriedFrom,
    });
  };

  const dispose = (event: BasisEvent, asset: EventAsset, proceedsUsd: number | null) => {
    disposals++;
    const { taken, shortfall } = consume(pools, asset.key, asset.amount, method);
    if (shortfall > 1e-9) {
      unmatched++;
      // The part of the sale with no lot behind it at all.
      if (proceedsUsd !== null && asset.amount > 0) {
        unmatchedProceedsUsd += proceedsUsd * (shortfall / asset.amount);
      }
    }

    for (const entry of taken) {
      const share = asset.amount > 0 ? entry.quantity / asset.amount : 0;
      const proceeds = proceedsUsd === null ? null : proceedsUsd * share;
      const cost = entry.lot.costPerUnit === null ? null : entry.lot.costPerUnit * entry.quantity;
      /*
       * A gain needs both halves. With either missing there is nothing to
       * report — reporting one side alone would read as a gain or a loss of the
       * full amount — so the proceeds are set aside instead. Doing that rather
       * than dropping them is what keeps the total proceeds identical across
       * methods, which is the invariant that proves the methods differ only in
       * *which* lots they consume.
       */
      if (proceeds === null || cost === null) {
        if (proceeds !== null) unmatchedProceedsUsd += proceeds;
        continue;
      }
      /*
       * Whole days, and the long-term test is applied to that same integer
       * rather than to the fractional figure.
       *
       * The probe caught this: 365.7 days is `> 365` but floors to 365, so a row
       * could report "365 days · long term" — a self-contradiction in two
       * adjacent columns of an exported file, and the kind of thing that makes a
       * reader distrust the rest of it. `toLot` already worked this way; this is
       * the disposal side agreeing with it.
       */
      const heldDays = Math.max(
        0,
        Math.floor((event.at.getTime() - entry.lot.acquiredAt.getTime()) / DAY_MS)
      );
      realized.push({
        proceedsUsd: proceeds,
        costUsd: cost,
        longTerm: heldDays > 365,
        chain: asset.chain,
        address: asset.address,
        symbol: asset.symbol,
        quantity: entry.quantity,
        at: event.at,
        txHash: event.txHash,
        kind: event.kind,
        label: event.label,
        acquiredAt: entry.lot.acquiredAt,
        holdingDays: heldDays,
        // Both sides' caveats travel with the row: the event's (an assumed sale)
        // and the lot's (an estimated basis) both bear on whether the gain is
        // real, and either alone tells half the story.
        flags: [...new Set<BasisFlag>([...event.flags, ...entry.lot.flags])],
      });
    }
  };

  for (const event of events) {
    switch (event.treatment) {
      case 'ignore':
        break;

      case 'income':
      case 'acquire': {
        for (const asset of event.received) {
          acquire(event, asset, asset.priceUsd, asset.priceDate, resolveFlags(event.flags, asset), null, event.at);
        }
        break;
      }

      case 'dispose': {
        // Nothing was received, so the proceeds are what left, valued that day.
        for (const asset of event.given) {
          const proceeds = asset.priceUsd === null ? null : asset.priceUsd * asset.amount;
          dispose(event, asset, proceeds);
        }
        break;
      }

      case 'swap': {
        /*
         * Proceeds are measured from whichever side can be priced, preferring
         * what was received. In a swap the two sides are the same value by
         * definition, so either works — and one of them is often a token with
         * no feed, which is why both are tried before giving up.
         */
        const proceeds = sideValue(event.received) ?? sideValue(event.given);
        for (const asset of event.given) {
          const share = shareOf(asset, event.given);
          dispose(event, asset, proceeds === null ? null : proceeds * share);
        }
        for (const asset of event.received) {
          const share = shareOf(asset, event.received);
          const cost =
            proceeds === null || asset.amount <= 0 ? null : (proceeds * share) / asset.amount;
          acquire(event, asset, cost, asset.priceDate, event.flags, null, event.at);
        }
        break;
      }

      case 'carry': {
        /*
         * Consume everything on the way out, then re-open one lot per consumed
         * source lot per inbound asset. Splitting per source lot rather than
         * pooling into one is what preserves the acquisition dates: a wrap of
         * FLR bought across four dates produces four WFLR lots with those four
         * dates, not one lot dated today.
         *
         * Each source lot is reduced to a single number — `fraction`, its share
         * of everything that went in — so that it can be given that same share
         * of everything that came out. For the ordinary one-in-one-out case
         * (wrap, unwrap, stake) that is just the lot's share of the outbound
         * amount. For a two-token pool deposit the outbound assets are weighted
         * by value first, because 1,000 FLR and 12 USDT are comparable in
         * dollars and meaningless to add as counts.
         */
        const sources: { lot: WorkingLot; quantity: number; fraction: number }[] = [];

        for (const asset of event.given) {
          const weight = shareOf(asset, event.given);
          const { taken, shortfall } = consume(pools, asset.key, asset.amount, method);

          for (const entry of taken) {
            sources.push({
              lot: entry.lot,
              quantity: entry.quantity,
              fraction: asset.amount > 0 ? weight * (entry.quantity / asset.amount) : 0,
            });
          }

          if (shortfall > 1e-9) {
            // Part of what left was never seen arriving. Stand in a basis-less
            // source so the inbound quantity still balances instead of the
            // missing share being silently handed to the lots that do exist.
            sources.push({
              lot: {
                id: nextId(event),
                key: asset.key,
                chain: asset.chain,
                address: asset.address,
                symbol: asset.symbol,
                walletId: event.walletId,
                acquiredAt: event.at,
                txHash: event.txHash,
                origin: event.kind,
                originLabel: event.label,
                originalQuantity: shortfall,
                quantity: 0,
                costPerUnit: asset.priceUsd,
                priceDate: asset.priceDate,
                flags: new Set<BasisFlag>([
                  ...resolveFlags(['basis_unknown'], asset),
                  'oversold',
                ]),
                carriedFrom: null,
              },
              quantity: shortfall,
              fraction: asset.amount > 0 ? weight * (shortfall / asset.amount) : 0,
            });
          }
        }

        if (sources.length === 0) {
          // Nothing to carry from — treat the inbound as an unexplained arrival
          // rather than dropping it, which would lose the tokens entirely.
          for (const asset of event.received) {
            acquire(
              event,
              asset,
              asset.priceUsd,
              asset.priceDate,
              resolveFlags([...event.flags, 'basis_unknown'], asset),
              null,
              event.at
            );
          }
          break;
        }

        for (const asset of event.received) {
          // How much of the pooled basis this asset should carry, by value.
          const assetShare = shareOf(asset, event.received);

          for (const entry of sources) {
            const quantity = asset.amount * entry.fraction;
            if (quantity <= 1e-12) continue;
            /*
             * Basis travels in dollars, not per unit: the WFLR out of a wrap
             * costs what the FLR that made it cost, even when the counts differ
             * because the ratio is not 1:1 — sFLR shares and LP tokens both do
             * that. Dividing the carried dollars by the new count is what keeps
             * the two consistent.
             */
            const carriedCost =
              entry.lot.costPerUnit === null
                ? null
                : entry.lot.costPerUnit * entry.quantity * assetShare;
            const perUnit = carriedCost === null ? null : carriedCost / quantity;
            acquire(
              event,
              { ...asset, amount: quantity },
              perUnit,
              entry.lot.priceDate,
              [...new Set<BasisFlag>([...event.flags, ...entry.lot.flags])],
              entry.lot.symbol === asset.symbol ? entry.lot.carriedFrom : entry.lot.symbol,
              // The clock keeps running from the original purchase.
              entry.lot.acquiredAt
            );
          }
        }
        break;
      }
    }
  }

  const lots: WorkingLot[] = [];
  for (const pool of pools.values()) {
    for (const lot of pool) if (lot.quantity > 1e-12) lots.push(lot);
  }

  return { lots, realized, unmatchedProceedsUsd, unmatched, disposals };
}

/**
 * An asset's share of its side of an event, by value where possible.
 *
 * By value rather than by count because the two sides of a swap are equal in
 * dollars and unrelated in units — 1,000 FLR for 12 USDT splits 50/50 by value
 * and 98.8/1.2 by count. Falls back to an even split when nothing is priceable,
 * which is arbitrary but at least does not scale with an irrelevant unit size.
 */
export function shareOf(asset: EventAsset, side: EventAsset[]): number {
  if (side.length === 1) return 1;
  let total = 0;
  let mine = 0;
  for (const entry of side) {
    if (entry.priceUsd === null) {
      total = 0;
      break;
    }
    const value = entry.priceUsd * entry.amount;
    total += value;
    if (entry === asset) mine = value;
  }
  if (total > 0) return mine / total;
  return 1 / side.length;
}