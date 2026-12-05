/**
 * Cost basis and lot tracking — shared vocabulary.
 *
 * A "lot" is one acquisition of one token in one wallet: how much arrived, when,
 * and what it was worth at that moment. Every later disposal eats into lots, and
 * which lots it eats determines the gain. That choice is the accounting method,
 * and it is the user's to make — so all of them are computed and shown side by
 * side rather than one being picked for them.
 *
 * Four judgements shape this engine, and each is stated on the page because a
 * silent assumption here quietly changes someone's tax position:
 *
 * **Changing container is not disposing.** Wrapping FLR into WFLR, staking into
 * sFLR, or delegating leaves the user holding the same economic asset. The lot
 * survives — same basis, and critically the same acquisition date, so the
 * holding-period clock is not reset. Treating a wrap as a sale would invent a
 * gain that never happened.
 *
 * **Tokens arriving from outside our view have no basis.** A `transfer_in` from
 * an address we do not track was bought somewhere we cannot see. We record the
 * quantity, flag the lot, and refuse to guess a cost of zero — a zero basis
 * silently overstates every future gain by the full purchase price.
 *
 * **A transfer out is not automatically a sale.** Moving tokens between one's
 * own wallets is not a taxable event, but on-chain it looks identical to selling
 * them. Rows the user has not marked as internal are treated as disposals and
 * flagged as such, with marking-as-internal on the history page as the fix.
 *
 * **Some treatments are genuinely contested.** Whether adding to a liquidity
 * pool is a disposal is not settled, and it is not ours to settle. We apply one
 * treatment, say which, and count how many rows depend on it.
 */

/**
 * Which lots a disposal consumes.
 *
 * `specific` is deliberately present but not computed: choosing lots per
 * disposal needs a selection UI and somewhere to store the choices. Listing it
 * as unavailable is more useful than approximating it with one of the others.
 */
export const BASIS_METHODS = ['fifo', 'lifo', 'hifo', 'specific'] as const;
export type BasisMethod = (typeof BASIS_METHODS)[number];

export const BASIS_METHOD_LABELS: Record<BasisMethod, string> = {
  fifo: 'FIFO',
  lifo: 'LIFO',
  hifo: 'HIFO',
  specific: 'Specific ID',
};

export const BASIS_METHOD_NOTES: Record<BasisMethod, string> = {
  fifo: 'First in, first out — the oldest tokens are sold first. The most common default, and the one that tends to produce long-term holding periods.',
  lifo: 'Last in, first out — the newest tokens are sold first. Holding periods stay short, which usually means short-term treatment.',
  hifo: 'Highest in, first out — the most expensive tokens are sold first. Minimises the reported gain, and ignores holding period when choosing.',
  specific:
    'Specific identification — you pick which lots each sale draws from. Not available yet: it needs a per-disposal picker and a record of every choice you make, so approximating it here would be misleading.',
};

/** Methods this engine actually computes. */
export const COMPUTED_BASIS_METHODS: BasisMethod[] = ['fifo', 'lifo', 'hifo'];

/**
 * Why a lot or a disposal needs a human look. Ordered by how much it distorts
 * the numbers if ignored.
 */
export const BASIS_FLAGS = [
  'basis_estimated',
  'basis_unknown',
  'basis_unpriced',
  'assumed_disposal',
  'contested_treatment',
  'oversold',
] as const;
export type BasisFlag = (typeof BASIS_FLAGS)[number];

export const BASIS_FLAG_LABELS: Record<BasisFlag, string> = {
  basis_estimated: 'Basis estimated',
  basis_unknown: 'Basis unknown',
  basis_unpriced: 'No price at acquisition',
  assumed_disposal: 'Assumed a sale',
  contested_treatment: 'Contested treatment',
  oversold: 'More sold than we saw arrive',
};

