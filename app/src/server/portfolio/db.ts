import { Store, schema } from 'modelence/server';
import { ASSET_CLASSES, PRICE_MODES, WALLET_CHAINS } from '@/shared/portfolio';
import { EXCHANGES, EXCHANGE_STATUSES } from '@/shared/exchanges';
import { COMPOSITION_KINDS } from '@/shared/portfolioEvents';
import { MILESTONE_TYPES } from '@/shared/milestones';

/**
 * Every per-user store carries this. It is `.optional()` only because rows
 * created before multi-tenancy had no owner. Those have all been adopted and
 * none remain, but the field stays optional so that any row which somehow
 * arrives without one is **visible to nobody** rather than failing a write —
 * the correct fail-closed behaviour for data whose owner is unknown. Optional
 * in the schema, never optional in a query.
 *
 * Scoping is enforced in code by the `Owner` type in `owner.ts`, not by this
 * field being present.
 */
const ownerField = schema.userId().optional();

/**
 * One row per position, regardless of asset class. Normalizing crypto, equities
 * and NFTs into a single shape is what lets the dashboard treat them as one
 * portfolio instead of three.
 */
export const dbHoldings = new Store('holdings', {
  schema: {
    userId: ownerField,
    assetClass: schema.enum(ASSET_CLASSES),
    /** Ticker (BTC, AAPL) or collection slug, stored uppercased. */
    symbol: schema.string(),
    name: schema.string(),
    quantity: schema.number(),
    /** Cost per unit in USD. Optional — not everyone tracks basis. */
    unitCost: schema.number().optional(),
    /** 'live' pulls from a price feed, 'manual' uses `manualPrice`. */
    priceMode: schema.enum(PRICE_MODES),
    manualPrice: schema.number().optional(),
    /**
     * When `manualPrice` was last true, for hand-valued rows.
     *
     * Additive and optional: every row written before this existed simply has
     * no date, and the UI says "date not recorded" rather than guessing one
     * from `updatedAt` — which would be a different claim (when the row was
     * touched, not when it was appraised).
     */
    valuedAt: schema.date().optional(),
    /**
     * Payout on death, for a life policy. **Not** part of any total this app
     * computes.
     *
     * It lives on the holding rather than in its own store because it is an
     * attribute of the policy, not a second thing you own — but it is money
     * your estate receives, not money you hold, so folding it into net worth
     * would overstate what you can spend today by six figures. The cash
     * surrender value in `manualPrice` is the part you own; this is the part
     * you don't. Meaningful only on `assetClass: 'insurance'`, and cleared by
     * the server on any row that isn't.
     */
    deathBenefit: schema.number().optional(),
    /** Resolved provider id (e.g. CoinGecko coin id), cached after first lookup. */
    feedId: schema.string().optional(),
    /**
     * Set when this row is owned by a connected wallet's sync. Wallet rows are
     * overwritten from chain state on every sync, so the user must not edit
     * them by hand — the next sync would silently undo the edit.
     */
    walletId: schema.string().optional(),
    /** On-chain identifier the row was derived from (SPL mint, or 'native'). */
    walletAsset: schema.string().optional(),
    /**
     * Set when this row is owned by a connected exchange's sync. Same contract
     * as `walletId` — sync-owned, so quantity is read-only — and deliberately a
     * *separate* field rather than a shared `sourceId`: the two syncs prune
     * independently, and one `$nin` sweep that could match the other's rows is
     * a data-loss bug waiting for the first user who has both.
     */
    exchangeId: schema.string().optional(),
    /** Exchange-native identifier for the position (a currency code). */
    exchangeAsset: schema.string().optional(),
    createdAt: schema.date(),
    updatedAt: schema.date(),
  },
  /**
   * Every index here is prefixed on `userId`, because every query here is.
   * There is no read path in the app that wants holdings across owners — the
   * one exception, the cron's `distinct('userId')`, is served by the prefix
   * too. An index that omits the owner has to scan other people's rows to find
   * yours, which gets slower for everyone as anyone's portfolio grows.
   *
   * These replace, rather than supplement, the earlier owner-less versions
   * (`{assetClass}`, `{createdAt}`, `{walletId, walletAsset}`,
   * `{exchangeId, exchangeAsset}`). Replacing is safe because no query in the
   * app omits `userId`, so none of them was the only index a query could use.
   * Same count as before, so writes cost the same.
   */
  indexes: [
    // The hot path: `computePortfolio` reads this owner's rows, newest first,
    // on every dashboard load.
    { key: { userId: 1, createdAt: -1 } },
    // Wallet sync upserts and prunes by (wallet, on-chain asset); the
    // two-field prefix also serves `removeWallet`'s sweep.
    { key: { userId: 1, walletId: 1, walletAsset: 1 } },
    // Same shape for exchange connections, including `disconnectExchange`.
    { key: { userId: 1, exchangeId: 1, exchangeAsset: 1 } },
    // NFT slug backfill, which reads only this owner's `assetClass: 'nft'` rows.
    { key: { userId: 1, assetClass: 1 } },
  ],
});

/**
 * One debt, owed on chain. The mirror image of a holding row.
 *
 * A separate store rather than a negative-quantity holding, because a debt is
 * not a small asset — it behaves the *opposite* way in every calculation the
 * app already does. A negative row would flow straight into the allocation ring
 * (negative slices), the class split (a class that shrinks the pie), the 24h
 * move (a rising price would read as a gain) and the cost basis. Every one of
 * those would need its own sign check, and the first one anybody forgot would
 * be wrong silently. Keeping debts in their own collection leaves the asset
 * side of the app untouched, and net worth does the one subtraction, once.
 *
 * Two kinds of row live here, and the difference is `walletId`:
 *
 * - **Synced rows** are written by a wallet sync and reconciled against chain
 *   state on the same terms as `dbHoldings` wallet rows — upsert what's on
 *   chain, delete what isn't. They carry `walletId`, `walletAsset` and a
 *   quantity of borrowed tokens.
 * - **Manual rows** (a mortgage, a car loan) carry none of those. They are a
 *   flat dollar figure in `manualAmount`, typed by hand, and nothing reconciles
 *   them — which is exactly why they also carry `valuedAt`.
 *
 * `walletId` and `walletAsset` are therefore optional rather than required.
 * Every row written before this change still has both, so nothing stored
 * changes meaning; the relaxation only admits a shape that could not exist
 * before.
 */
