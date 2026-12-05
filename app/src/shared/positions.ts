/**
 * DeFi position history — the shared vocabulary.
 *
 * A *position* is value of yours that is sitting somewhere other than your own
 * wallet: liquidity in a pool, an LP token in a farm, collateral behind a
 * minted FAsset, a debt. The ledger records the moments value moved into and
 * out of those places; this module is the language for stitching those moments
 * back into the thing they belong to.
 *
 * Three rules govern every figure here, and each exists because the obvious
 * alternative would state something the data cannot support:
 *
 * 1. **An event is valued only if every priced-relevant leg on it is priced.**
 *    Half-valuing a two-token deposit understates the position by exactly the
 *    unpriced side, and the resulting number looks as authoritative as a real
 *    one. Either the whole event is valued or it counts as unpriced. This is
 *    the same verdict rule the claims reader applies, for the same reason: the
 *    one time it was decided per *leg* in one place and per *row* in another,
 *    two pages disagreed by $16.71.
 *
 * 2. **"Withdrawn minus contributed" is a result only for a closed position.**
 *    While a position is open the same subtraction is a cash-flow figure with a
 *    large missing term — whatever is still in the pool — and calling it profit
 *    would report every open position as a near-total loss.
 *
 * 3. **A status of `unknown` is a real answer and is never rounded to `open`.**
 *    Some venues hand out a receipt this app cannot read (a concentrated
 *    liquidity NFT, for one). Guessing "open" there would invent holdings;
 *    guessing "closed" would erase them.
 */

/**
 * What kind of place the value went.
 *
 * Derived from the event kinds seen, not declared by any protocol, so a venue
 * that later starts being classified differently moves category without a code
 * change.
 */
export const POSITION_CATEGORIES = ['liquidity', 'farm', 'lending', 'fasset'] as const;
export type PositionCategory = (typeof POSITION_CATEGORIES)[number];

export const POSITION_CATEGORY_LABELS: Record<PositionCategory, string> = {
  liquidity: 'Liquidity pool',
  farm: 'Farm / staking',
  lending: 'Borrowing',
  fasset: 'FAsset',
};

/** Short explanation shown next to each category, so the grouping is not a mystery. */
export const POSITION_CATEGORY_NOTES: Record<PositionCategory, string> = {
  liquidity: 'Tokens deposited into a pool in exchange for a share of it.',
  farm: 'A token handed to a contract that pays for holding it.',
  lending: 'Value borrowed against collateral. Repayment closes it.',
  fasset: 'FXRP minted against an agent’s collateral, or redeemed back.',
};

export const POSITION_STATUSES = ['open', 'partial', 'closed', 'unknown'] as const;
export type PositionStatus = (typeof POSITION_STATUSES)[number];

export const POSITION_STATUS_LABELS: Record<PositionStatus, string> = {
  open: 'Open',
  partial: 'Partly exited',
  closed: 'Closed',
  unknown: 'Unknown',
};

/**
 * Which side of the position the size asset sits on.
 *
 * - `receipt` — the venue gave you a token standing for your share (an LP
 *   token, sFLR, a vault share). You hold it; its balance falling to zero means
 *   you have exited.
 * - `committed` — you gave the venue a token and got no receipt (most farms).
 *   They hold it; the amount you have handed over net of what came back is the
 *   position.
 *
 * The distinction is not cosmetic: it decides the *sign* of the balance
 * calculation, and getting it backwards would report every closed position as
 * open at negative size.
 */
export const POSITION_SHAPES = ['receipt', 'committed', 'unknown'] as const;
export type PositionShape = (typeof POSITION_SHAPES)[number];

/** One transaction in a position's life. */
export interface PositionEvent {
  id: string;
  txHash: string;
  timestamp: string;
  kind: string;
  kindLabel: string;
  /** What the user called it, if they relabelled it on `/history`. */
  label: string;
  /** Did this event put value in (`entry`) or take value out (`exit`)? */
  role: 'entry' | 'exit';
  /** Legs, already signed by direction for display. */
  legs: PositionLeg[];
  /**
   * USD moved by this event at that day's close, or `null` when rule 1 above
   * refused to value it. Positive for an entry, positive for an exit — the sign
   * lives in `role`, not here, so a reader cannot mistake one for the other.
   */
  valueUsd: number | null;
  /** Native-unit fee, for the fee column. */
  fee: number;
}

