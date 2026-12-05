/**
 * Shared vocabulary for the unified asset model.
 *
 * The whole point of Hawkfolio is that a staked ETH position, an index fund, and
 * an NFT collapse into ONE shape. Everything downstream (pricing, allocation,
 * charts) reads these types.
 */

/**
 * Order matters: this is the order the add dialog and every legend read in, and
 * it runs on-chain → markets → off-chain → catch-all. The three off-chain
 * classes are appended rather than inserted, so no stored row changes meaning.
 */
export const ASSET_CLASSES = [
  'crypto',
  'stock',
  'nft',
  'property',
  'cash',
  'insurance',
  'other',
] as const;
export type AssetClass = (typeof ASSET_CLASSES)[number];

/**
 * Classes held as one lump of money rather than a number of units.
 *
 * A house is not 1 unit at $450,000 and a savings account is not 12,000 units
 * at $1 — in both, the unit is a fiction invented to fit the schema. So the
 * schema is left alone (quantity is pinned to 1, the value goes in
 * `manualPrice`) and the *interface* stops asking the question. Every
 * downstream sum, chart and snapshot keeps working untouched, which a second
 * value model would not.
 *
 * `other` is deliberately not in here: it is the catch-all, and people do put
 * countable things in it.
 */
export const LUMP_SUM_CLASSES = ['property', 'cash', 'insurance'] as const;

export function isLumpSumClass(assetClass: AssetClass): boolean {
  return (LUMP_SUM_CLASSES as readonly string[]).includes(assetClass);
}

export const PRICE_MODES = ['live', 'manual'] as const;
export type PriceMode = (typeof PRICE_MODES)[number];

/** Where the price on a row actually came from, resolved at read time. */
export type PriceSource = 'live' | 'manual' | 'unavailable';

/**
 * How a row got here. Wallet rows are owned by a sync and are deliberately NOT
 * merged with manual rows: if you hold 1 SOL in a connected wallet and also
 * typed 1 SOL by hand, collapsing those into "1 SOL" is how a tracker starts
 * lying. Two rows, each labelled with where it came from.
 *
 * `exchange` rows follow exactly the same contract as `wallet` rows — owned by
 * a sync, quantity read-only, deleted when the source stops reporting them.
 * Kept as a distinct value rather than folded into `wallet` because "read from
 * your Coinbase account" and "read from an address on chain" are different
 * claims about where your money is, and the UI has to be able to say which.
 */
export type HoldingOrigin = 'manual' | 'wallet' | 'exchange';

export interface PricedHolding {
  id: string;
  assetClass: AssetClass;
  /** Ticker / collection slug, uppercased for display. */
  symbol: string;
  name: string;
  quantity: number;
  /** Cost per unit in USD, if the user recorded one. */
  unitCost: number | null;
  /** Current unit price in USD, or null when it couldn't be resolved. */
  price: number | null;
  priceSource: PriceSource;
  /** Human-readable reason when priceSource is 'unavailable'. */
  priceNote: string | null;
  /**
   * When the user last said what this is worth, ISO date, for hand-valued rows
   * only — null on anything with a feed.
   *
   * A house valued eighteen months ago is not worth that today, and a figure
   * with no date attached quietly claims to be current. This app's one
   * unbreakable rule is that it never invents a number, so a hand-entered
   * valuation has to carry the date it was true on.
   */
  valuedAt: string | null;
  /**
   * Payout on death for a life policy, USD. Null on everything else, and null
   * on a policy whose owner didn't record one.
   *
   * Carried alongside the row but summed into **nothing**: `value`, `cost`,
   * `gain`, the allocation ring and net worth all ignore it. It is money your
   * estate receives rather than money you hold, and the interface has to keep
   * those two apart on screen as firmly as the maths does.
   */
  deathBenefit: number | null;
  /** quantity * price, or null when price is unknown. */
  value: number | null;
  /** quantity * unitCost, or null when no cost basis recorded. */
  cost: number | null;
  gain: number | null;
  gainPct: number | null;
  change24hPct: number | null;
  origin: HoldingOrigin;
  /** Owning wallet id, when `origin` is 'wallet'. */
  walletId: string | null;
  /** Label of the wallet that owns this row, when `origin` is 'wallet'. */
  walletLabel: string | null;
  /** Owning exchange connection id, when `origin` is 'exchange'. */
  exchangeId: string | null;
  /** Label of the connection that owns this row, when `origin` is 'exchange'. */
  exchangeLabel: string | null;
  /**
   * The asset's own brand mark, when one could be found. Always best-effort
   * decoration: it points at a third-party CDN, so the client needs a working
   * fallback both for `null` and for a URL that 404s or hotlink-blocks later.
   */
  logoUrl: string | null;
  createdAt: string;
}

/* -------------------------------------------------------- liabilities --- */

/**
 * One debt, priced. What you owe, not what you own.
 *
 * Deliberately thinner than `PricedHolding`: no cost basis, no gain, no 24h
 * move. A debt has none of those in any sense worth showing — the "gain" on a
 * loan whose collateral appreciated is a property of the position, not of the
 * borrowing, and printing one next to an asset's gain would invite exactly the
 * wrong reading.
 */
export interface PricedLiability {
  id: string;
  /**
   * Where the row came from. `wallet` is reconciled against chain state on
   * every sync and cannot be edited; `manual` is a hand-entered figure like a
   * mortgage, which only the user can correct. The two read differently in the
   * UI because they carry different guarantees.
   */
  origin: 'wallet' | 'manual';
  /** Ticker of the borrowed token, uppercased. `USD` on a manual debt. */
  symbol: string;
  name: string;
  /** Units owed, interest included. Always 1 on a manual debt. */
  quantity: number;
  /** Who it is owed to, in words — "Proton Loan", or "Barclays". */
  protocol: string;
  price: number | null;
  /** `quantity * price`. Null when the token has no feed — see `priceNote`. */
  value: number | null;
  /** Why an unpriced debt is unpriced. Surfaced, never swallowed. */
  priceNote: string | null;
  /**
   * When a hand-entered balance was last true, ISO date. Null on synced rows,
   * which are current by definition, and null on a manual row whose owner
   * declined to date it — never guessed from `updatedAt`.
   */
  valuedAt: string | null;
  /** Null on a manual debt: nothing on chain owns it. */
  walletId: string | null;
  walletLabel: string | null;
  logoUrl: string | null;
}

/* ------------------------------------------------------- intraday chart --- */

export interface AssetChartPoint {
  /** Epoch milliseconds. Plot on time, not index — the samples are uneven. */
  t: number;
  price: number;
}

/**
 * A single asset's recent price line.
 *
 * `window` exists because "24h" is not one thing. Crypto trades continuously so
 * its window is a genuine rolling 24 hours; an equity trades one session a day,
 * and drawing a flat overnight stretch to fill the other 17 hours would be an
 * invention. The UI shows `windowLabel` verbatim so the axis never lies.
 */
export interface AssetChart {
  window: 'rolling24h' | 'session';
  windowLabel: string;
  points: AssetChartPoint[];
  /**
   * The price the move is measured from — 24 hours ago for crypto, the previous
   * close for an equity (so an overnight gap counts, as it should).
   */
  baseline: number | null;
  changePct: number | null;
  low: number | null;
  high: number | null;
}

export interface AssetChartResult {
  chart: AssetChart | null;
  /** Plain-language reason there is no chart. Mutually exclusive with `chart`. */
  note: string | null;
}

export interface ClassSlice {
  assetClass: AssetClass;
  value: number;
  /** 0–1 share of total priced value. */
  share: number;
  count: number;
}

export interface PortfolioSnapshot {
  holdings: PricedHolding[];
  /**
   * Debts, which subtract. Empty for almost everybody — only an on-chain
   * borrowing position creates one, and only a wallet sync can write it.
   */
  liabilities: PricedLiability[];
  /**
   * Allocation of the **asset** side only. A debt is not an asset class and
   * cannot be a slice of a pie of what you own — the ring stays a picture of
   * `totals.value`, which is why that field keeps its meaning below.
   */
  byClass: ClassSlice[];
  totals: {
    /**
     * Assets. Unchanged in meaning by liabilities existing, so every chart and
     * percentage built on it stays correct — `netWorth` is the figure that
     * nets debt off, and the two are equal whenever nothing is owed.
     */
    value: number;
    /** Total owed, in USD. Zero when there are no debts. Always positive. */
    debt: number;
    /** `value - debt`. The honest headline. */
    netWorth: number;
    cost: number;
    gain: number;
    gainPct: number | null;
    change24h: number | null;
    change24hPct: number | null;
  };
  /**
   * Rows whose live price could not be resolved (surface these, don't hide).
   * The per-row `priceNote` says why; there is no longer a global "you need an
   * API key" state, because every feed the app uses works keylessly.
   */
  unpricedCount: number;
  /**
   * A price feed was **down** for this read, not merely missing a ticker — so
   * `totals` understates reality by whatever it could not price.
   *
   * This exists because history must not record it. A rate-limited CoinGecko
   * response is indistinguishable from "you sold everything" once it is written
   * into a daily snapshot, and the timeline then shows a crash that never
   * happened. Snapshots are upserted per day and retried every few minutes, so
   * skipping a degraded read costs nothing and saves a permanently wrong point.
   */
  feedOutage: boolean;
  pricedAt: string;
}

/* ---------------------------------------------------------- nft gallery --- */

/**
 * Cached collection metadata, keyed by OpenSea slug.
 *
 * `imageUrl` and `error` are mutually exclusive in practice but both optional:
 * a lookup can succeed and still return no artwork.
 */
export interface NftArt {
  imageUrl: string | null;
  /** The collection's own name, which is usually better than what was typed. */
  name: string | null;
  /** OpenSea's `safelist_status` — the only trust signal available keylessly. */
  verified: boolean;
  externalUrl: string | null;
  totalSupply: number | null;
  checkedAt: string;
  /** Why the lookup came back empty. Shown verbatim, never swallowed. */
  error: string | null;
}

/**
 * Where a gallery tile came from.
 *
 * `manual` tiles are ordinary holding rows and carry portfolio value.
 * `wallet` tiles were discovered on chain and are **unpriced** — see
 * `SyncedNftGroup`.
 */
export type GalleryItemSource = 'manual' | 'wallet';

/**
 * The cheapest open listing for one piece of a collection.
 *
 * **A floor is not a valuation.** It is the lowest ask on one marketplace at
 * one moment, it ignores rarity entirely, and there may be no bid anywhere near
 * it. `native` and `source` are non-optional for exactly that reason: the UI is
 * never allowed to show a bare dollar figure without saying where it came from
 * and what it was actually denominated in.
 */
export interface NftFloor {
  /** USD per single piece. */
  unitValue: number;
  /** The listing's own denomination, e.g. `0.2 XRP`. */
  native: string;
  /** Marketplace the number came from, e.g. `xrpl.to`. */
  source: string;
  checkedAt: string;
}

/** Chain provenance shown on a synced tile. */
export interface GalleryItemWallet {
  walletId: string;
  chain: WalletChain;
  label: string;
  address: string;
  /** XRPL issuer account. The closest thing the ledger has to a collection id. */
  issuer: string;
  /** XRPL taxon. Issuer + taxon together identify a collection. */
  taxon: number;
}