export const dbLiabilities = new Store('liabilities', {
  schema: {
    userId: ownerField,
    /** Debts are borrowed tokens today; the field keeps the two shapes aligned. */
    assetClass: schema.enum(ASSET_CLASSES),
    /** Ticker of the borrowed token, uppercased — `XUSDC`, `XBTC`. */
    symbol: schema.string(),
    name: schema.string(),
    /** Units owed **including accrued interest**, not the original principal. */
    quantity: schema.number(),
    /** CoinGecko coin id. Absent means the debt is real but can't be valued. */
    feedId: schema.string().optional(),
    /** Who it is owed to, in words — a protocol, or a lender like "Barclays". */
    protocol: schema.string(),
    /**
     * USD owed outright, for a hand-entered debt. Present on manual rows only,
     * and mutually exclusive with the `quantity` × feed pricing above: a
     * mortgage is not a number of units of anything.
     */
    manualAmount: schema.number().optional(),
    /**
     * When the manual balance was last true. Same reasoning as the field of
     * the same name on `dbHoldings`: a hand-entered figure with no date
     * silently claims to be current, and a mortgage balance is wrong within a
     * month of being typed.
     */
    valuedAt: schema.date().optional(),
    /** The wallet whose sync owns this row. Absent on manual rows. */
    walletId: schema.string().optional(),
    /** Reconcile key, `protocol:symbol` — the debt's identity within a wallet. */
    walletAsset: schema.string().optional(),
    createdAt: schema.date(),
    updatedAt: schema.date(),
  },
  /** Owner-prefixed for the same reason as `dbHoldings`. */
  indexes: [
    // `computePortfolio` reads this owner's debts, newest first, alongside the
    // holdings — same load, same requirement.
    { key: { userId: 1, createdAt: -1 } },
    // Sync upserts and prunes by (wallet, borrowed asset); the prefix also
    // serves `removeWallet`'s sweep.
    { key: { userId: 1, walletId: 1, walletAsset: 1 } },
  ],
});

/**
 * A connected centralized exchange account.
 *
 * The one store in this app that holds a **secret**. Everything about its shape
 * follows from that:
 *
 * - `credentials` is a sealed blob (`secrets.ts`), never a readable object.
 *   Storing the fields individually would make each one separately greppable in
 *   a leaked dump and separately loggable by an incautious `console.log(doc)`.
 * - The blob is bound to `userId` + `exchange` as GCM additional data, so it
 *   cannot be copied into another user's row and decrypted there.
 * - `credentialFingerprint` is a keyed hash, not a truncated key. It exists so
 *   the same API key can't be connected twice (which would double every
 *   balance on it) without storing anything reversible.
 * - `keyHint` is the *only* part of a credential that ever reaches the client,
 *   and it is masked before it's stored, not on the way out — so a code path
 *   that forgets to redact still can't leak more than the last 8 characters of
 *   a non-secret key id.
 *
 * There is deliberately no `permissions` field. We cannot verify what a key is
 * allowed to do beyond the calls we make, and a field claiming "read-only"
 * based on the user ticking a box would be a false assurance.
 */
export const dbExchanges = new Store('exchangeConnections', {
  schema: {
    userId: ownerField,
    exchange: schema.enum(EXCHANGES),
    label: schema.string(),
    /** AES-256-GCM sealed JSON. See `secrets.ts` for the format. */
    credentials: schema.string(),
    /** Keyed HMAC of the non-secret key id. Duplicate detection only. */
    credentialFingerprint: schema.string(),
    /** Masked key id, safe to display. Never the secret half. */
    keyHint: schema.string().optional(),
    /**
     * How this connection authenticates, stored in the clear so the UI can ask
     * someone to move off a pasted key without unsealing anything.
     *
     * Optional because it postdates the rows already in the collection. Absent
     * is resolved per exchange rather than guessed: every pre-existing Coinbase
     * connection is an API key, because OAuth did not exist for it yet, and
     * every pre-existing Uphold connection is OAuth, because a key was never
     * possible there. Both are facts about the stored data, not defaults.
     */
    credentialKind: schema.enum(['oauth', 'api-key']).optional(),
    status: schema.enum(EXCHANGE_STATUSES),
    lastSyncedAt: schema.date().optional(),
    /** Last failure message, kept so the UI can explain a stale balance. */
    lastSyncError: schema.string().optional(),
    /** Balances seen but not imported — reported, not silently dropped. */
    skippedAssets: schema.number().optional(),
    createdAt: schema.date(),
  },
  indexes: [
    /**
     * Per user, for the same reason as wallets: two customers using the same
     * exchange is the normal case, and a global unique key on the fingerprint
     * would also turn "is this key already in the system?" into an oracle
     * answerable by anyone.
     */
    { key: { userId: 1, credentialFingerprint: 1 }, unique: true },
    { key: { createdAt: -1 } },
  ],
});

/**
 * A read-only, watch-only wallet. We store an address and nothing else — no
 * keys, no seed phrase, no signing capability. There is deliberately no field
 * here that could authorize a transaction.
 */