export const BASIS_FLAG_NOTES: Record<BasisFlag, string> = {
  basis_estimated:
    'These tokens arrived from an address we do not track, so what you actually paid happened outside our view. The basis shown is the market value on the day they arrived — a stand-in, not a purchase price. If they were bought earlier or elsewhere, the real figure is different and only you can supply it.',
  basis_unknown:
    'These tokens arrived from outside our view and the token has no price feed we trust, so there is nothing to estimate from. The quantity is tracked and the cost is left blank — a zero would overstate every future gain by the whole purchase price.',
  basis_unpriced:
    'The acquisition date is known but the token has no price feed we trust, so we cannot put a dollar figure on the basis. The quantity is still tracked.',
  assumed_disposal:
    'Tokens left this wallet and the row is not marked as an internal transfer, so it is counted as a sale. If it went to another wallet of yours, mark it internal on the history page and it will stop producing a gain.',
  contested_treatment:
    'Whether this event is a disposal is genuinely unsettled — pool deposits and withdrawals are the usual case. We apply one treatment consistently and flag it so you and your accountant can decide.',
  oversold:
    'More of this token was disposed of than we ever saw arrive, so part of the sale has no lot behind it. Usually it means history is missing from before your first tracked transaction. It also happens with rebasing tokens such as stETH, whose balance grows daily without any transaction we can read — that growth is staking income, and only you can supply what it amounted to.',
};

/** What the engine did with an event, so a row's treatment can be explained. */
export const BASIS_TREATMENTS = [
  'acquired',
  'income',
  'disposed',
  'carried',
  'ignored',
] as const;
export type BasisTreatment = (typeof BASIS_TREATMENTS)[number];

export const BASIS_TREATMENT_LABELS: Record<BasisTreatment, string> = {
  acquired: 'Opened a lot',
  income: 'Income, at value received',
  disposed: 'Closed lots',
  carried: 'Basis carried across',
  ignored: 'Not a basis event',
};

/** One open acquisition, with whatever is left of it. */
export interface BasisLot {
  id: string;
  chain: string;
  walletId: string;
  walletLabel: string;
  symbol: string;
  address: string;
  /** ISO. The original acquisition, preserved across wraps and stakes. */
  acquiredAt: string;
  /** Transaction that opened the lot. */
  txHash: string;
  /** Ledger kind that opened it, e.g. `reward_claim`. */
  origin: string;
  /** Human phrase for the origin, e.g. "FTSO rewards". */
  originLabel: string;
  /** What arrived. */
  originalQuantity: number;
  /** What is still held after disposals under the selected method. */
  quantity: number;
  /** USD per token at acquisition. Null when unknown or unpriceable. */
  costPerUnit: number | null;
  /** Basis of the remaining `quantity`. Null when `costPerUnit` is null. */
  costUsd: number | null;
  /** Daily close date used for `costPerUnit`. */
  priceDate: string | null;
  /** Whole days held as of now. */
  holdingDays: number;
  /** Held over a year — the usual long/short-term line in the US. */
  longTerm: boolean;
  /** Current price, USD. Null when the token has no live feed. */
  currentPriceUsd: number | null;
  currentValueUsd: number | null;
  /** `currentValueUsd - costUsd`. Null when either side is unknown. */
  unrealizedUsd: number | null;
  flags: BasisFlag[];
  /** The lot's symbol changed on the way here, e.g. FLR → WFLR. */
  carriedFrom: string | null;
}

/**
 * One closed position — a disposal matched against one lot.
 *
 * A disposal of 1,000 FLR that draws on four lots produces four of these, not
 * one, because the gain on each is a different number: they were acquired on
 * different days at different prices, and two of them may be long-term while
 * the others are not. Collapsing them into a single row would force one holding
 * period and one basis onto facts that have four of each.
 *
 * Only disposals with **both** halves known appear here. One where the lot had
 * no basis contributes to `unmatchedProceedsUsd` instead — a row saying
 * "proceeds $400, basis blank, gain $400" would be read as a gain.
 */