export interface GalleryItem {
  /** Tile id: a holding id for manual tiles, the synced group id for wallet ones. */
  id: string;
  source: GalleryItemSource;
  /** Collection slug for manual tiles; the `issuer-taxon` key for wallet tiles. */
  symbol: string;
  /** Lowercased slug, the form artwork lookups use. */
  slug: string;
  /** Resolved collection name where we have one, else the row's own name. */
  name: string;
  /** Number of items held in the collection. */
  quantity: number;
  /** Per-item value in USD (manual — NFTs have no live feed here). */
  price: number | null;
  value: number | null;
  priceNote: string | null;
  gain: number | null;
  gainPct: number | null;
  /** 0–1 share of total priced NFT value. */
  share: number;
  art: NftArt | null;
  /**
   * Cheapest open listing for one piece, where a marketplace quotes one.
   *
   * Kept separate from `price` rather than folded into it, because the two mean
   * different things and a tile has to be able to say which it is showing:
   * `price` is whatever drives this tile's figures (a hand-set estimate wins
   * over a floor), while this is always the market's number and stays visible
   * even when the user has overridden it.
   */
  floor: NftFloor | null;
  /**
   * Where `price` came from. The tile has to label its own number — an
   * estimate and a floor are not the same claim — and comparing `price` to
   * `floor.unitValue` to work it out would be a float comparison standing in
   * for a fact we already know here.
   */
  priceSource: 'manual' | 'floor' | null;
  /** Set on synced tiles only. */
  wallet: GalleryItemWallet | null;
  /**
   * Whether this tile's value counts toward net worth. True for manual
   * holdings; false for synced groups, whose value is a hand-set estimate that
   * deliberately stays out of the portfolio totals.
   */
  inNetWorth: boolean;
  /**
   * User put this tile away. Hidden tiles are still returned by the query, so
   * the "show hidden" toggle is instant and unhiding needs no round trip —
   * there are tens of these, not thousands.
   */
  hidden: boolean;
}

/** Roll-up of the wallet-discovered half of the gallery. */
export interface SyncedNftSummary {
  collections: number;
  /** Individual NFTs held across those collections. */
  pieces: number;
  /**
   * Sum of whatever price each collection has — a hand-set estimate where the
   * user set one, otherwise the marketplace floor. Excluded from net worth
   * either way: an estimate is a guess and a floor is not a valuation.
   */
  value: number;
  /** How many synced collections have a hand-set value. */
  valued: number;
  /** How many are priced off a marketplace floor rather than by hand. */
  floored: number;
  /**
   * Groups whose floor has never been looked up. Drives the "check floor
   * prices" prompt, and is deliberately distinct from a group that was checked
   * and simply has nothing listed.
   */
  floorPending: number;
  /**
   * The counts below deliberately **exclude hidden collections**. They exist to
   * drive "here is what's left to fix" copy, and nagging about a tile the user
   * has already dismissed is the opposite of that. `collections`, `pieces` and
   * `value` above *do* include hidden ones — hiding is a display choice and
   * must not quietly change what the wallet is reported to hold.
   */
  /** Groups where neither a name nor a picture could be recovered anywhere. */
  unresolved: number;
  /**
   * Groups that have a name but no artwork — the name came from the NFT index
   * while the picture itself is no longer hosted. Kept separate from
   * `unresolved` because these tiles read correctly; they just can't show art,
   * which is a much smaller problem and needs different copy.
   */
  withoutArt: number;
  /** Groups not looked up yet — drives the "keep going" copy. */
  pending: number;
  /** How many are currently put away, so the toggle can name a number. */
  hidden: number;
}

/** One individual NFT inside a collection, on the collection detail page. */
export interface NftPiece {
  /** NFTokenID on XRPL, `asset_id` on XPR. Unique, and the explorer key. */
  tokenId: string;
  /** This piece's own title where the metadata has one. */
  name: string | null;
  /**
   * Mint order — `nft_serial` on XRPL, `template_mint` on XPR. Shown as `#n`
   * when there is no name, which is the common case on XRPL.
   */
  serial: number | null;
  imageUrl: string | null;
  /** Why this piece has no artwork. Shown verbatim, as on the gallery tiles. */
  artError: string | null;
  /**
   * Artwork has never been looked up for this piece. Distinct from `artError`:
   * one means "we tried and there is nothing there", the other means "not yet".
   * Always false on XPR, where listing a piece already returns its artwork.
   */
  artPending: boolean;
  explorerUrl: string;
}

/** The collection detail page: one collection, and every piece of it held. */
export interface NftCollectionPieces {
  /** The `walletNftCollections` row id. */
  id: string;
  name: string;
  chain: WalletChain;
  /** Which watched wallet holds them. */
  walletLabel: string;
  /** Collection identity — XRPL issuer, or the XPR `collection_name`. */
  issuer: string;
  taxon: number;
  /** Per-piece price, and where it came from — same contract as a gallery tile. */
  price: number | null;
  priceSource: 'manual' | 'floor' | null;
  floor: NftFloor | null;
  collectionUrl: string;
  pieces: NftPiece[];
  /** How many pieces still need an artwork lookup. Drives the retry button. */
  pendingArt: number;
}

export interface NftGallery {
  items: GalleryItem[];
  /** Value of manual NFT holdings only — the part that is in net worth. */
  totalValue: number;
  /** Sum of quantities — pieces owned, not collections. */
  totalItems: number;
  /** NFT share of the whole portfolio's priced value, 0–1. */
  portfolioShare: number;
  /** Tiles with no artwork resolved — drives the "find artwork" affordance. */
  missingArt: number;
  synced: SyncedNftSummary;
  pricedAt: string;
}

/* ---------------------------------------------------------------- wallets --- */

/**
 * Chains we can read balances from. The shared entry requirement is that a
 * public node answers a balance query **without an API key** — that's what
 * keeps wallet reading free and instant to set up, and it's also what limits
 * token coverage on chains with no keyless "list my tokens" call.
 */
export const WALLET_CHAINS = [
  'bitcoin',
  'ethereum',
  'solana',
  'xrp',
  'stellar',
  'xdc',
  'flare',
  'hedera',
  'xpr',
] as const;
export type WalletChain = (typeof WALLET_CHAINS)[number];

export interface WalletChainMeta {
  label: string;
  /** Native coin ticker, for compact UI labels. */
  symbol: string;
  addressHint: string;
  /**
   * Overrides the 'Address' field label, for chains where something other than
   * an address is also accepted. Omitted where 'Address' is the whole truth.
   */
  addressLabel?: string;
  /**
   * What a sync of this chain does and does not see. Shown verbatim in the UI:
   * a portfolio tracker that quietly omits half a balance is worse than one
   * that tells you what it skipped.
   */
  coverage: string;
  /**
   * The sentence to show when a synced wallet turns out to be empty, on chains
   * where a mistyped address is *itself* a valid (empty) account. `null` means
   * the format is checksummed end-to-end, so a typo was rejected on save and an
   * empty wallet really is an empty wallet — don't send the user hunting for a
   * typo that can't exist.
   */
  typoRisk: string | null;
}

const LOWERCASE_EVM_TYPO_RISK =
  'A mixed-case address is checksum-verified on save, but an all-lowercase one carries no checksum — so double-check the paste.';

export const WALLET_CHAIN_META: Record<WalletChain, WalletChainMeta> = {
  bitcoin: {
    label: 'Bitcoin',
    symbol: 'BTC',
    addressHint: 'bc1…, 1… or 3… address, or an xpub/ypub/zpub',
    addressLabel: 'Address or extended key',
    coverage:
      'Paste an extended public key (xpub, ypub or zpub) to read your whole wallet — every receive and change address it derives, which is the only way the total stays complete as you keep using the wallet. A single address is also accepted, but it reads that one address only, and most wallets keep the rest of the balance on addresses you never see. WalletConnect sits in between: it collects the addresses your wallet uses today, which is accurate now but goes out of date as your wallet moves on. An extended key cannot spend, and it is never sent anywhere: addresses are derived here and only individual addresses are looked up.',
    typoRisk: null,
  },
  ethereum: {
    label: 'Ethereum',
    symbol: 'ETH',
    addressHint: '0x… address',
    coverage:
      'Reads ETH plus major ERC-20s (USDC, USDT, DAI, WETH, WBTC, stETH, wstETH, LINK, UNI, AAVE, GHO), and your Aave v3 deposits and borrowings. Other tokens, NFTs and other DeFi protocols are not read.',
    typoRisk: LOWERCASE_EVM_TYPO_RISK,
  },
  solana: {
    label: 'Solana',
    symbol: 'SOL',
    addressHint: 'Base58 address, e.g. 9WzDXwB…AWWM',
    coverage:
      'Reads SOL and every verified SPL token. Stake accounts and LP positions are not read.',
    typoRisk:
      'Solana addresses carry no checksum, so double-check the paste — a mistyped one can still be a real, empty account.',
  },
  xrp: {
    label: 'XRP Ledger',
    symbol: 'XRP',
    addressHint: 'Classic address starting with r, e.g. rLNa…dc6w',
    coverage:
      'Reads the XRP balance, your AMM pool shares, and every NFT held, grouped into collections in the gallery. Issued tokens on trust lines are valued only when their XRP pool is deep enough to sell into — the rest are counted, not valued.',
    typoRisk: null,
  },
  stellar: {
    label: 'Stellar',
    symbol: 'XLM',
    addressHint: 'Public key starting with G, 56 characters',
    coverage: 'Reads the XLM balance. Other issued assets on the account are counted, not valued.',
    typoRisk: null,
  },
  xdc: {
    label: 'XDC Network',
    symbol: 'XDC',
    addressHint: 'xdc… or 0x… address',
    coverage:
      'Reads native XDC only — a keyless RPC cannot list the XRC-20 tokens an address holds.',
    typoRisk: LOWERCASE_EVM_TYPO_RISK,
  },
  flare: {
    label: 'Flare',
    symbol: 'FLR',
    addressHint: '0x… address',
    coverage: 'Reads FLR and wrapped FLR (WFLR). Other ERC-20 tokens on Flare are not read.',
    typoRisk: LOWERCASE_EVM_TYPO_RISK,
  },
  hedera: {
    label: 'Hedera',
    symbol: 'HBAR',
    addressHint: 'Account id, e.g. 0.0.1234',
    coverage: 'Reads the HBAR balance. HTS tokens on the account are counted, not valued.',
    typoRisk:
      'Account ids carry no checksum, so check the digits — 0.0.1235 is just as valid an account as 0.0.1234.',
  },
  xpr: {
    label: 'XPR Network',
    symbol: 'XPR',
    addressHint: 'Account name, e.g. @alice or alice',
    coverage:
      'Reads your whole XPR balance — liquid, staked, unclaimed staking rewards and anything mid-unstake, added together — plus liquid XMD, and funds locked in Metal X open orders or held on the Metal X contract. Other tokens on the account are counted, not valued. AtomicAssets NFTs are read into the gallery with their names and artwork, but carry no value.',
    typoRisk:
      'Account names carry no checksum, so check the spelling — alice1 is just as real an account as alice.',
  },
};

/* ------------------------------------------------------- wallet notices --- */

/**
 * A factual observation about a wallet that is neither a balance nor an error.
 *
 * These exist because "no recognized assets held" is true but useless. When the
 * chain tells us *why* a wallet reads empty, saying so is the difference between
 * an answer the user can act on and a shrug they file as a bug.
 *
 * A code, not a sentence: the reader knows the fact, the UI owns the wording,
 * and the mapping below is exhaustive so a new code cannot ship unworded.
 */
export const WALLET_NOTICES = ['btcAddressNeverUsed'] as const;

export type WalletNotice = (typeof WALLET_NOTICES)[number];

export interface WalletNoticeCopy {
  /** One line stating the observed fact. No interpretation. */
  title: string;
  /** What it means and what to do instead. */
  detail: string;
}

export const WALLET_NOTICE_COPY: Record<WalletNotice, WalletNoticeCopy> = {
  btcAddressNeverUsed: {
    title: 'This address has never received a transaction',
    detail:
      'Not an empty address — an unused one: the chain shows no history for it at all. This is normal for an address copied from a wallet’s receive screen, which hands out a fresh one each time. Your balance is on other addresses of the same account, so paste the account’s extended public key instead — whichever of xpub, ypub or zpub your wallet gives you, all three work and the script type is detected either way. In Ledger Live it is under the account’s advanced logs, as “xpub”.',
  },
};

export interface WalletSummary {
  id: string;
  chain: WalletChain;
  address: string;
  label: string;
  createdAt: string;
  lastSyncedAt: string | null;
  /** Why the last sync failed, if it did. Surfaced, never swallowed. */
  lastSyncError: string | null;
  /** Holdings this wallet currently contributes. */
  positions: number;
  /** Priced value of those holdings; null when none of them could be priced. */
  value: number | null;
  /**
   * Assets the account holds that we deliberately did not import — mints
   * outside our registry, XRPL trust lines, Stellar issued assets, HTS tokens.
   * Reported rather than imported: an unpriceable row adds noise, not
   * information, and token airdrop spam is rampant on every chain here.
   */
  unknownTokens: number;
  /**
   * How many chain addresses this row reads, counting `address`. Always 1 unless
   * a Bitcoin wallet was paired over WalletConnect, which hands over the whole
   * current address set of one HD account.
   */
  addressCount: number;
  /**
   * Why this wallet reads the way it does, when the chain gives a reason worth
   * stating. Null is the normal case.
   */
  notice: WalletNotice | null;
}

