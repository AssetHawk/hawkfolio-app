/**
 * The transaction ledger — shared vocabulary.
 *
 * Everything the app showed before this file existed was *current state*: what
 * you hold now, what a position is worth now. A ledger is the other kind of
 * data — what happened, when, and in which direction — and it is the thing
 * cost basis, realized P&L, income summaries and position history are all
 * derived from. None of those can exist until this does.
 *
 * Two rules run through the whole design.
 *
 * **This is informational, never a tax document.** We record observations about
 * a public chain and label them in plain language. We do not compute anyone's
 * tax position, and every surface that shows this data carries `LEDGER_
 * DISCLAIMER`. The user is the one who decides what a transaction *means*,
 * which is why every entry is editable and every classification carries its
 * confidence out loud rather than presenting a guess as a fact.
 *
 * **Chain-provided text is untrusted input.** A token's `symbol()` is a string
 * an attacker chooses. See `sanitizeSymbol` — the Flare pools reader learned
 * this the hard way, and the same rule applies with more force here, because a
 * ledger surfaces *every* token that ever touched the wallet rather than only
 * the ones still held.
 */

/**
 * What kind of event this is. Deliberately coarse: the point is a taxonomy the
 * user can filter and reason about, not a faithful reproduction of every
 * protocol's internal vocabulary.
 *
 * The ordering here is the order they appear in filter menus — grouped by what
 * they mean for a portfolio (income, then position changes, then movement,
 * then noise) rather than alphabetically.
 */
export const LEDGER_KINDS = [
  /** Tokens received from a protocol at no cost. Income, in tax terms. */
  'reward_claim',
  /** Same, but distributed without the user asking — see `autoClaim`. */
  'reward_auto',
  /** FLR → WFLR and back. Not a disposal: same asset, different wrapper. */
  'wrap',
  'unwrap',
  /** One asset out, another in. */
  'swap',
  /** Liquidity into or out of a pool. */
  'lp_add',
  'lp_remove',
  /** Delegation, staking, and their reversals. */
  'stake',
  'unstake',
  'delegate',
  /**
   * XRPL escrow. Locking is deliberately *not* `transfer_out`: the XRP leaves
   * the spendable balance but never leaves the user's ownership, and booking it
   * as a disposal would invent a sale of every escrowed amount.
   */
  'escrow_lock',
  'escrow_release',
  /** An NFT changed hands. The fungible leg is what we can record. */
  'nft_trade',
  /** FAssets: FXRP minted against collateral, or redeemed back to XRP. */
  'fasset_mint',
  'fasset_redeem',
  /** Lending. */
  'borrow',
  'repay',
  /** Plain movement of value in or out of the wallet. */
  'transfer_in',
  'transfer_out',
  /**
   * XRPL order book. An offer that filled immediately is a `swap`; these two
   * are the ones that only changed the book — a fee was paid and nothing moved.
   */
  'offer_create',
  'offer_cancel',
  /** Opening, adjusting or removing an XRPL trust line. Moves nothing. */
  'trustline',
  /** Spending gas with no asset movement we can see — approvals and the like. */
  'approve',
  'contract_call',
  /** We saw it and could not say what it was. Never silently hidden. */
  'unclassified',
] as const;

export type LedgerKind = (typeof LEDGER_KINDS)[number];

/**
 * Human labels. Kept here rather than in the classifier so the page, the filter
 * menu and any future export all say the same words for the same event.
 */
export const LEDGER_KIND_LABELS: Record<LedgerKind, string> = {
  reward_claim: 'Reward claim',
  reward_auto: 'Automatic reward',
  wrap: 'Wrap',
  unwrap: 'Unwrap',
  swap: 'Swap',
  lp_add: 'Add liquidity',
  lp_remove: 'Remove liquidity',
  stake: 'Stake',
  unstake: 'Unstake',
  delegate: 'Delegate',
  escrow_lock: 'Escrow locked',
  escrow_release: 'Escrow released',
  nft_trade: 'NFT trade',
  fasset_mint: 'FAsset mint',
  fasset_redeem: 'FAsset redeem',
  borrow: 'Borrow',
  repay: 'Repay',
  transfer_in: 'Received',
  transfer_out: 'Sent',
  offer_create: 'Offer placed',
  offer_cancel: 'Offer cancelled',
  trustline: 'Trust line',
  approve: 'Approval',
  contract_call: 'Contract call',
  unclassified: 'Unclassified',
};

/**
 * The kinds that put new tokens in the user's hands at no cost — the ones an
 * income summary is built from. Exported so the claims view and the ledger can
 * never drift apart on what counts as a reward.
 *
 * `wrap` is deliberately **not** here even though it mints WFLR from the zero
 * address. Wrapping is a change of container, not income, and on a busy account
 * there can be a great many of them — treating mint-from-zero as income would
 * overstate rewards by that many events. That distinction is the single
 * highest-consequence line in the classifier.
 */
export const INCOME_KINDS: readonly LedgerKind[] = [
  'reward_claim',
  'reward_auto',
];