export const dbWallets = new Store('wallets', {
  schema: {
    userId: ownerField,
    chain: schema.enum(WALLET_CHAINS),
    /** Chain-native address string, stored exactly as the chain formats it. */
    address: schema.string(),
    /**
     * Further addresses belonging to the same wallet, summed with `address` into
     * one balance.
     *
     * Only Bitcoin populates this, and only from a WalletConnect session:
     * `getAccountAddresses` returns the whole current address set of an HD
     * account, and `address` is merely the identifier the spec picks out of it
     * (the first external address). Keeping them on one row rather than N rows is
     * what makes them read as one wallet — and the reader dedupes, because
     * wallets include that identifier in the list they return.
     *
     * Still public addresses, so this changes nothing about what the app can do:
     * there is no field here that could authorize a transaction.
     */
    watchedAddresses: schema.array(schema.string()).optional(),
    label: schema.string(),
    lastSyncedAt: schema.date().optional(),
    /** Last failure message, kept so the UI can explain a stale balance. */
    lastSyncError: schema.string().optional(),
    /** Held mints with no registry entry — reported, not imported. */
    unknownTokens: schema.number().optional(),
    /**
     * A chain-derived explanation for how this wallet reads, from the last sync
     * — one of `WALLET_NOTICES`. Stored rather than recomputed so the reason
     * survives a page load: a toast that vanishes leaves the user staring at an
     * unexplained empty wallet again a minute later.
     *
     * A loose string, not an enum, so a code written by a newer build can never
     * fail schema validation on an otherwise healthy wallet. The UI ignores any
     * code it has no copy for.
     */
    syncNotice: schema.string().optional(),
    createdAt: schema.date(),
  },
  indexes: [
    /**
     * Uniqueness is **per user**, not global. Without `userId` leading this key,
     * the first customer to track an address would permanently prevent every
     * other customer from adding it — a public address is not exclusive
     * property, and several people watching the same whale wallet is normal.
     */
    { key: { userId: 1, chain: 1, address: 1 }, unique: true },
    { key: { createdAt: -1 } },
  ],
});

/**
 * Artwork + metadata cache for NFT collections, keyed by slug.
 *
 * Deliberately its own collection rather than extra fields on `holdings`:
 * artwork is a property of the *collection*, not of your position in it. Two
 * rows in the same collection share one lookup, and a row's quantity changing
 * doesn't invalidate its art.
 *
 * It is also a genuine cache — see `nft.ts` for why that matters: keyless
 * OpenSea only answers when its CDN happens to be warm, so a successful lookup
 * is worth keeping for a long time.
 *
 * **Intentionally global — the one store with no `userId`.** What a public
 * collection's artwork is does not depend on who is looking at it, and it is
 * not private to anyone. Giving each user a private copy would multiply
 * identical upstream lookups by the user count and make the keyless rate limits
 * strictly worse for everybody. Nothing user-specific is stored here: no
 * quantities, no wallets, no valuations — only what OpenSea publishes.
 */
export const dbNftCollections = new Store('nftCollections', {
  schema: {
    /** Lowercased OpenSea collection slug. */
    slug: schema.string(),
    name: schema.string().optional(),
    imageUrl: schema.string().optional(),
    /** OpenSea `safelist_status === 'verified'`. */
    verified: schema.boolean(),
    externalUrl: schema.string().optional(),
    totalSupply: schema.number().optional(),
    /** When we last asked, success or not. Drives the retry backoff. */
    checkedAt: schema.date(),
    /** Failure reason from the last attempt, cleared on success. */
    lookupError: schema.string().optional(),
  },
  indexes: [{ key: { slug: 1 }, unique: true }],
});

/**
 * NFT collections discovered on a connected wallet, one document per
 * collection — not per NFT.
 *
 * Kept out of `holdings` on purpose. A holding row means "this much value, in
 * the portfolio"; these have **no value at all**. There is no keyless
 * floor-price source for XRPL NFTs, so importing 39 unpriced rows into the
 * ledger would fill the portfolio with dashes and tell the user nothing. They
 * live here, feed the gallery, and only carry value if the user assigns one by
 * hand — and even then it stays out of net worth.
 *
 * The XRP Ledger has no on-chain collection name, so `issuer` + `taxon` *is*
 * the collection identity. Name and artwork have to be read from the token's
 * metadata URI, which is why the lookup fields mirror `nftCollections`.
 *
 * **Two chains share this shape, and one of them bends it.** XPR Network's
 * AtomicAssets NFTs live here too, where a collection is identified by a single
 * `collection_name` and there is no taxon at all — so `issuer` holds that name
 * and `taxon` is always 0. The pair stays unique across both chains, because an
 * XRPL issuer is an `r…` address and an Antelope name can never look like one.
 * Anything that *renders* a taxon must branch on `chain` first; see
 * `SYNCED_NFT_CHAINS` in `nft.ts`, which is the one place that does.
 */
export const dbWalletNfts = new Store('walletNftCollections', {
  schema: {
    userId: ownerField,
    walletId: schema.string(),
    chain: schema.enum(WALLET_CHAINS),
    /** Issuing account. Together with `taxon` this identifies the collection. */
    issuer: schema.string(),
    taxon: schema.number(),
    /** How many NFTs of this collection the wallet holds. */
    pieces: schema.number(),
    /** One token from the group — links out to an explorer, seeds metadata. */
    sampleTokenId: schema.string(),
    /** Decoded (from hex) metadata URI of the sample token, if it has one. */
    metadataUri: schema.string().optional(),
    name: schema.string().optional(),
    imageUrl: schema.string().optional(),
    /** When metadata was last attempted. Absent means never looked up. */
    checkedAt: schema.date().optional(),
    /** Why metadata came back empty. Shown verbatim. */
    lookupError: schema.string().optional(),
    /**
     * User's own estimate of what one piece is worth, in USD. Always wins over
     * a discovered floor — the user looked at their actual pieces, the floor
     * looked at the cheapest one anybody is selling.
     */
    manualUnitValue: schema.number().optional(),
    /**
     * Cheapest current listing for one piece of this collection, converted to
     * USD. **A floor is not a valuation**: it is the lowest ask on one
     * marketplace at one moment, it ignores rarity entirely, and the pieces
     * actually held may be worth much more or be unsellable at any price.
     * Everything downstream labels it as a floor rather than a value, and it
     * stays out of net worth exactly like `manualUnitValue` does.
     */
    floorUnitValue: schema.number().optional(),
    /** What the listing was actually denominated in, e.g. `0.2 XRP`. */
    floorNative: schema.string().optional(),
    /** Marketplace the floor came from, shown so the number is attributable. */
    floorSource: schema.string().optional(),
    /**
     * xrpl.to's own collection slug, resolved from issuer + taxon. Cached
     * because resolving it is a whole extra rate-limited round trip, and it is
     * also the better explorer link than a bare sample token.
     */
    floorSlug: schema.string().optional(),
    /** When a floor was last attempted. Absent means never — see `nftFloors.ts`. */
    floorCheckedAt: schema.date().optional(),
    /**
     * Why there is no floor. Distinct from `lookupError`, which is about
     * artwork: a collection can have perfect artwork and simply nothing listed.
     */
    floorError: schema.string().optional(),
    /**
     * User put this collection away. Optional rather than a defaulted boolean so
     * existing rows need no backfill — absent means visible.
     *
     * Hiding never deletes. The wallet still holds the pieces, so the row has to
     * survive a resync (otherwise the next sync resurrects a tile the user
     * deliberately dismissed) and keep counting toward the piece total.
     */
    hidden: schema.boolean().optional(),
    createdAt: schema.date(),
    updatedAt: schema.date(),
  },
  indexes: [
    /**
     * Sync upserts and prunes by this triple. Safe to leave unscoped: `walletId`
     * already belongs to exactly one user, so this can never collide across
     * accounts even when two users watch the same address.
     */
    { key: { walletId: 1, issuer: 1, taxon: 1 }, unique: true },
    { key: { pieces: -1 } },
  ],
});