export interface WalletSyncResult {
  positions: number;
  unknownTokens: number;
  /** NFT collections found on chain. Read on the same pass, but not holdings. */
  nftCollections: number;
  /** Set when the sync learned something that explains an empty result. */
  notice?: WalletNotice | null;
}

/* ------------------------------------------------------- Flare staking --- */

/**
 * One FTSO signal provider a wallet has delegated wrapped FLR to.
 *
 * Everything here is either read from `WNat.delegatesOf` or matched against the
 * Flare Systems Explorer's provider directory by delegation address. Nothing is
 * inferred: a provider we can't match stays nameless rather than being labelled
 * with a guess, because the address is the only thing the chain actually says.
 */
export interface FlareDelegate {
  /** The provider's delegation address — what `delegatesOf` returns. */
  address: string;
  /** Display name from the provider directory; null when unmatched. */
  name: string | null;
  logoUrl: string | null;
  /** Share of this wallet's vote power, 0–100. Null in explicit-amount mode. */
  sharePct: number | null;
  /** Wrapped FLR delegated to this provider. */
  amount: number;
  /** The cut the provider takes off delegator rewards, 0–100. */
  feePct: number | null;
  /**
   * The provider's **observed** reward rate for `rateEpochId`, compounded over
   * a year. Not a forecast and not a promise — one epoch is 3.5 days, and a
   * single epoch annualised swings hard. The UI must name the epoch.
   */
  observedAnnualPct: number | null;
  rateEpochId: number | null;
}

/**
 * One validator bond, mirrored from the P-Chain onto the C-Chain.
 *
 * `PChainStakeMirror.stakesOf` gives the node and the amount and nothing else —
 * the bond's start and end dates live on the P-Chain, which this app does not
 * read. So there is deliberately no `daysRemaining` here: an unlock date is
 * exactly the kind of number that must not be guessed.
 */
export interface FlareValidatorStake {
  /** Base58check `NodeID-…`, as the explorers and the Flare Portal show it. */
  nodeId: string;
  /** FLR bonded to this node. */
  amount: number;
}

/**
 * One FXRP yield position — a vault share token and the FXRP it redeems for.
 *
 * Two shapes exist on Flare and they price differently, which is why `kind`
 * travels with the position instead of being inferred in the UI:
 *
 * - `erc4626` — the vault *is* the share token (Firelight stXRP). Priced with
 *   `convertToAssets`.
 * - `tokenizedVault` — the share token is a separate LayerZero receipt token
 *   carrying no rate of its own (Upshift earnXRP, Monarq MXRPY); the vault that
 *   mints it prices it via `previewRedemption`. Asking the receipt token for a
 *   rate finds nothing at all, which is why the pairing is verified both ways
 *   before either number is shown.
 */
export interface FxrpVaultPosition {
  /** The share/receipt token the address actually holds. */
  token: string;
  /** Contract that prices those shares. Equal to `token` for plain ERC-4626. */
  vault: string;
  /** Protocol name where known, otherwise the token's own on-chain name. */
  protocol: string;
  symbol: string;
  /** Share tokens held. */
  shares: number;
  /**
   * FXRP those shares redeem for right now, taken from the vault's own preview
   * function rather than computed here as `shares × rate`.
   */
  fxrp: number;
  /**
   * FXRP per share. These vaults open at exactly 1.000000 and drift up as yield
   * accrues, so this doubles as a growth figure — but only against launch,
   * never against a deposit this app never saw.
   */
  rate: number;
  kind: 'erc4626' | 'tokenizedVault';
  /**
   * True when the vault was found by scanning the address's tokens rather than
   * read from the verified pair list — i.e. a protocol that shipped after this
   * code did. Still proven on chain (`asset()` returns FXRP), just not named.
   */
  discovered: boolean;
}

/**
 * One FAsset agent collateral pool the address has entered.
 *
 * This is the third distinct thing on Flare that looks like "a token balance"
 * and isn't. Minting FXRP requires an agent to post collateral; anyone can
 * supply part of that collateral in **FLR** and receive a pool token, earning a
 * share of the agent's minting fees, paid in **FXRP**. So a single position is
 * denominated in two assets at once, which is why both travel here rather than
 * being collapsed into one figure.
 *
 * The tokens are found generically — a contract counts as a pool token only if
 * its `collateralPool()` resolves and that pool's `poolToken()` points back at
 * it. No address list, so pools for FAssets that launch later are picked up
 * without a code change.
 */
export interface FAssetPoolPosition {
  /** The FCPT pool token contract. */
  token: string;
  /** The CollateralPool that holds the FLR and pays the fees. */
  pool: string;
  /** The agent's vault contract — its identity on chain. */
  agentVault: string;
  /** e.g. `FCPT-XRP-BIFROST`. */
  symbol: string;
  /**
   * Agent name pulled out of the symbol (`BIFROST`), or the whole symbol when
   * it doesn't follow the convention. Never invented.
   */
  agent: string;
  /** Pool tokens held. Not FLR — see `flr`. */
  tokens: number;
  /**
   * The FLR those tokens represent: this holder's share of the pool's total
   * collateral. Pool tokens are not 1:1 with FLR and the gap widens over time.
   */
  flr: number;
  /** Share of the whole pool, 0–100. */
  sharePct: number;
  /**
   * Tokens that can be moved or exited right now. The rest are locked against
   * `feeDebt` below — the pool will not let collateral leave while the holder
   * owes fees on it.
   */
  transferable: number;
  /** Fee debt owed, in the pool's FAsset. Paying it releases the locked tokens. */
  feeDebt: number;
  /** Minting fees earned and claimable, in the pool's FAsset. */
  feesEarned: number;
  /** Symbol of the FAsset fees are paid in — `FXRP` today, more later. */
  feeAsset: string;
  /**
   * The pool's exit collateral ratio, as a percentage. Below it, exiting is
   * restricted; it is the closest thing this position has to a risk dial.
   */
  exitCrPct: number | null;
}

/* ---------------------------------------------- concentrated liquidity (FLR) --- */

/**
 * One side of a Uniswap-V3-style liquidity position on Flare.
 *
 * `symbol` and `name` are **null when the token is not on the reader's verified
 * registry**, and in that case the client must render the address instead. This
 * is not a nicety. Flare wallets receive airdropped position NFTs whose tokens
 * carry attacker-chosen `name()` and `symbol()` strings — the ones found on
 * this account are literally named after phishing domains. Passing those
 * strings through to a financial dashboard would turn the holdings table into
 * an advertising slot for whoever minted the token. So chain-provided text is
 * never trusted: it either matches a registry entry, or it does not travel.
 */
export interface FlarePoolToken {
  /** Lower-cased contract address. Hex, so always safe to render. */
  address: string;
  /** Registry symbol, or null when unrecognised. Never read off chain. */
  symbol: string | null;
  /** Tokens this position would return today, including uncollected fees. */
  amount: number;
  /** Uncollected fees included in `amount`, shown separately. */
  fees: number;
  /** Null when the token has no price feed, or is unrecognised. */
  valueUsd: number | null;
}

/** A single concentrated-liquidity NFT. */
export interface FlarePoolPosition {
  /** The NFT id, as a string — ids exceed 2^53 on some managers. */
  tokenId: string;
  /** Which DEX minted it, read from the manager's own `name()`. */
  venue: string;
  /** Pool fee tier as a percentage, e.g. 0.3. */
  feePct: number;
  token0: FlarePoolToken;
  token1: FlarePoolToken;
  /**
   * Whether the pool's current tick sits inside the position's range. Out of
   * range means the position has converted entirely to one side and is earning
   * no fees — the single most important thing to show an LP.
   */
  inRange: boolean;
  /** Price range as ticks. Rendered as a bar, not as numbers. */
  tickLower: number;
  tickUpper: number;
  currentTick: number;
  /** Sum of both sides, or null when either side cannot be priced. */
  valueUsd: number | null;
  /**
   * False when either token is off the registry. A false position is rendered
   * collapsed, unvalued, and excluded from every total.
   */
  verified: boolean;
}

/** One Flare address's concentrated-liquidity footprint. */
export interface FlarePoolWallet {
  walletId: string;
  label: string;
  address: string;
  /** Open positions, verified ones first. Closed ones are counted, not listed. */
  positions: FlarePoolPosition[];
  /** Position NFTs with zero liquidity and nothing owed — withdrawn, not gone. */
  closedCount: number;
  valueUsd: number;
  error: string | null;
}

export interface FlarePoolsOverview {
  wallets: FlarePoolWallet[];
  /** Registry symbols with no price feed, so shown in tokens but not dollars. */
  unvaluedSymbols: string[];
  /** Positions holding at least one unrecognised token, across all wallets. */
  unverifiedCount: number;
  error: string | null;
}

/** Everything one Flare address holds in FLR-denominated staking positions. */
export interface FlareStakingPosition {
  walletId: string;
  label: string;
  address: string;
  /** Liquid, unwrapped FLR. Cannot earn FTSO rewards until it is wrapped. */
  flr: number;
  /** Wrapped FLR — the balance that carries FTSO vote power. */
  wflr: number;
  /** rFLR from the RNat incentive programme. */
  rflr: number;
  /** sFLR (Sceptre liquid staking) shares held. */
  sflr: number;
  /** Those shares valued in FLR at the live exchange rate. */
  sflrAsFlr: number | null;
  /** P-Chain validator stake, mirrored onto the C-Chain. */
  pChainStake: number;
  /** Which nodes that stake is bonded to. Empty when `pChainStake` is 0. */
  validatorStakes: FlareValidatorStake[];
  /** Validator staking rewards earned over the life of the address, in FLR. */
  stakingRewardsTotal: number;
  /**
   * Validator staking rewards earned and **not yet claimed**, in FLR — an exact
   * amount, not a count. `ValidatorRewardManager` is a legacy-style manager that
   * publishes totals on chain, so unlike FTSO V2 delegation rewards this one can
   * be stated to the wei.
   */
  stakingRewardsUnclaimed: number;
  /**
   * Unclaimed epochs on the **V1** FtsoRewardManager. These are the ones that
   * genuinely expire and get burned, so a non-zero value here is a deadline,
   * not a nicety.
   */
  legacyUnclaimedEpochs: number;
  /** FXRP sitting loose in the wallet, earning nothing. */
  fxrp: number;
  /** FXRP put to work in vaults. Empty when the address holds no vault shares. */
  fxrpVaults: FxrpVaultPosition[];
  /**
   * FAsset agent collateral pools entered. The FLR in these is deliberately
   * **not** added to the fields above: it is collateral inside a pool, not FLR
   * this address can move, and the five-way split is about the latter.
   */
  fassetPools: FAssetPoolPosition[];
  delegates: FlareDelegate[];
  /** Percentage of vote power delegated, 0–100. */
  delegatedPct: number | null;
  delegationMode: 'none' | 'percentage' | 'amount';
  /**
   * Reward epochs finished, still inside the claim window, and not yet claimed.
   * A **count**, deliberately not an amount: see `claimableAmountsReadable`.
   */
  unclaimedEpochs: number;
  /** The oldest epoch still claimable — the one that expires next. */
  oldestClaimableEpoch: number | null;
  /**
   * Set when this address is **not** a wallet the user added, but the Flare
   * smart account an XRPL address of theirs controls — and names that XRPL
   * address. Optional because the ordinary case is a user-added Flare wallet,
   * where there is no second address to attribute anything to.
   *
   * Everything else about the position is identical: a smart account holds FXRP
   * and vault shares at an EVM address like any other, so it goes through the
   * same reader, the same split, and the same form bar. Only the provenance
   * differs, and the UI says so rather than implying the user added it.
   */
  viaXrplAddress?: string;
  /** Set when this one address failed to read; the others still render. */
  error: string | null;
}