export interface PositionLeg {
  address: string;
  symbol: string | null;
  amount: number;
  direction: 'in' | 'out';
  /** Registry-verified. Anything else is never priced. */
  verified: boolean;
  /** `null` when there is no feed for it, or none for that day. */
  valueUsd: number | null;
}

export interface Position {
  /** Stable across reads: chain, category and the asset set that identifies the venue. */
  id: string;
  chain: string;
  category: PositionCategory;
  /** Protocol name where recognised, else a shortened contract address. */
  venue: string;
  /** The contract we saw, when there was one. Null on XRPL, which has no router. */
  venueAddress: string | null;
  /**
   * How the position is named to the user — the underlying tokens, e.g.
   * "FLR + APS". Built from the assets themselves, never from a pool registry.
   */
  title: string;
  status: PositionStatus;
  shape: PositionShape;

  /** The asset whose balance measures the position, when one was identified. */
  sizeSymbol: string | null;
  sizeAddress: string | null;
  /** How much of it the position still represents. `null` when `shape` is unknown. */
  sizeRemaining: number | null;
  /** The largest the position ever was, in the same units. For a share-of-total sense. */
  sizeOpened: number | null;
  /**
   * `false` when two assets both fitted the size rule and exits could not break
   * the tie. The status is then inferred and the page says so.
   */
  sizeConfident: boolean;

  openedAt: string;
  /** Last event of any kind. For an open position this is its last activity. */
  lastEventAt: string;
  /** First exit, or `null`. */
  firstExitAt: string | null;
  /** Last exit, or `null`. For a closed position, the day it ended. */
  closedAt: string | null;
  /** Whole days between `openedAt` and `closedAt ?? now`. */
  heldDays: number;

  entryCount: number;
  exitCount: number;
  /**
   * `true` when the ledger holds withdrawals from this position but no deposit
   * into it — the opening happened somewhere we did not read, so no figure here
   * describes a size or a result. Forces `status` to `unknown`.
   */
  openingMissing: boolean;
  /** USD in, summed over the entries rule 1 allowed us to value. */
  contributedUsd: number;
  /** USD out, same basis. */
  withdrawnUsd: number;
  /**
   * `withdrawnUsd - contributedUsd`, but **only** when the position is closed
   * and every one of its events was valued. `null` in every other case — see
   * rule 2. This is the only figure on the page that may be called a result.
   */
  netUsd: number | null;
  /** Events rule 1 refused to value, so the reader knows what the totals miss. */
  unpricedEvents: number;
  /** Native-unit fees across every event. */
  feeTotal: number;

  events: PositionEvent[];
}

export interface PositionsSummary {
  total: number;
  open: number;
  partial: number;
  closed: number;
  unknown: number;
  /** Contributed and withdrawn over the filtered set. Never subtracted from each other. */
  contributedUsd: number;
  withdrawnUsd: number;
  /** Sum of `netUsd` over the closed, fully-valued positions only. */
  closedNetUsd: number;
  closedValuedCount: number;
  /** Closed positions we could not value end to end. */
  closedUnvaluedCount: number;
  unpricedEvents: number;
  feeTotal: number;
  eventCount: number;
}

export interface PositionFilters {
  status: PositionStatus | null;
  category: PositionCategory | null;
  chain: string | null;
}

export interface PositionsPage {
  positions: Position[];
  summary: PositionsSummary;
  chains: string[];
  categories: PositionCategory[];
  /** Verbatim from `FMV_METHOD_NOTE`. */
  fmvNote: string;
  lastSyncedAt: string | null;
  /**
   * Things this page knowingly cannot do, in the user's words rather than a
   * code comment. Rendered on the page — a limitation the reader cannot see is
   * indistinguishable from a bug.
   */
  caveats: string[];
}