/**
 * Per-piece artwork cache for the collection detail page.
 *
 * This is a **cache, not a holdings record**. The list of pieces an account
 * holds is always read live — from `account_nfts` on XRPL and from the
 * AtomicAssets indexer on XPR — because it changes the moment a piece is sold,
 * and a stale copy would show the user something they no longer own. What is
 * cached is only the expensive half: resolving one XRPL token's metadata means
 * an IPFS gateway crawl per piece, so a 12-piece collection would otherwise
 * re-crawl 12 times on every page view.
 *
 * XPR pieces never land here — the AtomicAssets indexer returns each asset's
 * name and image already decoded in the same call that lists them, so there is
 * nothing to cache. See `fetchXprNfts` for why that asymmetry exists.
 *
 * `tokenId` is globally unique on XRPL (it encodes issuer, taxon and sequence),
 * so a row stays correct even if the piece moves between the user's wallets.
 */
export const dbWalletNftPieces = new Store('walletNftPieces', {
  schema: {
    userId: ownerField,
    /** The `walletNftCollections` row this piece belongs to. */
    collectionId: schema.string(),
    /** NFTokenID on XRPL. */
    tokenId: schema.string(),
    /** Decoded (from hex) metadata URI, as the ledger carries it. */
    metadataUri: schema.string().optional(),
    /** This piece's own title, e.g. "Example Collection #1". */
    name: schema.string().optional(),
    imageUrl: schema.string().optional(),
    /** Why metadata came back empty. Shown verbatim, same as the collection's. */
    lookupError: schema.string().optional(),
    checkedAt: schema.date(),
  },
  indexes: [
    /** Every read and write goes through this pair. */
    { key: { collectionId: 1, tokenId: 1 }, unique: true },
  ],
});

/**
 * Daily net-worth history — the source data for the net worth flight path.
 *
 * One document per UTC day, upserted so the most recent reading of the day
 * always wins. Prices are not retained per holding: the river only needs
 * totals plus the class split to stack.
 */
export const dbSnapshots = new Store('portfolioSnapshots', {
  schema: {
    userId: ownerField,
    /** UTC day key, `YYYY-MM-DD`. One canonical point per day, per user. */
    day: schema.string(),
    takenAt: schema.date(),
    totalValue: schema.number(),
    totalCost: schema.number(),
    positions: schema.number(),
    byClass: schema.array(
      schema.object({
        assetClass: schema.enum(ASSET_CLASSES),
        value: schema.number(),
      }),
    ),
  },
  indexes: [
    /**
     * Per user. A bare `{ day }` unique index would mean every customer's daily
     * upsert overwrote every other customer's — one shared net worth point for
     * the whole platform, and a history chart showing a stranger's wealth.
     */
    { key: { userId: 1, day: 1 }, unique: true },
    { key: { takenAt: -1 } },
  ],
});

/**
 * Daily Flare footprint history.
 *
 * A second store rather than a `byClass` entry on `portfolioSnapshots`, because
 * Flare positions are not holdings. Nothing here has a quantity the user typed,
 * a cost basis, or an `assetClass` — delegated vote power and FAsset pool
 * collateral are chain states, not rows in the holdings table, and they never
 * pass through `computePortfolio`. Bending them into the net-worth snapshot
 * would mean either inventing asset classes or double-counting FLR that the
 * dashboard already values through the wallet sync.
 *
 * **Quantities are the point, prices are the footnote.** Both are stored so the
 * two causes of a change can be told apart: more tokens (rewards landing) reads
 * completely differently from the same tokens at a higher price. A USD-only
 * series throws that away and can never get it back.
 */
export const dbFlareSnapshots = new Store('flareSnapshots', {
  schema: {
    userId: ownerField,
    /** UTC day key, `YYYY-MM-DD`. One canonical point per day, per user. */
    day: schema.string(),
    takenAt: schema.date(),
    /** The five FLR forms. Stored flat — a fixed, known set, not a list. */
    delegated: schema.number(),
    validator: schema.number(),
    liquid: schema.number(),
    wrappedIdle: schema.number(),
    native: schema.number(),
    /** The five above, summed. Denormalised so a series read needs no maths. */
    flr: schema.number(),
    rflr: schema.number(),
    poolFlr: schema.number(),
    fxrp: schema.number(),
    stakingUnclaimed: schema.number(),
    poolFees: schema.number(),
    /**
     * Kinetic lending, net of borrowings, in USD. The one value column among
     * the quantities — see `FlareHistoryPoint.kineticUsd` for why it cannot be
     * one. Optional because days recorded before lending was tracked do not
     * have it, and back-filling a number nobody measured would be inventing
     * history; they read as zero, which is what was counted on those days.
     */
    kineticUsd: schema.number().optional(),
    /**
     * Optional because the price feed can be down at record time, and a day
     * with real quantities and no price is still worth keeping — the quantity
     * series is the part that cannot be reconstructed later.
     */
    flrPriceUsd: schema.number().optional(),
    xrpPriceUsd: schema.number().optional(),
    totalUsd: schema.number().optional(),
  },
  indexes: [
    // Per user, for the same reason as `portfolioSnapshots` above: a bare
    // `{ day }` unique index would have every customer overwrite every other.
    { key: { userId: 1, day: 1 }, unique: true },
    { key: { takenAt: -1 } },
  ],
});