export interface FlareStakingOverview {
  positions: FlareStakingPosition[];
  flrPriceUsd: number | null;
  flrChange24hPct: number | null;
  /** FLR per sFLR. Above 1 and rising — that rise *is* the staking yield. */
  sflrRate: number | null;
  /**
   * FXRP is valued at the **XRP** price. FAssets FXRP is fully collateralised
   * and redeemable 1:1 for XRP, so this is the right reference — but it is a
   * reference, not an FXRP market quote, and the UI has to say so rather than
   * implying someone is quoting FXRP directly.
   */
  xrpPriceUsd: number | null;
  xrpChange24hPct: number | null;
  currentEpochId: number | null;
  epochDurationDays: number | null;
  /**
   * Whether **FTSO delegation** reward amounts can be read on chain. Always
   * false today, and the field exists to say so out loud: Flare V2 claiming is
   * Merkle-proof based, so amounts live in off-chain per-epoch reward data and
   * the chain can only say *how many* epochs are unclaimed, not *how much* they
   * are worth. Estimating that number would be inventing it.
   *
   * Validator staking rewards are a separate story and *are* exact — see
   * `stakingRewardsUnclaimed`.
   */
  claimableAmountsReadable: boolean;
  /**
   * What this footprint looked like on previous days. A single point on the
   * first day tracking runs — there is no back-fill, because nothing recorded
   * Flare state before the recorder existed and inventing it would be a lie.
   */
  history: FlareHistory;
  /** Concentrated-liquidity positions on Flare DEXes. See `FlarePoolsOverview`. */
  pools: FlarePoolsOverview;
  /**
   * Kinetic lending, read in the same pass rather than by its own query.
   *
   * It started as a separate request and moved here once the history recorder
   * needed the same dollars: two reads would have meant the recorded total and
   * the rendered total could be taken a minute apart and disagree. Null only if
   * the read threw — the page then says lending is unavailable rather than
   * quietly showing a footprint that is missing a slice.
   */
  kinetic: KineticOverview | null;
  /**
   * How the XRPL-controlled side of this page went: how many of the owner's
   * XRPL addresses were checked for a Flare smart account, and how many had one
   * deployed.
   *
   * Reported as counts rather than inferred from `positions` because the
   * interesting case leaves no position behind. `checked > 0 && found === 0`
   * means the lookup ran and the answer was no — which deserves one quiet line
   * saying so, not silence that looks like the app never tried.
   */
  xrplSmartAccounts: { checked: number; found: number };
  readAt: string;
}

/* -------------------------------------------------------- flare footprint --- */

/**
 * The five states FLR can be in, in the order the summary bar stacks them.
 *
 * Lives here rather than in the page because the history recorder has to split
 * FLR exactly the way the page does — if the two ever disagreed, the history
 * would be tracking a different quantity from the one printed above it.
 */
export const FLARE_FORM_KEYS = [
  'delegated',
  'validator',
  'liquid',
  'wrappedIdle',
  'native',
] as const;
export type FlareFormKey = (typeof FLARE_FORM_KEYS)[number];

/** Everything an owner's Flare addresses hold, flattened into scalars. */
export interface FlareFootprint {
  byForm: Record<FlareFormKey, number>;
  /** The five forms summed — FLR these addresses control. */
  flr: number;
  rflr: number;
  /**
   * FLR locked as FAsset agent collateral. Kept apart from `flr` because it
   * cannot be delegated, moved or unwrapped while it sits in a pool.
   */
  poolFlr: number;
  /**
   * All FXRP held: loose, vaulted, and accrued as pool fees net of fee debt. A
   * different asset in a different unit, so never added to the FLR figures.
   */
  fxrp: number;
  /** Validator staking rewards earned and unclaimed, in FLR. Exact. */
  stakingUnclaimed: number;
  /**
   * Pool minting fees earned, gross, in the pool's FAsset. A *component* of
   * `fxrp` rather than an addition to it — this is the figure the pools section
   * prints, kept gross because that is what the pool reports as earned.
   */
  poolFees: number;
}

/** How much FLR one position has in each state. */
export function splitFlareByForm(position: FlareStakingPosition): Record<FlareFormKey, number> {
  const delegated = position.delegates.reduce((sum, d) => sum + d.amount, 0);
  return {
    delegated,
    validator: position.pChainStake,
    liquid: position.sflrAsFlr ?? 0,
    // Wrapped FLR beyond what's delegated carries vote power that nobody is
    // using. It is the single most common thing to be quietly wrong about.
    wrappedIdle: Math.max(0, position.wflr - delegated),
    native: position.flr,
  };
}

/**
 * The two forms of FLR an address holds that are not in the five-way split.
 *
 * Kept out of `FLARE_FORM_KEYS` on purpose: those five are the states of FLR
 * the address *controls*, they are what the history table stores column by
 * column, and widening that union would silently widen the stored schema. These
 * two are FLR the address owns but cannot act on directly — collateral held by
 * an agent pool, and rewards held in an RNat account — so they are additive
 * rather than part of the split.
 */
export const FLARE_EXTRA_FORM_KEYS = ['pool', 'rnat'] as const;
export type FlareExtraFormKey = (typeof FLARE_EXTRA_FORM_KEYS)[number];

/** Every form FLR can be held in, controllable or not. */
export const FLARE_HOLDING_KEYS = [...FLARE_FORM_KEYS, ...FLARE_EXTRA_FORM_KEYS] as const;
export type FlareHoldingKey = FlareFormKey | FlareExtraFormKey;

/**
 * Every FLR one address holds, in each form, counted exactly once.
 *
 * The seven parts are disjoint by construction, and it matters that they stay
 * that way: pool collateral lives in the pool contract and RNat rewards live in
 * an RNat account, so neither shows up in `WNat.balanceOf` — which is what
 * `delegated` and `wrappedIdle` are views of. Summing these is the same
 * quantity net worth counts for this address, and the two are checked against
 * each other.
 */
export function splitFlareHoldings(
  position: FlareStakingPosition,
): Record<FlareHoldingKey, number> {
  return {
    ...splitFlareByForm(position),
    pool: position.fassetPools.reduce((sum, pool) => sum + pool.flr, 0),
    rnat: position.rflr,
  };
}

/** The seven forms summed — all FLR this address holds, in any form. */
export function totalFlrHeld(position: FlareStakingPosition): number {
  const split = splitFlareHoldings(position);
  return FLARE_HOLDING_KEYS.reduce((sum, key) => sum + split[key], 0);
}

/**
 * Every FXRP one address holds: loose, deposited in vaults, and accrued as pool
 * minting fees.
 *
 * Fees count as held rather than claimable because they are already inside the
 * pool position and come out with it — unlike FTSO or validator rewards, which
 * sit in a reward manager until a claim moves them. Netted against fee debt for
 * the reason `readFlareDefiAssets` nets it: the pool will not release what the
 * debt is secured on.
 */
export function totalFxrpHeld(position: FlareStakingPosition): number {
  const vaulted = position.fxrpVaults.reduce((sum, vault) => sum + vault.fxrp, 0);
  const fees = position.fassetPools.reduce((sum, pool) => sum + pool.feesEarned - pool.feeDebt, 0);
  return position.fxrp + vaulted + Math.max(0, fees);
}

export function summariseFlare(positions: FlareStakingPosition[]): FlareFootprint {
  const byForm: Record<FlareFormKey, number> = {
    delegated: 0,
    validator: 0,
    liquid: 0,
    wrappedIdle: 0,
    native: 0,
  };
  let rflr = 0;
  let poolFlr = 0;
  let fxrp = 0;
  let stakingUnclaimed = 0;
  let poolFees = 0;

  for (const position of positions) {
    const split = splitFlareByForm(position);
    for (const key of FLARE_FORM_KEYS) byForm[key] += split[key];
    rflr += position.rflr;
    stakingUnclaimed += position.stakingRewardsUnclaimed;
    fxrp += totalFxrpHeld(position);
    for (const pool of position.fassetPools) {
      poolFlr += pool.flr;
      poolFees += pool.feesEarned;
    }
  }

  return {
    byForm,
    flr: FLARE_FORM_KEYS.reduce((sum, key) => sum + byForm[key], 0),
    rflr,
    poolFlr,
    fxrp,
    stakingUnclaimed,
    poolFees,
  };
}

/**
 * The footprint priced onto one axis.
 *
 * Returns null rather than a partial total when a price is missing, for the
 * same reason the allocation ring refuses to draw: a total that silently omits
 * one asset is worse than no total, because nothing on screen says it is short.
 *
 * Counts every FLR and FXRP these addresses hold, in any form, exactly once —
 * the same set net worth counts, so the two can be reconciled and are.
 *
 * The line it draws is *held* versus *claimable*, not liquid versus locked.
 * Pool collateral and rFLR are held: they sit inside a position and come out
 * with it. Validator and FTSO rewards are not: they sit in a reward manager
 * until a claim transaction moves them, and the claims section is where they
 * are counted. Folding those in would make claiming register as no change,
 * which is exactly what the growth panel exists to distinguish.
 */
export function priceFlareFootprint(
  footprint: Pick<FlareFootprint, 'flr' | 'poolFlr' | 'rflr' | 'fxrp'>,
  flrPriceUsd: number | null,
  xrpPriceUsd: number | null,
  /**
   * Kinetic lending, already in dollars — supplied less borrowed. It arrives
   * priced because a lending position is denominated in whatever was lent, and
   * the only unit that compares USD₮0 to sFLR is the dollar.
   */
  kineticUsd = 0,
): number | null {
  if (flrPriceUsd === null) return null;
  if (footprint.fxrp > 0 && xrpPriceUsd === null) return null;
  const flr = footprint.flr + footprint.poolFlr + footprint.rflr;
  return flr * flrPriceUsd + footprint.fxrp * (xrpPriceUsd ?? 0) + kineticUsd;
}

/* ---------------------------------------------------------- flare history --- */

/** One recorded day of Flare footprint. Quantities first, prices alongside. */
export interface FlareHistoryPoint {
  /** UTC day key, `YYYY-MM-DD`. */
  day: string;
  takenAt: string;
  byForm: Record<FlareFormKey, number>;
  flr: number;
  rflr: number;
  poolFlr: number;
  fxrp: number;
  stakingUnclaimed: number;
  poolFees: number;
  /**
   * Kinetic lending in USD, net of borrowings, on that day.
   *
   * The one column here that is a value rather than a quantity, and it has to
   * be: the position is spread across USD₮0, USDC.e and sFLR, which share no
   * unit. Zero on every day recorded before lending was tracked, which is the
   * truth for those days rather than a gap — nothing was counted then.
   */
  kineticUsd: number;
  /** The prices used that day. Null when the feed was down at record time. */
  flrPriceUsd: number | null;
  xrpPriceUsd: number | null;
  /** Footprint in USD at that day's prices, or null if a price was missing. */
  totalUsd: number | null;
}

/**
 * Change between the first and latest recorded day, split into the two things
 * that can cause it.
 *
 * This split is the whole reason quantities are stored rather than just
 * dollars. On a staking page the question is "is it compounding", and a
 * position that grew 8% because the token pumped is a completely different
 * answer from one that grew 8% because rewards landed. Only one of those is the
 * strategy working, and a USD-only series cannot tell them apart.
 *
 * Exact, not an approximation: q₁p₁ − q₀p₀ ≡ (q₁−q₀)p₁ + q₀(p₁−p₀).
 */
export interface FlareGrowth {
  /** Calendar days between the two points compared. */
  spanDays: number;
  from: string;
  to: string;
  /** Token deltas. Always available — they need no price to be true. */
  flrDelta: number;
  fxrpDelta: number;
  /**
   * Value attributable to holding more tokens, at the latest price.
   *
   * Kinetic lending lands here in full, because a dollar lent is recorded as a
   * dollar and a dollar's price does not move. True for the stablecoin markets
   * that are most of Kinetic; for sFLR supplied into it, FLR's price movement
   * is attributed to quantity rather than price. Stated rather than hidden —
   * the total stays exact either way, only the split leans.
   */
  quantityUsd: number | null;
  /** Value attributable to the price moving, on the earlier quantities. */
  priceUsd: number | null;
  totalUsd: number | null;
  totalPct: number | null;
}