export function isIncomeKind(kind: LedgerKind): boolean {
  return INCOME_KINDS.includes(kind);
}

/**
 * How much we trust our own classification.
 *
 * - `high` — the method signature and the token flow both agree, against a
 *   contract we have identified by name.
 * - `medium` — the shape is unambiguous but the protocol is not one we know.
 * - `low` — inferred from token movement alone. Shown with a marker so the
 *   user knows to check it.
 *
 * Surfacing this is not decoration. A tax-prep tool that presents a guess with
 * the same confidence as a fact is worse than one that admits the difference.
 */
export const LEDGER_CONFIDENCES = ['high', 'medium', 'low'] as const;
export type LedgerConfidence = (typeof LEDGER_CONFIDENCES)[number];

/** Which way an asset moved, from the tracked wallet's point of view. */
export const LEDGER_DIRECTIONS = ['in', 'out'] as const;
export type LedgerDirection = (typeof LEDGER_DIRECTIONS)[number];

/**
 * One asset movement inside a transaction. A swap has two of these, a claim
 * one, a multi-hop route can have several.
 */
export interface LedgerAsset {
  /** Lower-cased contract address, or `native` for the chain's own coin. */
  address: string;
  /**
   * Display symbol. `null` means the chain's own answer was rejected as
   * untrustworthy — the UI shows the address instead. Never render a symbol
   * that did not come from either the registry or `sanitizeSymbol`.
   */
  symbol: string | null;
  /** Signed by `direction`, not by this number: always positive. */
  amount: number;
  direction: LedgerDirection;
  /**
   * `true` only when the contract is in the verified registry. Anything else
   * may be counterfeit, and must never be priced or counted in a total.
   */
  verified: boolean;
}

/** One classified transaction, as the client sees it. */
export interface LedgerEntry {
  id: string;
  chain: string;
  walletId: string;
  walletLabel: string;
  /** The tracked address, lower-cased. */
  address: string;
  txHash: string;
  blockNumber: number;
  /** ISO string. The moment of the block, which is when control changed. */
  timestamp: string;
  kind: LedgerKind;
  confidence: LedgerConfidence;
  /** Human-readable protocol name, when we recognise the counterparty. */
  protocol: string | null;
  counterparty: string | null;
  assets: LedgerAsset[];
  /** Gas paid, in the chain's native unit. Zero when the user was not sender. */
  fee: number;
  /** What we called it. Always present. */
  autoLabel: string;
  /** What the user called it. Wins over `autoLabel` wherever shown. */
  userLabel: string | null;
  /** User-marked movement between their own wallets — not a disposal. */
  internalTransfer: boolean;
  /** Whether the user has edited this entry's classification. */
  edited: boolean;
}

/**
 * The disclaimer. One constant, rendered on every page and destined for the
 * head of every export, so it cannot drift between surfaces or be forgotten on
 * a new one.
 */
export const LEDGER_DISCLAIMER =
  'This is not tax, legal, or financial advice. Data is for informational ' +
  'purposes only. Consult a qualified professional. You are solely ' +
  'responsible for your tax filings and for verifying all data.';

/** Short form, for places a full paragraph would crowd out the content. */
export const LEDGER_DISCLAIMER_SHORT =
  'Informational only — not tax advice. Verify all data.';

/**
 * Decide whether a chain-supplied token symbol is safe to display.
 *
 * The threat is not a wrong label, it is a *chosen* one. Token `name()` and
 * `symbol()` are arbitrary strings written by whoever deployed the contract,
 * and airdropping a worthless token into a wallet costs nothing — so a symbol
 * is an attacker's free billboard inside our UI. The Flare pools slice found
 * such positions on real wallets, carrying strings like
 * `Owem.org ❙ bridge` and a counterfeit `USD₮0`.
 *
 * A ledger cannot use the pools reader's answer of "registry or nothing":
 * history legitimately contains dozens of small tokens that will never be in a
 * price registry, and blanking them all would make the page useless. So this
 * is the middle rule — **all-or-nothing, never partial cleanup**:
 *
 * - non-ASCII of any kind is rejected outright, which kills the homoglyph and
 *   dingbat tricks (`₮`, `❙`, `❖`) in one line;
 * - anything domain-shaped is rejected, because a domain is the payload;
 * - anything with characters outside a plain ticker alphabet is rejected
 *   rather than stripped, since stripping produces a *plausible* symbol from a
 *   hostile string, which is worse than showing none.
 *
 * Rejection is not data loss: the caller falls back to the contract address,
 * which is hex, unforgeable, and exactly what a user needs to look the token
 * up for themselves.
 *
 * Note this runs only on tokens *outside* the verified registry. A real
 * `USD₮0` still displays correctly, because it is matched by address and takes
 * its symbol from the registry — while the counterfeit at another address
 * falls through to here, fails the non-ASCII test, and renders as hex.
 */