/**
 * Daily DeFi position history for every chain **except** Flare.
 *
 * Same purpose as `flareSnapshots` above, one generation later. That store puts
 * each tracked quantity in its own named column, which works when the asset set
 * is fixed and known (Flare's is: FLR in five forms, plus FXRP) and stops working
 * the moment it isn't — an Aave account can be in any reserve on the market, so
 * a column-per-asset schema would need a migration every time a user supplied a
 * token nobody had supplied before. Hence `assets` as a list.
 *
 * **The two stores are not merged, and merging them is a data migration rather
 * than a refactor.** Flare has recorded days that the chain cannot reproduce —
 * the public RPC caps `eth_getLogs` at 30 blocks — so a migration that mangled a
 * row would destroy the only copy, and nothing could detect it afterwards.
 *
 * `chain` is part of the unique key, so one user has one series per chain and a
 * chain whose reader failed today cannot overwrite another chain's point.
 */
export const dbDefiSnapshots = new Store('defiSnapshots', {
  schema: {
    userId: ownerField,
    /** `WalletChain` — `xpr`, `xrp`, `ethereum`. Never `flare`; see above. */
    chain: schema.string(),
    /** UTC day key, `YYYY-MM-DD`. One canonical point per day, per chain. */
    day: schema.string(),
    takenAt: schema.date(),
    /**
     * What was held, and what it was worth *that day*. A price is nullable
     * because the feed can be down at record time and a day with real quantities
     * and no price is still worth keeping — the quantity series is the half that
     * cannot be reconstructed later. Nullable, never 0 as a stand-in: a zero
     * price would silently value the position at nothing.
     */
    assets: schema.array(
      schema.object({
        symbol: schema.string(),
        quantity: schema.number(),
        priceUsd: schema.number().nullable(),
        /**
         * Additive, optional, never back-filled: true when the quantity is a
         * pool-ratio conversion rather than a token count. The value series
         * uses it either way; the accrual forecast refuses it, because a ratio
         * moving is not a token arriving. Absent on every row written before
         * the flag existed, and `accrual.ts` excludes those by name instead.
         */
        derived: schema.boolean().optional(),
      }),
    ),
    /** Σ quantity × price. Omitted entirely when any asset was unpriced. */
    totalUsd: schema.number().optional(),
  },
  indexes: [
    { key: { userId: 1, chain: 1, day: 1 }, unique: true },
    { key: { takenAt: -1 } },
  ],
});

/**
 * One row per user who has set up two-factor authentication.
 *
 * The row exists from the moment enrolment *starts*, not from the moment it
 * succeeds — `status` carries the difference. That matters: a secret has to be
 * shown to the user and stored before they can prove they scanned it, and if
 * "row exists" meant "2FA is on", a user who closed the tab mid-setup would be
 * locked out by a secret that never reached their phone.
 *
 * `userId` is unique here rather than merely indexed. Two active secrets for
 * one account is not a state with a sensible meaning — it would mean codes from
 * a stale authenticator entry still work — so the database refuses it outright
 * instead of leaving it to application code to avoid.
 */
export const dbTwoFactor = new Store('twoFactor', {
  schema: {
    userId: ownerField,
    /**
     * 'pending' — enrolled but never confirmed with a code; grants nothing and
     * gates nothing. 'active' — confirmed; the gate is live.
     */
    status: schema.enum(['pending', 'active']),
    /**
     * The TOTP shared secret, sealed with `sealForUser`. Never leaves the
     * server after enrolment, and is deliberately absent from the export
     * allowlist in `account.ts` — a plaintext TOTP secret in a downloadable
     * file is a permanent second factor for whoever else reads that file.
     */
    secret: schema.string(),
    /**
     * The last 30-second step a code was accepted for. Makes a code single-use:
     * anything at or before this step is refused even though it is still
     * inside the acceptance window. See `verifyTotp`.
     */
    lastUsedStep: schema.number().optional(),
    /**
     * bcrypt hashes of the recovery codes, each with the time it was spent.
     * Hashed rather than sealed because they are only ever *compared*, never
     * read back — and a hash cannot be reversed even by this process.
     */
    recoveryCodes: schema.array(
      schema.object({
        hash: schema.string(),
        usedAt: schema.date().optional(),
      }),
    ),
    createdAt: schema.date(),
    confirmedAt: schema.date().optional(),
  },
  indexes: [{ key: { userId: 1 }, unique: true }],
});

/**
 * Who wants to hear about their action items by email, and how loudly.
 *
 * Deliberately two fields. Digest-versus-immediate, quiet hours and per-chain
 * mutes are all things a delivery *engine* honours, and there is no engine yet —
 * only a send-me-one-now button. Storing a preference nothing reads would be a
 * setting that lies, which is the same refusal the thresholds in
 * `idleCapital.ts` make: say less, but never say something untrue.
 *
 * No row means no alerts. Absence is the safe default for anything that leaves
 * the building and lands in someone's inbox — opting in is a decision, opting
 * out should never require one.
 */
export const dbNotificationPrefs = new Store('notificationPrefs', {
  schema: {
    userId: ownerField,
    /**
     * The master switch. Kept separate from `minSeverity` so turning alerts off
     * and back on doesn't forget how loud you wanted them.
     */
    enabled: schema.boolean(),
    /**
     * The quietest severity worth an email. 'info' means everything;
     * 'critical' means only the things that are actively costing money.
     * Mirrors `DefiActionItem['severity']` — see `shared/alerts.ts` for the
     * ranking that turns these into a comparison.
     */
    minSeverity: schema.enum(['info', 'warning', 'critical']),
    createdAt: schema.date(),
    updatedAt: schema.date(),
  },
  indexes: [{ key: { userId: 1 }, unique: true }],
});