export interface FlareHistory {
  points: FlareHistoryPoint[];
  /** Days recorded ever. 1 means tracking started today. */
  totalDays: number;
  /** Null until a second day exists — there is nothing to compare against. */
  growth: FlareGrowth | null;
}

/* ------------------------------------------------------ defi history (any) --- */

/**
 * The chain-agnostic version of the Flare growth series above.
 *
 * `FlareHistory` proved the idea but hard-codes two assets into its columns, its
 * store and its arithmetic, which does not survive contact with a chain whose
 * asset set isn't known in advance — an Aave account can be in any reserve. So
 * the quantity being tracked is a **list** here, and each entry carries its own
 * price. Everything else is the same bargain: quantities are recorded because
 * they cannot be reconstructed later, and prices are recorded alongside them
 * because a price applied after the fact would attribute today's market to a day
 * it was not true on.
 *
 * Flare deliberately still runs on its own store and its own `computeGrowth`.
 * Converging them means migrating days already recorded, which is a data change
 * rather than a refactor — and a wrong migration silently rewrites history that
 * nobody can check against the chain, because the chain no longer has it.
 */
export interface DefiSnapshotAsset {
  /** Display symbol, and the key that pairs an asset across two days. */
  symbol: string;
  quantity: number;
  /** Null when the feed was down at record time. Never zero as a stand-in. */
  priceUsd: number | null;
  /**
   * True when the quantity is a *conversion* rather than a count — LP shares or
   * a second token expressed in this row's unit through a measured pool ratio.
   *
   * It still belongs in the value series: the position really is worth that
   * much today, and `computeDefiGrowth` compares it against its own earlier
   * self. It must never enter the accrual series, because a pool ratio moving
   * changes this number without a single token arriving, and the forecast would
   * report that as yield. See `computeAccrualForecast`.
   *
   * Absent on rows written before the flag existed. `accrual.ts` also excludes
   * the one such row by name, so old days are read the same way as new ones.
   */
  derived?: boolean;
}

export interface DefiHistoryPoint {
  /** UTC day key, `YYYY-MM-DD`. */
  day: string;
  takenAt: string;
  assets: DefiSnapshotAsset[];
  /** Σ quantity × price, or null when any asset was unpriced that day. */
  totalUsd: number | null;
}

/** One asset's share of the change, split the same way as the total. */
export interface DefiGrowthAsset {
  symbol: string;
  /** Needs no price to be true, so it is never null. */
  quantityDelta: number;
  /** Value from holding more (or fewer) tokens, at the latest price. */
  quantityUsd: number | null;
  /** Value from the price moving, on the earlier quantity. */
  priceUsd: number | null;
}

/**
 * Change between the first and latest recorded day, split into the two things
 * that can cause it.
 *
 * Exact rather than approximate: q₁p₁ − q₀p₀ ≡ (q₁−q₀)p₁ + q₀(p₁−p₀), summed per
 * asset. That split is the entire reason quantities are stored: a position that
 * grew 8% because rewards landed and one that grew 8% because the token pumped
 * are different answers to "is this working", and a dollars-only series cannot
 * tell them apart.
 */
export interface DefiGrowth {
  /** Calendar days between the two points compared. */
  spanDays: number;
  from: string;
  to: string;
  /** Largest absolute quantity move first, so the cause leads. */
  assets: DefiGrowthAsset[];
  quantityUsd: number | null;
  priceUsd: number | null;
  totalUsd: number | null;
  totalPct: number | null;
  /**
   * Why there are no dollar figures, naming the asset responsible. Null when the
   * split is complete. Stated rather than left to inference: "no number" and "no
   * number *because*" are different things to be handed.
   */
  pricingGap: string | null;
}

export interface DefiHistory {
  points: DefiHistoryPoint[];
  /** Days recorded ever. 1 means tracking started today. */
  totalDays: number;
  /** Null until a second day exists — there is nothing to compare against. */
  growth: DefiGrowth | null;
}

/** No history at all — the shape returned before a single day is recorded. */
export const EMPTY_DEFI_HISTORY: DefiHistory = { points: [], totalDays: 0, growth: null };

/* ---------------------------------------------------------------- history --- */

export const HISTORY_RANGES = ['7d', '30d', '90d', 'all'] as const;
export type HistoryRange = (typeof HISTORY_RANGES)[number];

export const HISTORY_RANGE_DAYS: Record<HistoryRange, number | null> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
  all: null,
};

/** One recorded day of net worth, split by class so it can be stacked. */
export interface HistoryPoint {
  /** UTC day key, `YYYY-MM-DD`. One point per day. */
  day: string;
  takenAt: string;
  totalValue: number;
  /** Zero-filled for every class in `PortfolioHistory.classes`. */
  byClass: Record<AssetClass, number>;
  /**
   * Composition events the owner caused on this day — holdings added, wallets
   * connected, positions discovered by a sync, and so on.
   *
   * Recorded moments only, never inferred from the line. A step in the total
   * can be a deposit or a rally, and the chart must not guess which, so a day
   * with no recorded event carries 0 even if the total jumped: the absence of
   * a mark means "nothing was recorded", not "nothing happened".
   */
  actions: number;
}

export interface PortfolioHistory {
  range: HistoryRange;
  points: HistoryPoint[];
  /** Classes that carry value somewhere in the range, in stacking order. */
  classes: AssetClass[];
  low: number;
  high: number;
  /** Change from the first to the last point in the range. */
  change: number | null;
  changePct: number | null;
  /** Total days recorded ever — drives the "still filling up" copy. */
  totalDays: number;
}

/* ---------------------------------------------------------------- accrual --- */

/** One tracked position's measured accrual rate. */
export interface AccrualAsset {
  label: string;
  /** Tokens per day — median of the recorded intervals. */
  perDay: number;
  /** Those tokens at the latest price. */
  usdPerDay: number;
}

/** Cumulative accrual on one recorded day, at the latest price. */
export interface AccrualPoint {
  day: string;
  usd: number;
}

/**
 * Realized accrual, and a projection of it — the one forward-looking figure in
 * the app.
 *
 * Everything here is derived from recorded token quantities, so the series says
 * "these tokens arrived" and never "the market did something". `usdPerDay` is a
 * median of real observations and the band is the slowest and fastest day
 * actually recorded, not a modelled interval — see `server/portfolio/accrual.ts`
 * for why nothing stronger is claimed.
 *
 * Null from the reader whenever there is too little history, nothing measurably
 * accruing, or no price to value it with. An absent forecast is a supported
 * state, not an error.
 */
export interface AccrualForecast {
  /** Calendar days between the first and last recorded reading. */
  spanDays: number;
  /**
   * Individual measurements behind the rate, summed across positions.
   *
   * Not a day count: positions are measured over their own recorded days, so a
   * portfolio of three positions can hold more measurements than it has days.
   * The day count is `history.length`.
   */
  samples: number;
  /** Realized cumulative accrual, one point per recorded day. Starts at 0. */
  history: AccrualPoint[];
  /** Median measured accrual in USD per day. Always > 0 when present. */
  usdPerDay: number;
  /**
   * Every position's slowest, and every position's fastest, recorded day,
   * summed. Observations rather than bounds, and deliberately wider than any
   * day that actually happened — the positions' worst days need not have
   * coincided.
   */
  slowestUsdPerDay: number;
  fastestUsdPerDay: number;
  /** Days the projection runs forward. */
  horizonDays: number;
  assets: AccrualAsset[];
  /**
   * Positions left out of the dollar figures for want of a price, named. Null
   * when nothing was excluded — "no number" and "no number *because*" are
   * different things to hand a reader.
   */
  pricingGap: string | null;
  /**
   * Positions excluded because their quantity is a pool-ratio conversion, not a
   * token count. Named for the same reason `pricingGap` is: a reader comparing
   * this against their DeFi page should be told why a position that clearly
   * earns is not in the forecast, rather than left to conclude it does not.
   */
  derivedGap: string | null;
  /**
   * Positions recorded only as a dollar value, with no token quantity behind
   * them — Kinetic lending, whose supplied balance is read as USD. There is no
   * way to separate "more tokens" from "higher price" in a dollar figure, which
   * is the one split this forecast exists to make, so they cannot be measured
   * here at all. Null when the owner has none.
   */
  valueOnlyGap: string | null;
}

/**
 * Projected cumulative accrual `days` out, from a measured daily rate.
 *
 * Shared so the chart, the caption and any future readout cannot disagree about
 * what the forecast says. Linear on purpose: compounding would require knowing
 * that rewards are restaked, which no reading here establishes.
 */
export function projectAccrual(usdPerDay: number, days: number): number {
  return usdPerDay * days;
}

/* ------------------------------------------------------------ proton loan --- */

/**
 * One lending market on Proton Loan, as the protocol sees it.
 *
 * Every rate here is derived from the market's own jump-rate model rather than
 * quoted from an off-chain dashboard, so what the page prints is what the
 * contract will actually charge on the next accrual.
 */
export interface ProtonLoanMarket {
  /** Underlying ticker — `XPR`, `XUSDC`, `XBTC`. */
  symbol: string;
  /** Share ticker the protocol mints against a deposit — `LXPR`, `LUSDC`. */
  shareSymbol: string;
  /**
   * Underlying per share. Starts near 1 and only ever rises: that rise *is* the
   * supply yield, which is why a share balance says nothing on its own.
   */
  exchangeRate: number;
  /** USD price from the protocol's own oracle — see `priceSource`. */
  priceUsd: number | null;
  /**
   * Fraction of a deposit's value that may be borrowed against, 0–1. Zero means
   * the market is deposit-only collateral-wise — usually a wind-down.
   */
  collateralFactor: number;
  /** Borrows ÷ supply, 0–1. Drives both rates through the kink. */
  utilization: number;
  supplyApyPct: number;
  borrowApyPct: number;
  totalSuppliedUsd: number | null;
  totalBorrowedUsd: number | null;
  /** Whether new deposits and new loans are currently allowed. */
  mintEnabled: boolean;
  borrowEnabled: boolean;
}

/** One account's position in one market. Only markets with a balance appear. */
export interface ProtonLoanMarketPosition {
  symbol: string;
  shareSymbol: string;
  /** Underlying redeemable now — shares already multiplied by the rate. */
  supplied: number;
  /** Owed now, principal plus interest accrued to this instant. */
  borrowed: number;
  suppliedUsd: number | null;
  borrowedUsd: number | null;
  priceUsd: number | null;
  collateralFactor: number;
  supplyApyPct: number;
  borrowApyPct: number;
}

/** Everything one XPR account is doing on Proton Loan. */
export interface ProtonLoanPosition {
  walletId: string;
  label: string;
  account: string;
  markets: ProtonLoanMarketPosition[];
  suppliedUsd: number;
  borrowedUsd: number;
  /** Supplied minus borrowed. The only figure here that is a net worth. */
  netUsd: number;
  /**
   * What this collateral could support, summing each deposit's value times its
   * own collateral factor. Borrowing past it is not possible; drifting past it
   * on price movement is what liquidation is.
   */
  borrowLimitUsd: number;
  /**
   * Borrow limit ÷ borrowed. Below 1 the account is liquidatable. Null when
   * nothing is borrowed — an account with no debt has no health to report, and
   * printing `∞` invites the reader to treat it as a score.
   */
  healthFactor: number | null;
  /** Borrowed as a percentage of the limit — the same fact, as a dial. */
  borrowUsedPct: number | null;
  /**
   * The health factor said in plain language: how far each deposited asset could
   * fall before this account reaches the threshold. Empty when nothing is
   * borrowed. See `loanRisk.ts` for the derivation and for what it does not
   * claim.
   */
  collateralDrops: LoanCollateralDrop[];
  /** LOAN earned and not yet claimed, including accrual since last touch. */
  rewardsLoan: number;
  /** Set when this one account failed to read; the others still render. */
  error: string | null;
}

