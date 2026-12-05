/**
 * Claims and rewards — shared vocabulary.
 *
 * This is the view the whole tax-prep feature was asked for first, and it is
 * the one with the least room for hand-waving. A reward is *income at the
 * moment it is received*, and the same number becomes the *cost basis* of the
 * tokens received. Get the timestamp, the amount or the value wrong and both
 * halves are wrong together.
 *
 * Three distinctions drive everything here, and each exists because getting it
 * wrong would misstate income:
 *
 * **Automatic versus manual.** An `autoClaim` is executed by somebody else's
 * bot on the user's behalf; a `claim` is a transaction the user sent. The
 * amounts and dates are equally real, but the user asked for these to be
 * visibly separated — they are the events most likely to be missed entirely
 * when reconciling by memory, because no transaction ever left their wallet.
 *
 * **Conversions are not new income.** Some reward claims burn one reward token
 * to deliver another — rFLR in, WFLR out, in a single call. The rFLR was
 * already counted as income when it was granted, so counting the WFLR again
 * would double it. These rows are identified, shown, and held out of the
 * totals with the reason stated rather than being silently dropped.
 *
 * **A missing value is reported, never invented.** Rewards that restake inside
 * the claim move no tokens, and several genuine Flare tokens have no price
 * feed we trust. Those rows appear with an explicit gap flag. An income total
 * that quietly omits them while looking complete is worse than one that says
 * how much it could not value.
 */

/** How the reward arrived. */
export const CLAIM_MODES = ['manual', 'automatic'] as const;
export type ClaimMode = (typeof CLAIM_MODES)[number];

export const CLAIM_MODE_LABELS: Record<ClaimMode, string> = {
  manual: 'Claimed by you',
  automatic: 'Auto-distributed',
};

/**
 * Why a row has no dollar value. Ordered by how much the user can do about it:
 * the first two are ours to fix eventually, the third is theirs to check.
 */
export const CLAIM_GAPS = ['no_amount', 'no_price', 'unverified'] as const;
export type ClaimGap = (typeof CLAIM_GAPS)[number];

export const CLAIM_GAP_LABELS: Record<ClaimGap, string> = {
  no_amount: 'No amount on chain',
  no_price: 'No price for this token',
  unverified: 'Unrecognised token',
};

export const CLAIM_GAP_NOTES: Record<ClaimGap, string> = {
  no_amount:
    'The reward was restaked inside the claim, so no tokens moved and the chain records no amount. The event is real; the size of it is not visible.',
  no_price:
    'This is a genuine token with no price feed we trust. We show the amount and leave the value blank rather than guess it.',
  unverified:
    'This token is not in our verified registry. Its name comes from the contract itself and could be anything, so it is never valued.',
};

/** One asset received (or given up) in a claim. */
export interface ClaimAsset {
  address: string;
  symbol: string | null;
  amount: number;
  /** Daily close used, USD. Null when unpriceable. */
  priceUsd: number | null;
  valueUsd: number | null;
  /** The day the close came from — may be earlier than the receipt if the feed had a gap. */
  priceDate: string | null;
}

/** One reward event. */
export interface ClaimRow {
  id: string;
  chain: string;
  walletId: string;
  walletLabel: string;
  /** ISO. The block time — the moment the user took control of the tokens. */
  timestamp: string;
  txHash: string;
  mode: ClaimMode;
  /** Reward type: the protocol we recognised, e.g. "FTSO rewards". */
  source: string | null;
  /** The paying contract, when there is one. Auto-claims are minted, so none. */
  counterparty: string | null;
  label: string;
  received: ClaimAsset[];
  given: ClaimAsset[];
  /**
   * Tokens went out as well as in — a reward converted into another form,
   * not a fresh receipt. Held out of the income total.
   */
  isConversion: boolean;
  /** Total FMV of `received`, or null when any part could not be valued. */
  fmvUsd: number | null;
  /** Set when `fmvUsd` is null. */
  gap: ClaimGap | null;
  /** The user has corrected this row on the history page. */
  edited: boolean;
}

/** A month in the timeline. */
export interface ClaimMonth {
  /** `YYYY-MM`. */
  month: string;
  usd: number;
  count: number;
}

/** Income grouped by where it came from. */
export interface ClaimSource {
  source: string;
  usd: number;
  count: number;
  /** Null when a source produced both automatic and manual claims. */
  mode: ClaimMode | null;
}

/**
 * Income grouped by the token received.
 *
 * `amount` counts every token received; `usd` counts only what made it into
 * the income total. The two are reported side by side rather than reconciled
 * into one number, because the difference between them — `unvaluedAmount` — is
 * the honest answer to "how much of this did you fail to price". Folding it
 * away would leave a line reading `27,861 rFLR · $0` with no explanation.
 */
export interface ClaimAssetTotal {
  symbol: string;
  amount: number;
  usd: number;
  count: number;
  /** False when nothing of this token could be valued. */
  priced: boolean;
  /** The part of `amount` that carries no value, and why it is not in `usd`. */
  unvaluedAmount: number;
}

export interface ClaimsSummary {
  /** Total FMV at receipt across every valued, non-conversion row. */
  totalUsd: number;
  manualUsd: number;
  automaticUsd: number;
  manualCount: number;
  automaticCount: number;
  /**
   * Rows that carry a dollar value — the ones `totalUsd` is built from.
   *
   * These four counts are disjoint and sum to the number of rows in the
   * filter, so the page can always answer "what happened to the rest".
   */
  valuedCount: number;
  missingAmount: number;
  missingPrice: number;
  conversions: number;
  months: ClaimMonth[];
  bySource: ClaimSource[];
  byAsset: ClaimAssetTotal[];
}

export interface ClaimsFilters {
  /** Calendar year, UTC. Null means all time. */
  year: number | null;
  mode: ClaimMode | null;
  walletId: string | null;
  /** Free text over label, source and token symbol. */
  search: string | null;
}

export interface ClaimsPage {
  rows: ClaimRow[];
  summary: ClaimsSummary;
  /** Total matching the filter, before pagination. */
  total: number;
  /** Years that contain at least one reward, newest first. Drives the picker. */
  years: number[];
  /** Verbatim from `FMV_METHOD_NOTE`, so the client cannot show a value without it. */
  fmvNote: string;
  /** Newest ingest across the ledger, so the page can say how fresh it is. */
  lastSyncedAt: string | null;
}