/**
 * How this account wants figures shown. Display only — never storage.
 *
 * A separate store from `dbNotificationPrefs` because the two answer different
 * questions and will grow in different directions: one is about what leaves the
 * building, the other about what a screen looks like. Folding them together
 * would mean a row that exists for people who never touched alerts.
 *
 * **Nothing in this store changes a stored number.** Every amount in every
 * other collection stays in USD; the currency here is applied on the way out.
 * See `shared/currency.ts`.
 */
export const dbDisplayPrefs = new Store('displayPrefs', {
  schema: {
    userId: ownerField,
    /** One of `DISPLAY_CURRENCIES`. No row means USD. */
    currency: schema.string(),
    updatedAt: schema.date(),
    /**
     * The last moment this app **told** the owner what had changed.
     *
     * Not "last visit". It only moves forward when a briefing was actually
     * rendered on a visible page, so a change that happened while a tab sat in
     * the background is still waiting the next time someone looks. Advancing it
     * on every load would silently spend the one thing the line exists to say.
     *
     * Additive and nullable — every existing row predates it. A null is seeded
     * to *now* on first read rather than read as the epoch, because a fresh
     * marker must not produce a briefing covering all of history.
     */
    lastBriefingAt: schema.date().nullable().optional(),
  },
  indexes: [{ key: { userId: 1 }, unique: true }],
});

/**
 * What has already been said, so it isn't said again.
 *
 * Without this, a scheduled alert is a subscription to the same sentence every
 * six hours until the reader mutes the sender — and a muted sender cannot
 * deliver the one alert that mattered. Dedupe is not an optimisation here, it
 * is the thing that makes scheduled alerts safe to turn on at all.
 *
 * Keyed on `DefiActionItem.id`, which `shared/defiActionItems.ts` builds as
 * `${chain}:${kind}:${positionId}` precisely so it survives a re-read. The row
 * is deleted the moment the condition stops appearing, which is what makes
 * "resolved, then true again" a new alert rather than permanent silence.
 *
 * `severity` is stored alongside, because a position that was worth mentioning
 * and is now close to liquidation keeps the same id. Re-alerting on an
 * escalation is the difference between a digest and a warning system.
 */
export const dbSentAlerts = new Store('sentAlerts', {
  schema: {
    userId: ownerField,
    /** `DefiActionItem.id`. Unique per user, not globally. */
    itemId: schema.string(),
    /** The severity it was last sent at. Compared, not just recorded. */
    severity: schema.enum(['info', 'warning', 'critical']),
    sentAt: schema.date(),
  },
  indexes: [{ key: { userId: 1, itemId: 1 }, unique: true }],
});

/**
 * Sessions that have cleared the second factor.
 *
 * Modelence creates a session the instant the password checks out, and exposes
 * no hook that can hold that back — `onAfterLogin` fires once the session is
 * already linked. So the second factor cannot gate *session creation* here; it
 * gates **data access** instead. A password alone gets you an authenticated
 * session that every portfolio query refuses to answer (see `requireOwner`),
 * which is the property that actually matters.
 *
 * What is stored is a keyed hash of the session token, never the token: this
 * table is exactly the kind of thing that ends up in a leaked backup, and a
 * table of live session tokens would be worse than the thing 2FA is protecting.
 *
 * Rows expire on their own — `expiresAt` is a TTL index — so a verification
 * cannot outlive the session it belongs to, and abandoned rows do not
 * accumulate.
 */
export const dbTwoFactorSessions = new Store('twoFactorSessions', {
  schema: {
    userId: ownerField,
    /** HMAC of the session's auth token. See `sessionTokenHash`. */
    tokenHash: schema.string(),
    verifiedAt: schema.date(),
    expiresAt: schema.date(),
  },
  indexes: [
    { key: { tokenHash: 1 }, unique: true },
    { key: { userId: 1 } },
    // TTL: Mongo removes the row once `expiresAt` passes.
    { key: { expiresAt: 1 }, expireAfterSeconds: 0 },
  ],
});

/**
 * Ticker → CoinGecko coin id, written down so a restart doesn't re-learn it.
 *
 * **Not per user, on purpose.** What `GRT` means is a fact about the market, not
 * about an account, so one user's lookup should spare everyone else's. There is
 * nothing private in here — it is a public mapping the feed would hand to anyone
 * who asked — and `owner.ts` scoping deliberately does not apply.
 *
 * The reason it exists at all is cost. Working out an unfamiliar ticker takes a
 * rate-limited round trip, and a purely in-memory cache throws that away on
 * every deploy and every code reload in development. The result was a cold
 * process re-resolving the same nineteen tickers, tripping the rate limit, and
 * losing the batched price call standing behind them. Persisting the answer
 * turns the second cold start into zero upstream requests.
 */
export const dbCoinIds = new Store('coinIds', {
  schema: {
    /** Uppercased ticker, as the user or wallet reader spells it. */
    symbol: schema.string(),
    /**
     * `null` records a genuine "no such coin" verdict. Kept rather than simply
     * omitted so a dud ticker isn't re-searched on every page load — but see
     * `checkedAt`: negatives are re-checked far sooner than hits, because new
     * listings do appear and a permanent negative would hide one forever.
     */
    coinId: schema.string().nullable(),
    /** Artwork from the same lookup, so logos survive a restart too. */
    logoUrl: schema.string().nullable().optional(),
    /** `universe` (market-cap sweep) or `search` — useful when a mapping looks wrong. */
    source: schema.string(),
    checkedAt: schema.date(),
  },
  indexes: [{ key: { symbol: 1 }, unique: true }],
});