/**
 * One deposited asset's distance to the liquidation threshold.
 *
 * A one-asset-at-a-time sensitivity: this asset's price moves, every other price
 * holds still. Real drawdowns move correlated assets together and arrive sooner,
 * which is why the page says "alone".
 */
export interface LoanCollateralDrop {
  symbol: string;
  collateralFactor: number;
  /** This deposit's contribution to the borrow limit — value times its factor. */
  limitContributionUsd: number;
  /**
   * Percentage fall in this asset's price that brings the account to the
   * threshold. `0` when the account is already at or past it. **Null means no
   * fall in this asset alone can get there** — either because the collateral is
   * a small part of the limit, or because the account also borrowed the same
   * asset, so a falling price shrinks the debt as fast as the collateral.
   */
  dropPct: number | null;
}

/**
 * What actually happens at the threshold, read from the protocol's own config
 * rather than described in general terms.
 *
 * Both figures matter to a reader deciding whether to care: the close factor
 * bounds how much of the debt a single liquidation can touch, and the incentive
 * is what it costs when one does.
 */
export interface LoanLiquidationTerms {
  /** Most of the debt one liquidation may repay, as a percentage. */
  closeFactorPct: number;
  /** Extra collateral the liquidator receives over what they repaid, as a percentage. */
  incentivePct: number;
}

/* ----------------------------------------------------------- xpr staking --- */

/** A block producer this account votes for. */
export interface XprStakingVote {
  producer: string;
  /** The producer's own site, when it publishes one. */
  url: string | null;
}

/**
 * One account's XPR stake, in the four states XPR can be in at once.
 *
 * Unlike the lending positions on this page, every figure here is **already
 * inside Hawkfolio's net worth** — the wallet reader sums all four into a single
 * XPR holding. This is the breakdown of a number the dashboard already shows,
 * not new value, and the page has to say so or it reads as a double count.
 */
export interface XprStakingAccount {
  walletId: string;
  label: string;
  account: string;
  /** Spendable right now. */
  liquidXpr: number;
  stakedXpr: number;
  /** Rewards credited to the account and claimable, but not yet claimed. */
  claimableXpr: number;
  /** Mid-unstake, locked for the cooldown but still owned. */
  unstakingXpr: number;
  /** When the unstaking XPR becomes spendable. */
  unstakeReadyAt: string | null;
  /**
   * Whether the account votes for enough producers to earn anything.
   *
   * The single most valuable bit on this page: an unqualified account keeps its
   * stake and its lock-up and earns exactly zero, silently, indefinitely.
   */
  qualified: boolean;
  producers: XprStakingVote[];
  lastClaimAt: string | null;
  /** Earliest the next claim is allowed — the protocol rate-limits claiming. */
  claimableFrom: string | null;
  /**
   * Measured, not modelled: rewards accrued since the last claim, over the stake
   * that earned them, over the time it took. Null when the window is too short
   * for the protocol's twice-daily payout granularity to average out.
   */
  measuredApyPct: number | null;
  /** Days the `measuredApyPct` window covers, so the reader can weigh it. */
  measuredOverDays: number | null;
  /** Liquid + staked + claimable + unstaking. */
  totalXpr: number;
  /** Set when this one account failed to read; the others still render. */
  error: string | null;
}

/**
 * Protocol-wide staking facts.
 *
 * Deliberately raw. An implied network APY is *not* published here: the stored
 * `pool` value understates what actually lands in accounts by a consistent
 * factor this codebase measured but cannot yet derive from the contract, and
 * printing a yield a third too low is worse than printing none. The per-account
 * `measuredApyPct` is a real observation and carries that job instead.
 */
export interface XprStakingNetwork {
  totalStakedXpr: number;
  /** Stake that actually earns — i.e. held by accounts that vote. */
  qualifiedStakedXpr: number;
  qualifiedVoters: number;
  /** Pool recorded against each distribution round. */
  poolPerCycleXpr: number;
  cycleSeconds: number;
  lastDistributionAt: string | null;
  nextDistributionAt: string | null;
  /** Cooldown between unstaking and the XPR being spendable. */
  unstakeSeconds: number;
  /** Minimum gap between claims. */
  claimIntervalSeconds: number;
  /** Producers you must vote for to qualify for rewards. */
  minProducerVotes: number;
}

export interface XprStakingOverview {
  accounts: XprStakingAccount[];
  network: XprStakingNetwork | null;
  /** Set when the protocol-wide read failed; per-account errors are separate. */
  error: string | null;
}

/* ------------------------------------------------- Metal X farms (XPR) --- */

/** One asset in a Metal X (`proton.swaps`) pool, and this account's claim on it. */
export interface XprFarmSide {
  symbol: string;
  /** Issuing contract, e.g. `eosio.token` for XPR, `xtokens` for METAL. */
  contract: string;
  /** Everything the pool holds of this asset. */
  poolAmount: number;
  /** The slice of it this account's LP tokens redeem for. */
  yourAmount: number;
}

/** A reward accrued but not yet claimed. Counted, valued only if we can price it. */
export interface XprFarmReward {
  symbol: string;
  contract: string;
  quantity: number;
  /**
   * The reward in XPR, at the measured ratio of the Metal X pool that quotes it
   * against XPR. Null when no pool quotes it, or a depth or size guard refused.
   */
  xprEquivalent: number | null;
  valueUsd: number | null;
  /** Why there is no value, naming the number that caused it. Null when valued. */
  reason: string | null;
}

/**
 * The pool a staked LP token stands for.
 *
 * Only populated for constant-product pools (`amplifier === 0`) whose LP token
 * this codebase can decompose. Staked tokens that are not LP tokens at all —
 * SLOAN, for instance — carry `pool: null` and are shown as bare quantities.
 */
export interface XprFarmPool {
  /** Human pair label from the pool's own memo, e.g. `METAL<>XPR`. */
  pair: string;
  side1: XprFarmSide;
  side2: XprFarmSide;
  /** This account's LP as a fraction of total LP supply, 0–1. */
  poolShare: number;
  /** Swap fee, in percent. */
  feePct: number;
}

/** One symbol staked into `yield.farms`, plus whatever it resolves to. */
export interface XprFarmStake {
  /** LP or token symbol, e.g. `METAXPR`. */
  symbol: string;
  /** Token contract, e.g. `proton.swaps`. */
  contract: string;
  /** In the farm right now. */
  staked: number;
  /** Held in the wallet, not staked. Same token — shown so it can't hide. */
  unstaked: number;
  /** Share of everything staked in this farm, 0–1. */
  farmShare: number;
  pending: XprFarmReward[];
  pool: XprFarmPool | null;
  /**
   * Value expressed in XPR. A constant-product pool holds equal value on both
   * sides, so a pool with an XPR leg is worth exactly twice that leg — which
   * lets us value it without a price for the other token. Null when the pool
   * has no XPR side, or is not a pool at all.
   */
  xprEquivalent: number | null;
  valueUsd: number | null;
}

/** One wallet's whole `yield.farms` position. */
export interface XprFarmPosition {
  walletId: string;
  label: string;
  address: string;
  stakes: XprFarmStake[];
  /** Sum of the stakes we could value. */
  valueUsd: number;
  /** Set when this one account failed to read; the others still render. */
  error: string | null;
}

export interface XprFarmsOverview {
  positions: XprFarmPosition[];
  /**
   * Tokens seen in a farm that this codebase deliberately refused to value —
   * usually because no Metal X pool quotes them against XPR, or the one that
   * does is too shallow to price against. Named so the page can say so rather
   * than quietly under-reporting.
   */
  unvaluedSymbols: string[];
  /**
   * Unclaimed rewards across every account, in XPR at measured pool ratios.
   * Null while any reward is unvalued — a partial total would read as all of
   * them.
   */
  rewardsXpr: number | null;
  rewardsUsd: number | null;
  /**
   * True as of slice 79: every reward that carries a figure is emitted into
   * wallet sync as one `metalx:rewards` row, so it is in net worth like anything
   * else. A reward the guards refused is omitted from that row rather than
   * counted at a guess, and carries its own `reason`. False only on the paths
   * that returned before any reward could be read. The page states which it is
   * rather than leaving it to be inferred.
   */
  rewardsCountedInNetWorth: boolean;
  error: string | null;
}

/* ------------------------------------------------------- XPR form split --- */

/**
 * One form XPR can be held in, and how much is in it.
 *
 * Forms are disjoint by *custody* — see `xprForms.ts` for the argument that no
 * dollar appears in two of them. Only forms carrying something appear.
 */
export interface XprFormSlice {
  key:
    | 'liquid'
    | 'staked'
    | 'unstaking'
    | 'claimable'
    | 'supplied'
    | 'farms'
    | 'locked'
    /** Pending lending rewards, accrued by `lending.loan`. */
    | 'rewards'
    /** Pending farm rewards, accrued by `yield.farms`. A separate custodian. */
    | 'farmRewards'
    /** SNIPS, liquid and staked, at the measured pool ratio. */
    | 'snips';
  label: string;
  /** One sentence on what this form is and what it does or doesn't earn. */
  detail: string;
  xpr: number;
  /** Null when there is no XPR quote — never zero. */
  valueUsd: number | null;
  /**
   * True when the figure is a *conversion* into XPR rather than XPR itself: farm
   * LP via the constant-product identity, LOAN via the measured pool ratio. The
   * page marks these, because they move with a second price.
   */
  derived: boolean;
}

/**
 * Every form of XPR this owner holds, and — only when nothing is missing — the
 * total.
 *
 * `totalXpr` is null whenever `omissions` is non-empty. A breakdown that is
 * quietly partial while presenting itself as a whole is the failure this shape
 * exists to prevent, so the total is withheld rather than shrunk.
 */
export interface XprFormSplit {
  forms: XprFormSlice[];
  /** Null when any form could not be measured. */
  totalXpr: number | null;
  totalUsd: number | null;
  /**
   * XPR borrowed from Metal X Lending. **Not a form** — it is spendable, so it is
   * already inside `liquid`, and it is owed back. Carried here so the page can
   * say so out loud instead of leaving the reader to notice.
   */
  borrowedXpr: number;
  /** What is missing, in words a user can read. Empty when nothing is. */
  omissions: string[];
  complete: boolean;
}

export interface XprDefiOverview {
  positions: ProtonLoanPosition[];
  /**
   * Where this owner's XPR is, by form. Not new value — a breakdown of value the
   * dashboard already counts, and the one view the ledger cannot give, since the
   * balance sweep folds four of these forms into a single holding.
   */
  forms: XprFormSplit;
  /**
   * Native staking. Priced with Hawkfolio's own XPR quote rather than the
   * lending oracle — this value is inside the dashboard's net worth, so it has
   * to agree with the dashboard.
   */
  staking: XprStakingOverview;
  /**
   * Metal X liquidity mining. Separate from `positions` because the LP is held
   * by the farm contract, not the wallet — a plain balance read shows zero.
   */
  farms: XprFarmsOverview;
  /**
   * LOAN locked on `lock.token` for SLOAN. Held by the lock contract, so no
   * balance read can see it — and valued through the same pool ratio as the
   * rewards above, because LOAN has no listing anywhere.
   */
  loanStaking: LoanStakingOverview;
  /**
   * SNIPS on Snipverse — the wallet balance and the `snipstke` position. The
   * staked half is held by the contract, so no balance read can see it; the
   * liquid half is a plain token the XPR sweep deliberately does not price,
   * because the sweep only ever emits XPR.
   */
  snipverse: SnipverseOverview;
  /**
   * Resting orders on the Metal X book. Held by the `dex` contract, so — like
   * the farms and the lock above — no balance read on the account can see them.
   */
  orders: MetalXOrdersOverview;
  /**
   * The protocol's own liquidation parameters. Null when the config row could
   * not be read — the page then omits the sentence rather than describing
   * liquidation in generic terms that may not match this contract.
   */
  liquidationTerms: LoanLiquidationTerms | null;
  /** Every market on the protocol, whether or not this owner is in it. */
  markets: ProtonLoanMarket[];
  /** XPR/USD from the app's own feed, for the header. */
  xprPriceUsd: number | null;
  xprChange24hPct: number | null;
  /**
   * Named out loud because the USD figures on this page come from the lending
   * protocol's oracle, not from the feed the rest of Hawkfolio prices with.
   * That is deliberate — the oracle is what decides liquidation — but it means
   * a cent or two of disagreement with the dashboard is expected, not a bug.
   */
  priceSource: string;
  /**
   * Whether these positions are counted in the dashboard's net worth. True
   * since slice 33: deposits land as holdings and borrowings as liabilities, in
   * the same wallet sync, so neither side can be a step out of date with the
   * other. Kept as a field rather than hard-coded in the page because it is a
   * claim about server behaviour, and the server should be the one making it.
   */
  countedInNetWorth: boolean;
  /**
   * Whether LOAN could be priced on this read. False leaves reward quantities
   * shown and unvalued, exactly as they were before slice 73 — the field exists
   * so the page never has to infer the difference from a null.
   */
  loanTokenPriced: boolean;
  /** Where the LOAN price came from, or why there isn't one. */
  loanPrice: LoanTokenPrice;
  /**
   * Daily footprint history, and the change split into "from more tokens" versus
   * "from price". Empty until two days have been recorded — there is no
   * back-fill, because Antelope state is readable at the current block only.
   */
  history: DefiHistory;
  readAt: string;
}