export interface BasisDisposal {
  method: BasisMethod;
  chain: string;
  symbol: string;
  address: string;
  quantity: number;
  /** ISO. When the tokens left. */
  disposedAt: string;
  txHash: string;
  /** Ledger kind of the disposing event. */
  kind: string;
  label: string;
  /** ISO. Acquisition of the lot consumed, carried across wraps. */
  acquiredAt: string;
  holdingDays: number;
  longTerm: boolean;
  proceedsUsd: number;
  costUsd: number;
  gainUsd: number;
  flags: BasisFlag[];
}

/** All open lots of one token, in one wallet-agnostic roll-up. */
export interface BasisAssetGroup {
  symbol: string;
  address: string;
  /**
   * Which chain the token lives on. Part of the group's identity, not
   * decoration: two chains can carry the same symbol for different assets, and
   * `/pnl` reuses this shape as its open-position row, where a bare "FXRP" with
   * no chain beside it would be ambiguous the moment a second chain issues one.
   */
  chain: string;
  quantity: number;
  /** Basis of the lots we could value. */
  costUsd: number;
  /** Quantity whose basis is unknown — excluded from `costUsd`. */
  quantityWithoutBasis: number;
  currentPriceUsd: number | null;
  currentValueUsd: number | null;
  unrealizedUsd: number | null;
  lotCount: number;
  /** Oldest open acquisition, ISO. */
  firstAcquiredAt: string;
  longTermQuantity: number;
}

/** What one method would produce, for the comparison. */
export interface BasisMethodResult {
  method: BasisMethod;
  /** Null when the method is not computed. */
  realizedUsd: number | null;
  /** Proceeds of the disposals that had a basis behind them. */
  proceedsUsd: number | null;
  /**
   * Proceeds of disposals whose lots carried no basis, so no gain could be
   * computed. Reported separately rather than folded in: a gain figure that
   * silently covers only part of what was sold is the kind of number someone
   * would file a return on.
   */
  unmatchedProceedsUsd: number | null;
  costUsd: number | null;
  shortTermUsd: number | null;
  longTermUsd: number | null;
  disposalCount: number;
  /** Disposals we could not fully back with lots. */
  unmatchedCount: number;
  available: boolean;
}

export interface BasisFlagCount {
  flag: BasisFlag;
  count: number;
}

export interface BasisSummary {
  /** Basis of everything still open, where known. */
  totalCostUsd: number;
  /** Live value of everything still open, where priceable. */
  totalValueUsd: number;
  unrealizedUsd: number;
  lotCount: number;
  assetCount: number;
  /** Lots carrying no dollar basis — the honest hole in `totalCostUsd`. */
  lotsWithoutBasis: number;
  /** Open lots we cannot value today, so absent from `totalValueUsd`. */
  lotsWithoutPrice: number;
  /** Every method, computed or not, for side-by-side comparison. */
  methods: BasisMethodResult[];
  flags: BasisFlagCount[];
  /** Ledger rows the engine read, so coverage is visible. */
  eventsRead: number;
  /** Rows that moved no tracked asset and were skipped. */
  eventsIgnored: number;
}

export interface BasisFilters {
  method: BasisMethod;
  walletId: string | null;
  symbol: string | null;
  /** Free text over symbol, wallet label and origin. */
  search: string | null;
  /** Only lots held over a year, or only under. Null for both. */
  term: 'long' | 'short' | null;
}

export interface BasisPage {
  method: BasisMethod;
  lots: BasisLot[];
  groups: BasisAssetGroup[];
  summary: BasisSummary;
  /** Open lots matching the filter, before pagination. */
  total: number;
  /** Symbols with at least one open lot, for the picker. */
  symbols: string[];
  /** Verbatim from `FMV_METHOD_NOTE` — the client cannot show a value without it. */
  fmvNote: string;
  lastSyncedAt: string | null;
}