/**
 * Brand marks, keyed by CoinGecko coin id.
 *
 * `coinIds` above already carries a `logoUrl`, and for a while that was thought
 * to be enough. It is not, because it is keyed by **ticker** and the rows that
 * most need artwork never arrive by ticker: a wallet or DeFi reader pins
 * `feedId` on the holding directly (`ripple`, `flare-networks`), so those
 * holdings skip ticker resolution entirely and `coinIds` never learns them. The
 * measured result was every one of 21 crypto holdings with no logo available
 * anywhere on disk, while `coinIds` held artwork for 17 unrelated exchange
 * tickers.
 *
 * Public data, so no owner scoping — the same reasoning as `coinIds`.
 *
 * The point of persisting is that the in-memory cache dies on every restart,
 * and the lookup that would refill it is the first thing sacrificed when
 * CoinGecko is rate limited. One success now survives, so artwork stops
 * depending on winning a race against the price feed on every cold start.
 */
export const dbCoinLogos = new Store('coinLogos', {
  schema: {
    /** CoinGecko coin id — `ripple`, not `XRP`. */
    coinId: schema.string(),
    /** `null` records "CoinGecko has no art for this", so it isn't re-asked hourly. */
    logoUrl: schema.string().nullable(),
    checkedAt: schema.date(),
  },
  indexes: [{ key: { coinId: 1 }, unique: true }],
});

/**
 * Daily closing prices, one row per asset per UTC day.
 *
 * **Not owner-scoped, unlike almost everything else here.** A closing price is
 * a public fact about a market, identical for every user, and it is needed for
 * dates going back years. Storing it per user would refetch the same three
 * years of FLR history for each account and let two users disagree about what
 * FLR closed at on a given day — which, for a number that feeds cost basis, is
 * the worst possible kind of inconsistency.
 *
 * **Immutable once written, except for the current day.** A close that has
 * already happened does not change, so a row for a past date is never
 * refetched. That is what keeps the daily refresh to a single request per
 * asset rather than a re-download of the whole series.
 *
 * The number is a *daily close*, not the price at the minute of a transaction.
 * That approximation is disclosed everywhere it is used — see
 * `FMV_METHOD_NOTE` — because for reward income the difference between the
 * close and the exact-moment price is real, and pretending otherwise would be
 * the kind of false precision a tax-prep tool must never invent.
 */
export const dbDailyPrices = new Store('dailyPrices', {
  schema: {
    /** CoinGecko id — the same key the token registry already uses. */
    feed: schema.string(),
    /** `YYYY-MM-DD`, UTC. A string because it is a calendar day, not a moment. */
    date: schema.string(),
    close: schema.number(),
    /** Which feed produced it, so a suspect series can be traced. */
    source: schema.string(),
    fetchedAt: schema.date(),
  },
  indexes: [{ key: { feed: 1, date: 1 }, unique: true }, { key: { feed: 1, date: -1 } }],
});

/**
 * Daily price of a token that has no exchange listing, derived from a pool.
 *
 * A sibling of `dbDailyPrices` and not-owner-scoped for the same reason — a pool
 * ratio is a public fact about a market — but it is the opposite kind of series
 * in one decisive way: **it cannot be back-filled.** Yahoo will sell you 2023;
 * an AMM only reports the reserves it holds at the current block, so a day that
 * was not written down while it was happening is gone for good. That is why this
 * records on read rather than fetching a range on demand, and why the series
 * starts the day the recorder first ran (same doctrine as `defiHistory.ts`).
 *
 * The stored value is the **last reading of the UTC day**, not a close — there
 * is no session to close. The client is told as much rather than being left to
 * assume this is an OHLC series.
 *
 * `usdPerToken` is nullable and the XPR ratio is stored beside it because the
 * two fail independently: the pool can quote a token in XPR perfectly well on a
 * day the USD feed for XPR is down, and the XPR-denominated series is the one
 * that actually describes the pool.
 */
export const dbPoolPriceDays = new Store('poolPriceDays', {
  schema: {
    /** Token symbol, uppercase — `SNIPS`. Not a CoinGecko id: these have none. */
    token: schema.string(),
    /** `YYYY-MM-DD`, UTC. A calendar day, so a string. */
    day: schema.string(),
    /** Which pool the ratio came from, so a suspect point can be traced. */
    pool: schema.string(),
    xprPerToken: schema.number(),
    /** Null when the XPR quote was unavailable at record time. Never 0. */
    usdPerToken: schema.number().nullable(),
    takenAt: schema.date(),
  },
  indexes: [{ key: { token: 1, day: 1 }, unique: true }, { key: { token: 1, day: -1 } }],
});

/**
 * One classified on-chain event, per tracked wallet.
 *
 * This is the app's first *ledger* — everything before it stored current state
 * (what you hold) rather than history (what happened). Cost basis, realized
 * P&L, income summaries and position history are all derived from these rows,
 * so the shape here decides what those can ever say.
 *
 * **Rows are a cache of the chain, except where the user has touched them.**
 * Re-ingesting must be idempotent and must never clobber a human edit — hence
 * the split between `autoLabel` (ours, overwritten freely) and `userLabel` /
 * `internalTransfer` / `kindOverride` (theirs, preserved). The unique index on
 * `(userId, chain, txHash, address)` is what makes re-ingest an upsert instead
 * of a duplicate.
 *
 * Storing rather than fetching on demand is deliberate. Explorer APIs are
 * keyless, rate-limited and paginated; an active account can have thousands of Flare
 * transactions across a few addresses. Filtering, searching and later summing
 * those has to happen in the database, not in a request handler holding the
 * whole history in memory.
 */