/**
 * LOAN's price, measured from the one Metal X pool that quotes it.
 *
 * LOAN has no CoinGecko listing and never gets one by ticker search — several
 * unrelated tokens share the symbol. What it has instead is a single
 * constant-product pool on `proton.swaps`, whose reserve ratio is a real quote
 * anyone can verify on a block explorer. `usdPerLoan` is that ratio multiplied
 * by Hawkfolio's own XPR quote, so it moves with the dashboard rather than
 * against it.
 *
 * All three numbers are null together when the read or a depth guard refused,
 * and `reason` says which in words meant for a user to read.
 */
export interface LoanTokenPrice {
  /** XPR per LOAN, straight from the reserve ratio. */
  xprPerLoan: number | null;
  /** The above times the XPR quote. Null if either half is missing. */
  usdPerLoan: number | null;
  /** Pool label — `XPR<>LOAN`. */
  pool: string;
  /** LOAN sitting in the pool, which is what makes the ratio meaningful. */
  loanReserve: number;
  /** Why there is no price, or null when there is one. */
  reason: string | null;
}

/* -------------------------------------------------- LOAN staking (sLOAN) --- */

/**
 * One lock tranche on `lock.token`.
 *
 * Locks are per-tranche, not per-account: staking again creates another row with
 * its own term and its own multiplier, and they unlock independently. Collapsing
 * them into a single "staked LOAN" figure would hide the thing a holder actually
 * needs to know, which is *when* each piece comes back and at what weight.
 */
export interface LoanLock {
  /** The contract's own row id, useful for cross-checking on an explorer. */
  index: number;
  /** LOAN locked in this tranche. */
  loan: number;
  /** SLOAN minted against it — the voting/reward weight this tranche carries. */
  sloan: number;
  /** `sloan / loan`, between the program's 1× and 4×. */
  multiplier: number;
  lockedAt: string;
  unlocksAt: string;
  /** Whole term, in days, as chosen at lock time. */
  termDays: number;
  /** Negative once the term is up. Null-free: a past date is simply negative. */
  daysRemaining: number;
  /** True when the term has passed and this tranche can be withdrawn now. */
  unlockable: boolean;
  /** Locked LOAN in XPR, at the measured pool ratio. Null when unpriceable. */
  xprEquivalent: number | null;
  valueUsd: number | null;
}

/** One account's whole LOAN staking position. */
export interface LoanStakingPosition {
  walletId: string;
  label: string;
  address: string;
  locks: LoanLock[];
  /** Total LOAN across every tranche. */
  totalLoan: number;
  totalSloan: number;
  /** LOAN in tranches whose term has already passed. */
  unlockableLoan: number;
  /** Sum of the tranches we could value. Null when LOAN has no price at all. */
  valueUsd: number | null;
  /** Set when this one account failed to read; the others still render. */
  error: string | null;
}

/**
 * The `lock.token` program itself — one program exists, LOAN → SLOAN.
 *
 * Read rather than hard-coded because the multiplier range and the term bounds
 * are contract parameters the operators can change, and a stated 4× that quietly
 * became 3× would be a lie this page told confidently.
 */
export interface LoanStakingProgram {
  minTermDays: number;
  maxTermDays: number;
  minMultiplier: number;
  maxMultiplier: number;
  stakingEnabled: boolean;
  unstakingEnabled: boolean;
}

/* ------------------------------------------------ Snipverse (SNIPS) --- */

/** One connected XPR account's SNIPS holding, liquid and staked. */
export interface SnipverseAccount {
  walletId: string;
  label: string;
  account: string;
  /** SNIPS in the wallet, spendable today. */
  liquid: number;
  /** SNIPS held by `snipstke` — the whole stake, locked and unlocked together. */
  staked: number;
  /**
   * The part of `staked` still inside its lock term. A **subset**, never an
   * addition: a stake sits in one row that carries its own `lockedTill`, so the
   * locked amount is a slice of the same tokens `staked` already counts.
   * Computed from the per-stake rows against the clock, not from the account
   * row's `lockedStake` — that field keeps counting a stake after its term ends.
   */
  locked: number;
  /** When the soonest still-locked stake frees up. Null when nothing is locked. */
  nextUnlockAt: string | null;
  /**
   * When the earliest **ended** term ended — how long some of this stake has
   * been sitting free. Null when nothing is out of its term, and also null when
   * the free part was never locked at all, since that has no onset to report.
   */
  unlockedSince: string | null;
  /** How many separate stakes make up `staked`. Each locks and frees on its own. */
  stakeCount: number;
  /**
   * Unclaimed staking rewards as the contract last recorded them. The contract
   * settles this lazily — it only recomputes a stake when the account touches
   * it — so it is a floor, not a live figure, and `updatedAt` says how old it
   * is. Never counted in net worth for exactly that reason.
   */
  rewards: number;
  /** When the contract last recomputed these stakes, or null when it never has. */
  updatedAt: string | null;
  /**
   * Snipverse membership tier, 1–4 by stake size, or null below the first
   * threshold. The contract stores it as an index into its own `levelsDef`.
   */
  level: number | null;
  /** Liquid + staked as XPR at the measured pool ratio. Null when unpriceable. */
  xprEquivalent: number | null;
  /** Liquid + staked in USD. Rewards are **not** in here — see the overview. */
  valueUsd: number | null;
  /** Set when this one account failed to read; the others still render. */
  error: string | null;
}

/**
 * SNIPS on Snipverse — the `snipcoins` token and the `snipstke` contract.
 *
 * Rewards are reported here but deliberately kept **out of net worth**, the same
 * boundary XPR's other pending rewards keep: the contract settles a stake's
 * reward only when the account touches it, so the stored figure is a floor of
 * unknown age rather than a balance. It is shown with its date attached.
 */
export interface SnipverseOverview {
  accounts: SnipverseAccount[];
  /** Current staking APY from the contract's own schedule, or null if unread. */
  aprPct: number | null;
  /** The shortest lock term that earns a reward multiplier, in days. */
  minStakeDays: number | null;
  /** The longest lock term's reward multiplier, e.g. 4 for the 12-month term. */
  maxMultiplier: number | null;
  /** True when the contract currently has staking paused. */
  suspended: boolean;
  /** XPR per SNIPS from the Metal X pool, and USD via Hawkfolio's XPR quote. */
  price: SnipversePrice;
  /**
   * The pool price, one point per day, oldest first. Empty until the recorder
   * has run — an AMM cannot be asked what it held last Tuesday, so there is no
   * back-fill and the series starts the day tracking began.
   */
  priceHistory: PoolPricePoint[];
  /** Whether liquid and staked SNIPS are inside the dashboard's net worth. */
  countedInNetWorth: boolean;
  /** Set when the whole section failed; the rest of the page still renders. */
  error: string | null;
}

/**
 * One market's resting orders on one side, for one account.
 *
 * Grouped rather than listed order by order. A market maker keeps a ladder of
 * near-identical orders — sixteen rows that each say "2,000 XPR at 0.0025"
 * tell a reader less than one row saying "8 sells, 16,000 XPR, 0.0025 to
 * 0.0032". The individual orders are an account's own business; the shape of
 * the ladder is what this view shows.
 */
export interface MetalXOrderGroup {
  marketId: number;
  /** Display pair, base over quote, e.g. `XPR/XMD`. */
  market: string;
  side: 'buy' | 'sell';
  /** How many orders are resting here. */
  orders: number;
  /**
   * Remaining quantity locked, in `lockedSymbol` — a buy locks the quote, a
   * sell the base. This is the token actually held by the `dex` contract, not
   * the token being bought.
   */
  locked: number;
  lockedSymbol: string;
  /** `locked` in USD, or null when the locked token has no pinned feed. */
  valueUsd: number | null;
  /**
   * The price range the ladder spans, quote per base. Null when the venue
   * reported no price — never zero, which is itself a price.
   */
  priceLow: number | null;
  priceHigh: number | null;
}

/** One XPR account's resting orders and anything it has left on the contract. */
export interface MetalXOrdersAccount {
  walletId: string;
  label: string;
  account: string;
  /** Resting orders, grouped by market and side. Empty when nothing is resting. */
  groups: MetalXOrderGroup[];
  /** Total orders resting across every group. */
  orderCount: number;
  /**
   * Sum of every group's `valueUsd`. Null only when *nothing* could be priced;
   * a partial sum is returned with `unpriced` saying what it leaves out, since
   * refusing the whole figure over one unlistable token would hide more than
   * it protects.
   */
  lockedUsd: number | null;
  /** Groups whose locked token has no pinned feed, and so are missing from `lockedUsd`. */
  unpriced: number;
  /**
   * Settled funds sitting on the Metal X contract, outside any order. Usually
   * empty. Kept apart from the ladder because it is spendable and the ladder
   * is not.
   */
  idle: { symbol: string; quantity: number; valueUsd: number | null }[];
  /** Set when this account's read failed; the other accounts still render. */
  error: string | null;
}

/**
 * Metal X resting orders across every connected XPR account.
 *
 * A read-only view. Hawkfolio never places, amends or cancels an order — it
 * watches.
 */
export interface MetalXOrdersOverview {
  accounts: MetalXOrdersAccount[];
  /**
   * Whether the locked funds are inside the dashboard's net worth. True: the
   * wallet sync emits them as holdings, from the same reader.
   */
  countedInNetWorth: boolean;
}

/**
 * One day of a pool-derived price. The **last reading** of that UTC day, not a
 * close — an AMM has no session to close, and calling it one would dress a
 * sample up as an OHLC bar.
 */
export interface PoolPricePoint {
  /** `YYYY-MM-DD`, UTC. */
  day: string;
  /** The pool ratio itself, which is the number that actually describes it. */
  xprPerToken: number;
  /** Null when the XPR quote was down when this day was recorded. Never 0. */
  usdPerToken: number | null;
}

/**
 * SNIPS has no CoinGecko listing, so its price is the reserve ratio of the one
 * `proton.swaps` pool that quotes it, exactly as LOAN's is. Both numbers are
 * null together when a depth guard refused — see `metalXPrice.ts`.
 */
export interface SnipversePrice {
  xprPerSnips: number | null;
  usdPerSnips: number | null;
  /** The pool's own memo, e.g. `SNIPS<>XPR`. */
  pool: string;
  /** Why there is no price, or null when there is one. */
  reason: string | null;
}

export interface LoanStakingOverview {
  positions: LoanStakingPosition[];
  program: LoanStakingProgram | null;
  /** Whether locked LOAN could be valued on this read. */
  priced: boolean;
  error: string | null;
}

/* -------------------------------------------------------- XRPL AMM pools --- */

/** One asset in an AMM pool, and how much of it this account's shares claim. */
export interface XrpAmmSide {
  /** `XRP`, or the decoded currency code. Falls back to hex if undecodable. */
  symbol: string;
  /** Issuing account. Null for XRP, which has no issuer. */
  issuer: string | null;
  /** Everything the pool holds of this asset. */
  poolAmount: number;
  /** This account's claim on it, i.e. `poolAmount × share`. */
  yourAmount: number;
}