export function sanitizeSymbol(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Longer than any real ticker; also caps the width of the damage.
  if (trimmed.length > 16) return null;

  // Anything outside printable ASCII. Homoglyphs, dingbats, RTL overrides.
  if (!/^[\x20-\x7E]+$/.test(trimmed)) return null;

  // Domain-shaped: a dot followed by letters. `.org`, `.io`, `.xyz`.
  if (/\.[a-z]{2,}/i.test(trimmed)) return null;

  // A plain ticker alphabet. Dots and dashes are allowed because real symbols
  // use them (`USDC.e`, `WFLR-APS_LP`), but the domain test above already
  // rejected the dangerous shape.
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(trimmed)) return null;

  return trimmed;
}

/** Filter state, shared so the query and the page cannot disagree on shape. */
export interface LedgerFilters {
  chain: string | null;
  walletId: string | null;
  kind: LedgerKind | null;
  /** Free text over label, symbol, hash, protocol. */
  search: string | null;
  /** ISO dates, inclusive. */
  from: string | null;
  to: string | null;
}

export interface LedgerPage {
  entries: LedgerEntry[];
  /** Total matching the filter, before pagination. */
  total: number;
  /** Counts per kind across the whole filtered set — drives the filter menu. */
  countsByKind: Record<string, number>;
  /** When each wallet was last ingested, so the page can say how fresh it is. */
  lastSyncedAt: string | null;
  /** Wallets on supported chains that have never been ingested. */
  unsyncedWallets: number;
}

/**
 * The chains with a ledger ingester, and where to look a transaction up.
 *
 * **This is the single source of truth for "does this chain have history".**
 * `LEDGER_CHAINS` on the server is derived from it, and every page that shows
 * ledger-derived data reads it from here.
 *
 * It lives in `shared/` because the alternative was tried and drifted. Both
 * `HistoryPage` and `BasisPage` kept private copies, on the reasoning that the
 * server module pulls in the Store layer and so cannot be imported by a page.
 * `BasisPage`'s copy then listed only Flare — so on an account with thousands of XRP
 * rows and fewer Flare ones, the wallet filter offered no XRP wallet and XRP
 * lots got no explorer link, because "chain is in my explorer map" had been
 * quietly standing in for "chain has an ingester". Those are two different
 * questions and they only look like one until a chain is added. Nothing in this
 * file imports anything, so both sides can read it.
 */
export interface LedgerChainMeta {
  label: string;
  explorerTx: string;
  /** The native currency transaction fees are denominated in. */
  feeSymbol: string;
}

export const LEDGER_CHAIN_META = {
  ethereum: {
    // The same Blockscout instance the ingester reads, so a row's link always
    // points at the data the row was built from.
    label: 'Ethereum',
    explorerTx: 'https://eth.blockscout.com/tx/',
    feeSymbol: 'ETH',
  },
  flare: {
    label: 'Flare',
    explorerTx: 'https://flare-explorer.flare.network/tx/',
    feeSymbol: 'FLR',
  },
  xrp: {
    // XRPL identifies a transaction by hash, same as an EVM chain, so the link
    // pattern is identical even though nothing else about the ledger is.
    label: 'XRP Ledger',
    explorerTx: 'https://livenet.xrpl.org/transactions/',
    feeSymbol: 'XRP',
  },
} as const satisfies Record<string, LedgerChainMeta>;

export type LedgerChain = keyof typeof LEDGER_CHAIN_META;

/** Chains with an ingester today. Filter menus are built from this. */
export const LEDGER_CHAIN_IDS = Object.keys(LEDGER_CHAIN_META) as LedgerChain[];

/**
 * The label and explorer for a chain, or null when we have no ingester for it.
 *
 * A function rather than a bare index because the map is `as const` — indexing
 * it with an arbitrary string is a type error, and widening it to
 * `Record<string, …>` to silence that would also let a typo compile.
 */
export function ledgerChainMeta(chain: string): LedgerChainMeta | null {
  // Own properties only. A plain index would hand back `Object.prototype.toString`
  // for a chain id of `"toString"`, and chain ids come off database rows.
  if (!Object.prototype.hasOwnProperty.call(LEDGER_CHAIN_META, chain)) return null;
  return LEDGER_CHAIN_META[chain as LedgerChain];
}

/**
 * Whether a wallet's chain produces ledger history at all.
 *
 * Goes through `ledgerChainMeta` rather than `chain in LEDGER_CHAIN_META`,
 * because `in` walks the prototype and so answers yes for `toString` and
 * `constructor`. Chain ids come off database rows, and a lookup that can be
 * talked into a false positive by a string is not one to leave in a file that
 * decides what appears in a tax-adjacent filter.
 */
export function hasLedger(chain: string): boolean {
  return ledgerChainMeta(chain) !== null;
}

/** The explorer transaction URL for a chain, or null if we have no ingester. */
export function explorerTxUrl(chain: string, txHash: string): string | null {
  const meta = ledgerChainMeta(chain);
  return meta ? `${meta.explorerTx}${txHash}` : null;
}