export const dbLedgerEntries = new Store('ledgerEntries', {
  schema: {
    userId: ownerField,
    chain: schema.enum(WALLET_CHAINS),
    /** The wallet this was ingested for. Rows die with their wallet. */
    walletId: schema.string(),
    /** Lower-cased tracked address, denormalised so queries need no join. */
    address: schema.string(),
    txHash: schema.string(),
    blockNumber: schema.number(),
    /** Block time. The moment control changed — the timestamp that matters. */
    timestamp: schema.date(),

    /** Our classification. See `LEDGER_KINDS`. */
    kind: schema.string(),
    /** `high` | `medium` | `low` — how much we trust the line above. */
    confidence: schema.string(),
    /** Recognised protocol name, when the counterparty is one we know. */
    protocol: schema.string().nullable().optional(),
    /** The contract or address on the other side. */
    counterparty: schema.string().nullable().optional(),
    /** 4-byte selector, kept so an unclassified row can be diagnosed later. */
    methodId: schema.string().nullable().optional(),

    /**
     * Assets that moved. `verified` is false for anything outside the token
     * registry, and a false there must keep the row out of every valuation —
     * an unverified symbol may be attacker-chosen. See `sanitizeSymbol`.
     */
    assets: schema.array(
      schema.object({
        address: schema.string(),
        symbol: schema.string().nullable(),
        amount: schema.number(),
        direction: schema.string(),
        verified: schema.boolean(),
      }),
    ),

    /** Gas paid in the chain's native unit. Zero when not the sender. */
    fee: schema.number(),

    /** Our human-readable label. Regenerated on every ingest. */
    autoLabel: schema.string(),

    /* ---- user-owned fields, never overwritten by ingest ---- */

    /** Replaces `autoLabel` everywhere when set. */
    userLabel: schema.string().nullable().optional(),
    /**
     * User says this moved between their own wallets. Not a disposal, and
     * excluded from income and realized-gain views once those exist.
     */
    internalTransfer: schema.boolean().optional(),
    /** User disagreed with our `kind`. Wins over it wherever shown. */
    kindOverride: schema.string().nullable().optional(),

    ingestedAt: schema.date(),
  },
  indexes: [
    /**
     * Identity of an event, and what makes re-ingest idempotent. Keyed on
     * `address` as well as `txHash` because one transaction can touch two of
     * the user's own wallets, and each gets its own row from its own point of
     * view — the same swap is an outflow for one and an inflow for the other.
     */
    { key: { userId: 1, chain: 1, txHash: 1, address: 1 }, unique: true },
    /** The default read: newest first, filtered by owner and chain. */
    { key: { userId: 1, timestamp: -1 } },
    { key: { userId: 1, chain: 1, kind: 1, timestamp: -1 } },
    /** Wallet deletion sweeps by this. */
    { key: { userId: 1, walletId: 1 } },
  ],
});

/**
 * Composition changes, recorded so the client can show the delta chip near the
 * headline.
 *
 * These rows are not a log of value over time — `snapshots` is that. Each row
 * here answers a narrower question: "what did this one action change about what
 * you own, and how much was that worth at the moment it happened". The `kind` is
 * named by the action itself when it completes, never inferred by watching the
 * net-worth figure move; see `composition.ts` for why that distinction is
 * load-bearing rather than pedantic.
 *
 * `value` is nullable because an event can be real and unpriceable — a wallet
 * sync that finds a token no feed quotes. `null` shows as a count ("2 positions
 * added") rather than a fabricated `$0.00`.
 */
export const dbPortfolioEvents = new Store('portfolioEvents', {
  schema: {
    userId: ownerField,
    kind: schema.enum(COMPOSITION_KINDS),
    /** Signed USD attributable to this event alone. Null when unpriceable. */
    value: schema.number().nullable().optional(),
    /** Positions that entered or left. Zero for a pure quantity correction. */
    positions: schema.number(),
    createdAt: schema.date(),
    /**
     * Set once the chip has been shown. The chip is a moment, not a feed: an
     * unacknowledged row is pending, and every row is pending exactly once, so
     * a refresh or a second tab cannot replay it.
     */
    acknowledgedAt: schema.date().nullable().optional(),
  },
  indexes: [
    /** The only read: this owner's newest pending event. */
    { key: { userId: 1, createdAt: -1 } },
  ],
});

/**
 * Which milestones have already had their moment, per user.
 *
 * The whole reason this is a table and not local storage: the mark's animation is
 * supposed to happen **once, ever**. Local state makes that a promise about one
 * browser, and a user who clears storage, opens a second tab, or signs in on
 * their phone would see "you crossed $100k" again — which turns a rare moment
 * into a bug they can reproduce.
 *
 * The unique index is the guarantee, not the query that precedes it. A double
 * insert loses to the index rather than to a race.
 */
export const dbMilestones = new Store('milestones', {
  schema: {
    userId: ownerField,
    milestoneType: schema.enum(MILESTONE_TYPES),
    firedAt: schema.date(),
    /**
     * False for a milestone that was satisfied at the same moment as a more
     * significant one and so never got a moment of its own. Recorded rather than
     * left unfired, so a user who imports a $2m portfolio gets one animation
     * instead of five on five successive page loads.
     */
    shown: schema.boolean(),
  },
  indexes: [{ key: { userId: 1, milestoneType: 1 }, unique: true }],
});

/**
 * Pieces the owner has picked out, one row per favourite.
 *
 * A row per favourite rather than an array on the collection, because the
 * natural write is "toggle this one piece" and an array would make that a
 * read-modify-write that two tabs can lose. The unique index is what makes a
 * double tap idempotent.
 *
 * Deliberately **not** a field on `walletNftPieces`. That table is a cache of
 * what the chain said and is rebuilt from chain reads; a preference stored
 * inside it would be a user's own data living in a row the app feels free to
 * overwrite. A piece that leaves the wallet leaves the cache, and its favourite
 * row survives — harmless, and correct if it ever comes back.
 */
export const dbNftFavourites = new Store('nftFavourites', {
  schema: {
    userId: ownerField,
    /** Chain-native piece identity — XRPL NFTokenID, or the XPR asset id. */
    tokenId: schema.string(),
    /** The `walletNftCollections` row the piece was favourited from. */
    collectionId: schema.string(),
    createdAt: schema.date(),
  },
  indexes: [
    { key: { userId: 1, tokenId: 1 }, unique: true },
    /** The only read: this owner's favourites within one collection. */
    { key: { userId: 1, collectionId: 1 } },
  ],
});