/**
 * One AMM liquidity position.
 *
 * An XRPL AMM is a constant-product pool holding equal *value* on each side,
 * and its LP token is an ordinary trust line issued by the AMM's own account.
 * That makes a position fully readable from two public calls and no indexer:
 * `account_lines` finds the LP balance, `amm_info` says what the pool holds.
 */
export interface XrpAmmPool {
  /** The AMM's own account — its only on-chain identity. */
  ammAccount: string;
  /** 160-bit hex LP token currency code, always starting `03`. */
  lpCurrency: string;
  /** Display pair, e.g. `XRP / SOLO`. */
  pair: string;
  side1: XrpAmmSide;
  side2: XrpAmmSide;
  /** LP tokens this account holds. */
  lpBalance: number;
  /** LP tokens in existence, i.e. the whole pool. */
  lpTotalSupply: number;
  /** `lpBalance / lpTotalSupply`, as a fraction of 1. */
  share: number;
  /** Pool trading fee as a percentage, e.g. `0.766`. */
  tradingFeePct: number;
  /**
   * The whole position expressed in XRP.
   *
   * Both halves of the pool are worth the same by construction, so when one
   * side is XRP the position is exactly twice that side — no quote is needed
   * for the other asset, which is what makes long-tail XRPL tokens valuable
   * here at all. Null when neither side is XRP: there is then nothing to
   * anchor to, and guessing would be worse than admitting it.
   */
  xrpEquivalent: number | null;
  valueUsd: number | null;
}

/** Every AMM pool one connected XRPL account is in. */
export interface XrpAmmPosition {
  walletId: string;
  label: string;
  address: string;
  pools: XrpAmmPool[];
  /** LP trust lines found whose AMM would not answer. Never silently dropped. */
  unreadablePools: number;
  error: string | null;
}

/* ---------------------------------------------------- XRPL issued tokens --- */

/** Why a trust-line token does or doesn't have a number next to it. */
export type XrpTokenStatus =
  /** An XRP pool deep enough to quote, and a holding small enough to sell into. */
  | 'valued'
  /** A pool exists but is too shallow for its ratio to be a price. */
  | 'thin'
  /** The pool is deep enough, but this holding is a large fraction of it. */
  | 'oversized'
  /** No AMM pairs this token with XRP, so there is nothing to anchor to. */
  | 'no-pool'
  /** The issuer has frozen this line: the balance exists and cannot be sold. */
  | 'frozen'
  /** Not looked at yet on this read. Explicitly unknown, never zero. */
  | 'unmeasured';

/** One issued token on a trust line, and the verdict on valuing it. */
export interface XrpTokenHolding {
  /** Decoded currency, e.g. `SOLO`. Falls back to the hex code. */
  symbol: string;
  /** The raw 3-character or 40-hex currency code. */
  currency: string;
  /** The issuing account. Two tokens can share a symbol and differ here. */
  issuer: string;
  balance: number;
  status: XrpTokenStatus;
  /** One sentence saying why, in plain language. Null only when valued. */
  reason: string | null;
  /** XRP in the pool, when one was read. */
  poolXrp: number | null;
  /** Tokens in the pool, when one was read. */
  poolToken: number | null;
  /** Pool ratio, XRP per token. Present whenever a pool was read. */
  xrpPerToken: number | null;
  /** This holding at that ratio. Null unless `status` is `valued`. */
  xrpEquivalent: number | null;
  valueUsd: number | null;
}

/**
 * Every issued token one owner's XRPL accounts hold, screened for liquidity.
 *
 * Airdrop spam is the normal state of an XRPL account: an address can be handed
 * hundreds of tokens it never asked for, each with a pool that would collapse
 * on the first sale. Counting those at their pool ratio would inflate a
 * portfolio with money that cannot be realised, so this screen exists mainly to
 * say no — per token, with the measurement that produced the refusal.
 */
export interface XrpTokenScreen {
  holdings: XrpTokenHolding[];
  /** Trust lines with a positive balance, before any screening. */
  tokenCount: number;
  valuedCount: number;
  unmeasuredCount: number;
  /** Sum of the valued holdings. Null while any token is unmeasured. */
  totalXrpEquivalent: number | null;
  totalUsd: number | null;
  /** The depth floor a pool must clear, in XRP. */
  minPoolXrp: number;
  /** The largest share of a pool a holding may be, as a percentage. */
  maxPoolFractionPct: number;
  /**
   * True as of slice 80: every token that cleared both guards is emitted into
   * wallet sync as one `xrpl:tokens` row per account, so it is in net worth like
   * anything else. A refused token is not, and neither is one the read budget has
   * not measured yet — those are omitted rather than counted at a guess. This is
   * a weaker claim than `totalXrpEquivalent`, which still withholds while
   * anything is unmeasured; the page states both rather than conflating them.
   */
  countedInNetWorth: boolean;
  error: string | null;
}

export interface XrpDefiOverview {
  positions: XrpAmmPosition[];
  /**
   * Trust-line tokens and the liquidity screen over them. Separate from
   * `positions`: those are pool *shares*, these are tokens sitting in the
   * account, and no dollar appears in both.
   */
  tokens: XrpTokenScreen;
  /**
   * Daily history of the pooled position in XRP, and the change split into "from
   * more tokens" versus "from price". Empty until two days are recorded.
   */
  history: DefiHistory;
  /**
   * Pools held with no XRP side, so no anchor to measure them against. They
   * appear in `positions` with `valueUsd: null` but are left out of `history`
   * and of net worth. Worth naming on the page: otherwise the recorded series
   * silently describes fewer pools than the list above it.
   */
  unanchoredPools: number;
  xrpPriceUsd: number | null;
  xrpChange24hPct: number | null;
  /**
   * Whether these positions are inside the dashboard's net worth. True: each
   * account's XRP-equivalent lands as a holding during wallet sync, the same
   * way Flare's DeFi rows do.
   */
  countedInNetWorth: boolean;
  readAt: string;
}

/* --------------------------------------------------------- Aave v3 lending --- */

/** One reserve an account is in — supplied, borrowed, or both. */
export interface AaveReserveView {
  /** The underlying token's address. Its identity, and the row key. */
  reserve: string;
  symbol: string;
  /** Token units, exact — these come straight off the contract. */
  supplied: number;
  debt: number;
  /** Whether Aave counts the supplied amount towards the borrow limit. */
  usedAsCollateral: boolean;
  /** Aave's own oracle price. Null when the oracle would not answer. */
  priceUsd: number | null;
  suppliedUsd: number | null;
  debtUsd: number | null;
  /**
   * Whether Hawkfolio has a price feed of its own for this token. False means
   * the quantity is real but the dashboard cannot value it — said out loud on
   * the row rather than shown as a silent dash.
   */
  hasOwnFeed: boolean;
}

/**
 * One connected Ethereum address's Aave v3 position.
 *
 * Every USD figure here is Aave's oracle, not Hawkfolio's price feed, because
 * the oracle is what decides liquidation — the same choice `/defi/xpr` makes for
 * Proton Loan, and for the same reason.
 */
export interface AaveWalletPosition {
  walletId: string;
  label: string;
  address: string;
  reserves: AaveReserveView[];
  collateralUsd: number;
  debtUsd: number;
  /** What Aave would still lend against the current collateral. */
  availableBorrowsUsd: number;
  /** Loan-to-value ceiling, as a percentage of collateral. */
  ltvPct: number;
  /** Where liquidation becomes possible, as a percentage of collateral. */
  liquidationThresholdPct: number;
  /**
   * **Null means there is no debt**, not "unknown". Aave returns `uint256` max
   * for an account with no borrowings; rendering that as a number would put
   * 1.16e59 where a reader is looking for reassurance.
   */
  healthFactor: number | null;
  /** Reserves in the position that could not be named or priced. Never hidden. */
  unknownReserves: number;
  error: string | null;
}

export interface EthereumDefiOverview {
  positions: AaveWalletPosition[];
  /**
   * Whether these positions are in the dashboard total. True since slice 71:
   * deposits land as holdings and borrowings as liabilities in the same wallet
   * sync, so the collateral and the loan it backs cannot be a step out of date.
   */
  countedInNetWorth: boolean;
  /** Named on the page, because the page's numbers are not the dashboard's. */
  priceSource: string;
  /**
   * Daily history of the net position per reserve, and the change split into
   * "from more tokens" versus "from price". Empty until two days are recorded.
   */
  history: DefiHistory;
  readAt: string;
}

/* --------------------------------------------------------------- Kinetic --- */

/**
 * One Kinetic market an address is actually in.
 *
 * USD figures are Kinetic's *own* oracle, not Hawkfolio's price feed — the same
 * choice `/defi/ethereum` makes for Aave and `/defi/xpr` makes for Proton Loan,
 * and for the same reason: the oracle is what decides liquidation, so it is the
 * only price a borrow limit can honestly be built on.
 */
export interface KineticMarketRow {
  /** The kToken address — this market's identity. */
  kToken: string;
  symbol: string;
  supplied: number;
  borrowed: number;
  /** Kinetic's oracle price, USD. Null when the oracle didn't answer. */
  priceUsd: number | null;
  suppliedUsd: number | null;
  borrowedUsd: number | null;
  /** The share of this collateral Kinetic will lend against, as a percentage. */
  collateralFactorPct: number | null;
  /**
   * Whether the account has *enabled* this market as collateral. A supplied
   * position that is not enabled still earns, but backs no borrowing — and
   * saying so is the difference between "no headroom" and "not switched on".
   */
  collateralEnabled: boolean;
  /**
   * Whether Hawkfolio has its own price feed for this token. False means the
   * quantity is real but net worth cannot value it.
   */
  hasOwnFeed: boolean;
}

/**
 * One of Kinetic's three markets, for one address.
 *
 * Kept apart rather than summed because that is what "isolated" means: the
 * collateral in the FXRP market cannot support a borrow in the main one, so a
 * combined borrow limit would be a number that does not exist.
 */
export interface KineticMarketGroup {
  /** The isolated market's name, or null for the main market. */
  label: string | null;
  rows: KineticMarketRow[];
  suppliedUsd: number;
  borrowedUsd: number;
  /**
   * The most this account could owe in this market before liquidation becomes
   * possible. Null when the Comptroller didn't answer.
   */
  borrowLimitUsd: number | null;
  /** Above zero, liquidation is possible right now. */
  shortfallUsd: number;
}

export interface KineticWalletPosition {
  walletId: string;
  label: string;
  address: string;
  groups: KineticMarketGroup[];
  suppliedUsd: number;
  borrowedUsd: number;
  error: string | null;
}

export interface KineticOverview {
  positions: KineticWalletPosition[];
  /**
   * Whether these positions are in the dashboard total. True: deposits land as
   * holdings and borrowings as liabilities in the same Flare wallet sync.
   */
  countedInNetWorth: boolean;
  /** Named on the page, because the page's numbers are not the dashboard's. */
  priceSource: string;
  readAt: string;
}

/**
 * Supplied less borrowed, in USD, across every address and market.
 *
 * Netted rather than gross, and that is the important part: a borrow is spent
 * back into the wallet, where the chain sweep already counts it. Reporting the
 * supplied side alone would say the same dollar twice.
 */
export function kineticNetUsd(overview: KineticOverview | null | undefined): number {
  if (!overview) return 0;
  return overview.positions.reduce(
    (sum, position) => sum + position.suppliedUsd - position.borrowedUsd,
    0
  );
}

/**
 * How many distinct markets are in use, across every address.
 *
 * Counted by kToken rather than by row, because two wallets lending into the
 * same market are in one market — the number is meant to say how spread out the
 * lending is, not how many rows the page drew.
 */
export function countKineticMarkets(overview: KineticOverview | null | undefined): number {
  const kTokens = new Set<string>();
  for (const position of overview?.positions ?? []) {
    for (const group of position.groups) {
      for (const row of group.rows) kTokens.add(row.kToken);
    }
  }
  return kTokens.size;
}
