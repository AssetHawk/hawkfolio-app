/**
 * Collection artwork lookup for the NFT gallery.
 *
 * Source: OpenSea's `/api/v2/collections/{slug}` endpoint. Read-only metadata
 * (name, artwork, verification, supply) — no ownership, no prices, no wallet.
 *
 * ## Why this is best-effort, and why we cache so hard
 *
 * That endpoint officially requires an API key. In practice it sits behind
 * Cloudflare with `cache-control: public, max-age=300`, so a request for a
 * collection someone else asked for recently is served straight from the CDN
 * and needs no key at all. Measured behaviour:
 *
 *   - warm slug   → 200, `cf-cache-status: HIT`
 *   - cold slug   → 401 `{"errors":["Missing an API Key, ..."]}`,
 *                   `cf-cache-status: BYPASS` (so an immediate retry is
 *                   pointless — the failure isn't cached either, and only
 *                   authenticated traffic can warm the entry)
 *
 * Two consequences drive the design here:
 *
 * 1. **A 401 does not mean the collection doesn't exist.** It usually means
 *    nobody has asked for it lately. We therefore never treat a failure as
 *    permanent, and we never tell the user their slug is wrong — we say what
 *    actually happened and let them retry.
 * 2. **A success is valuable and perishable.** Once we win a lookup we keep it
 *    for a month, because the next attempt might land on a cold cache.
 *
 * Setting `portfolio.openSeaApiKey` removes all of this: with a key the
 * endpoint answers for every collection, warm or not.
 */

import { getConfig } from 'modelence/server';
import type {
  GalleryItem,
  NftArt,
  NftFloor,
  NftGallery,
  SyncedNftSummary,
} from '@/shared/portfolio';
import { dbNftCollections } from './db';
import type { Owner } from './owner';
import { computePortfolio } from './snapshot';
import { readSyncedNfts, readWalletLabels, type SyncedNftRecord } from './walletNfts';

const TIMEOUT_MS = 10_000;
const REQUEST_HEADERS = { accept: 'application/json', 'user-agent': 'Hawkfolio/1.0' };

/** Successful lookups are near-immutable; artwork changes maybe once a year. */
const FRESH_MS = 30 * 24 * 60 * 60 * 1000;
/**
 * Failures are retried much sooner, because a failure is usually just a cold
 * CDN entry rather than anything wrong with the slug. Long enough that opening
 * the gallery repeatedly doesn't hammer OpenSea.
 */
const RETRY_FAILED_MS = 60 * 60 * 1000;

/** Cap per request so a big NFT portfolio can't stall the mutation. */
const MAX_LOOKUPS_PER_CALL = 12;

export interface CollectionRecord {
  slug: string;
  name?: string;
  imageUrl?: string;
  verified: boolean;
  externalUrl?: string;
  totalSupply?: number;
  checkedAt: Date;
  lookupError?: string;
}

/**
 * OpenSea slugs are lowercase, hyphenated, and taken from the collection's own
 * URL. Holdings store the symbol uppercased (it shares that column with
 * tickers), so normalizing back down is what makes the two line up.
 */
export function toSlug(symbol: string) {
  return symbol.trim().toLowerCase();
}

function apiKey() {
  return String(getConfig('portfolio.openSeaApiKey') ?? '').trim();
}

/**
 * One collection lookup. Resolves to a record to persist — including on
 * failure, so `checkedAt` advances and we don't retry in a tight loop.
 */
async function lookupCollection(slug: string): Promise<CollectionRecord> {
  const checkedAt = new Date();
  const key = apiKey();

  try {
    const res = await fetch(
      `https://api.opensea.io/api/v2/collections/${encodeURIComponent(slug)}`,
      {
        headers: key ? { ...REQUEST_HEADERS, 'x-api-key': key } : REQUEST_HEADERS,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );

    if (res.status === 401 || res.status === 403) {
      // Distinguish the two causes, because the fix is completely different.
      throw new Error(
        key
          ? 'OpenSea rejected the configured API key.'
          : "OpenSea served this from its public cache and it wasn't there. Try again in a minute, or add an OpenSea API key for reliable lookups.",
      );
    }
    if (res.status === 404) {
      throw new Error(
        'OpenSea has no collection with this slug — check it against the collection URL.',
      );
    }
    if (res.status === 429) {
      throw new Error('OpenSea rate limit reached. Try again shortly.');
    }
    if (!res.ok) {
      throw new Error(`OpenSea responded ${res.status}.`);
    }

    const body = (await res.json()) as {
      name?: unknown;
      image_url?: unknown;
      safelist_status?: unknown;
      opensea_url?: unknown;
      total_supply?: unknown;
    };

    const imageUrl =
      typeof body.image_url === 'string' && body.image_url ? body.image_url : undefined;

    return {
      slug,
      name: typeof body.name === 'string' && body.name ? body.name : undefined,
      imageUrl,
      verified: body.safelist_status === 'verified',
      externalUrl: typeof body.opensea_url === 'string' ? body.opensea_url : undefined,
      totalSupply: typeof body.total_supply === 'number' ? body.total_supply : undefined,
      checkedAt,
      // A collection can genuinely have no artwork set. Say so rather than
      // leaving the tile unexplained.
      lookupError: imageUrl ? undefined : 'This collection has no artwork set on OpenSea.',
    };
  } catch (error) {
    const message = (error as Error).message;
    return {
      slug,
      verified: false,
      checkedAt,
      lookupError:
        message.includes('timed out') || message.includes('aborted')
          ? 'OpenSea did not respond in time. Try again.'
          : message,
    };
  }
}

async function persist(record: CollectionRecord) {
  await dbNftCollections.upsertOne(
    { slug: record.slug },
    {
      $set: {
        name: record.name,
        imageUrl: record.imageUrl,
        verified: record.verified,
        externalUrl: record.externalUrl,
        totalSupply: record.totalSupply,
        checkedAt: record.checkedAt,
        lookupError: record.lookupError,
      },
    },
  );
}

/** Cached records for the given slugs. Never fetches — safe on a read path. */
export async function readCachedCollections(slugs: string[]) {
  if (slugs.length === 0) return new Map<string, CollectionRecord>();

  const rows = await dbNftCollections.fetch({ slug: { $in: slugs } }, { limit: 200 });
  return new Map(
    rows.map((row) => [
      row.slug,
      {
        slug: row.slug,
        name: row.name,
        imageUrl: row.imageUrl,
        verified: row.verified,
        externalUrl: row.externalUrl,
        totalSupply: row.totalSupply,
        checkedAt: row.checkedAt,
        lookupError: row.lookupError,
      } satisfies CollectionRecord,
    ]),
  );
}

/**
 * Fetches artwork for any slug that is missing or stale, and returns how many
 * now have art.
 *
 * `force` skips the freshness check — that's the explicit "try again" button,
 * which matters here because failure is usually transient.
 */
export async function resolveCollections(
  slugs: string[],
  { force = false }: { force?: boolean } = {},
): Promise<{ attempted: number; resolved: number; failed: number }> {
  const unique = [...new Set(slugs.map(toSlug).filter(Boolean))];
  if (unique.length === 0) return { attempted: 0, resolved: 0, failed: 0 };

  const cached = await readCachedCollections(unique);
  const now = Date.now();

  const stale = unique.filter((slug) => {
    const row = cached.get(slug);
    if (!row) return true;
    if (force) return true;
    const age = now - row.checkedAt.getTime();
    return row.imageUrl ? age > FRESH_MS : age > RETRY_FAILED_MS;
  });

  const batch = stale.slice(0, MAX_LOOKUPS_PER_CALL);
  // Sequential on purpose: a handful of parallel requests from one IP is the
  // fastest way to earn a 429 from a public endpoint we don't hold a key for.
  let resolved = 0;
  let failed = 0;
  for (const slug of batch) {
    const record = await lookupCollection(slug);
    await persist(record);
    if (record.imageUrl) resolved += 1;
    else failed += 1;
  }

  return { attempted: batch.length, resolved, failed };
}

/* ----------------------------------------------------------------- gallery --- */

function toArt(record: CollectionRecord | undefined): NftArt | null {
  if (!record) return null;
  return {
    imageUrl: record.imageUrl ?? null,
    name: record.name ?? null,
    verified: record.verified,
    externalUrl: record.externalUrl ?? null,
    totalSupply: record.totalSupply ?? null,
    checkedAt: record.checkedAt.toISOString(),
    error: record.lookupError ?? null,
  };
}

/**
 * Just the fields the per-chain tile conventions below actually read.
 *
 * Narrower than `SyncedNftRecord` on purpose, so a raw `walletNftCollections`
 * row satisfies it too — the collection detail page reads the store directly and
 * shouldn't have to fabricate the gallery's projected shape to reuse these.
 */
export interface SyncedNftIdentity {
  issuer: string;
  taxon: number;
  sampleTokenId: string;
  floorSlug?: string;
  floorCheckedAt?: Date;
  floorError?: string;
}

/**
 * The per-chain differences in a synced tile, kept in one table so the renderer
 * never has to branch on chain and neither does anything downstream.
 *
 * `externalUrl` is the interesting one. On XRPL the only thing addressable is a
 * *token* — there is no collection page anywhere, because there is no collection
 * object on the ledger — so it links a sample NFTokenID on Bithomp. On XPR the
 * collection is a real on-chain record with its own marketplace page, so it
 * links the collection itself, which is the more useful destination. Both were
 * checked live; `soon.market/collection/<name>` server-renders the right title
 * and 404s on a name that doesn't exist.
 */
const SYNCED_NFT_CHAINS: Record<
  string,
  {
    /** What a collection with no recovered name is called. Never "Unknown". */
    fallbackName: (record: SyncedNftIdentity) => string;
    externalUrl: (record: SyncedNftIdentity) => string;
    /**
     * Why there is no price *and* no floor. Different per chain, so it can't be
     * one string. Only reached when the floor lookup has been tried and come
     * back empty — a collection that simply hasn't been checked yet says so
     * instead, because "nothing is listed" and "we haven't looked" are
     * completely different facts to put in front of someone.
     */
    unpricedNote: string;
  }
> = {
  xrp: {
    // The taxon at least distinguishes one unresolved collection from another,
    // instead of showing eighteen tiles that all read the same.
    fallbackName: (record) => `Taxon ${record.taxon}`,
    // Prefer the xrpl.to collection page once a floor lookup has resolved its
    // slug: it shows the whole collection, its listings and its floor, where a
    // Bithomp token link shows one arbitrary piece. Falls back to the token
    // link, which is the only thing available before that first lookup.
    externalUrl: (record) =>
      record.floorSlug
        ? // Verified live: `/collection/<slug>` 308s here, `/nft-collection/`
          // and `/nfts/collection/` both 404. `/nfts/<slug>` is the canonical
          // route, so link straight at it rather than through a redirect.
          `https://xrpl.to/nfts/${record.floorSlug}`
        : `https://bithomp.com/nft/${record.sampleTokenId}`,
    unpricedNote:
      'No open listings on xrpl.to, so there is no floor — set a value per piece to estimate this collection.',
  },
  xpr: {
    // The collection name *is* the identity here, and it's often a readable word
    // like `examplebadges1`, so it's a genuinely useful fallback rather than a
    // placeholder. Numeric collection names exist too, and those still beat
    // "Unknown" because they're what the explorer calls it.
    fallbackName: (record) => record.issuer,
    externalUrl: (record) => `https://soon.market/collection/${record.issuer}`,
    unpricedNote:
      'Nothing is listed for sale on soon.market, so there is no floor — set a value per piece to estimate this collection.',
  },
  ...evmSyncedChain('flare', 'https://flare-explorer.flare.network'),
  ...evmSyncedChain('ethereum', 'https://eth.blockscout.com'),
};

/**
 * The EVM chains, which share one shape because their tiles differ only in which
 * explorer they link at.
 *
 * `fallbackName` is the shortened **contract address**, and unlike the other two
 * chains that is not a last resort — it is the deliberate presentation for any
 * collection the trust check flagged. Anyone can mint an ERC-721 into any
 * address, and the ones that arrive uninvited choose names meant to be obeyed
 * ("ATTENTION SECURITY WARNING", "A SparkDEX Governance Coupon"). Those names
 * are never stored, so this is what remains: the only text about the contract
 * that the contract's author didn't write. `flarePools.ts` handles unrecognised
 * tokens the same way, for the same reason.
 */
function evmSyncedChain(chain: string, explorer: string) {
  return {
    [chain]: {
      fallbackName: (record: SyncedNftIdentity) =>
        `${record.issuer.slice(0, 6)}…${record.issuer.slice(-4)}`,
      // The token page, not the address page: it lists the collection's own
      // holders and instances, which is what someone clicking a tile wants.
      externalUrl: (record: SyncedNftIdentity) => `${explorer}/token/${record.issuer}`,
      // Not "nothing is listed" — nothing was *asked*. There is no keyless
      // marketplace floor source wired up for either chain, so claiming the
      // market is empty would be inventing a fact about it.
      unpricedNote:
        'No floor-price source is wired up for this network yet, so there is nothing to quote — set a value per piece to estimate this collection.',
    },
  };
}

/**
 * The one line explaining where a synced tile's number came from — or why there
 * isn't one.
 *
 * Four genuinely different states, and collapsing any of them together would
 * mislead:
 *
 *  - a hand-set estimate, with the floor named alongside it when one exists, so
 *    an override that is wildly off the market is visible rather than hidden,
 *  - a floor, always attributed and always denominated,
 *  - checked and nothing listed — the chain-specific note,
 *  - **not checked yet**, which is not the same as "no floor exists" and must
 *    never be reported as one.
 */
function pricedNote(
  record: SyncedNftRecord,
  floor: { unitValue: number; native: string; source: string } | null,
  unpricedNote: string,
): string {
  if (typeof record.manualUnitValue === 'number') {
    return floor
      ? `Your own estimate. The floor on ${floor.source} is ${floor.native}. Kept out of net worth.`
      : 'Your own estimate. Kept out of net worth.';
  }
  if (floor) {
    return `Floor price on ${floor.source} — ${floor.native} for the cheapest listed piece. A floor ignores rarity and is not a valuation, so it stays out of net worth.`;
  }
  if (!record.floorCheckedAt) {
    return 'No floor checked yet. Use “Check floor prices” to look one up, or set a value per piece yourself.';
  }
  return record.floorError ?? unpricedNote;
}

/**
 * The chain's tile conventions. Defaults to the XRPL shape rather than throwing:
 * an unrecognized chain means a reader is newer than this table, and a tile with
 * a slightly wrong link is a far better outcome than a gallery that fails to
 * load.
 */
export function syncedChainMeta(chain: string) {
  return SYNCED_NFT_CHAINS[chain] ?? SYNCED_NFT_CHAINS.xrp;
}

/**
 * A stored floor as the client's `NftFloor`, or null when there isn't one.
 *
 * All three of value, denomination and marketplace have to be present — the
 * shared type makes the latter two non-optional precisely so no surface can
 * render an unattributed dollar figure.
 */
export function syncedNftFloor(record: {
  floorUnitValue?: number;
  floorNative?: string;
  floorSource?: string;
  floorCheckedAt?: Date;
}): NftFloor | null {
  return typeof record.floorUnitValue === 'number' && record.floorNative && record.floorSource
    ? {
        unitValue: record.floorUnitValue,
        native: record.floorNative,
        source: record.floorSource,
        checkedAt: (record.floorCheckedAt ?? new Date(0)).toISOString(),
      }
    : null;
}

/**
 * A wallet-discovered collection as a gallery tile.
 *
 * Deliberately shaped so the tile renderer doesn't need to branch much: it
 * reuses `NftArt`, with `verified: false` (no synced chain has an equivalent of
 * OpenSea's safelist — Blockscout reports a `reputation` field, but it reads
 * "ok" for collections literally named "ATTENTION SECURITY WARNING", so it is
 * not one) and `externalUrl` pointing somewhere the actual NFT can be seen.
 */
function syncedToItem(
  record: SyncedNftRecord,
  wallets: Awaited<ReturnType<typeof readWalletLabels>>,
): GalleryItem {
  const wallet = wallets.get(record.walletId);

  /*
   * The user's own estimate beats the market's. They looked at the pieces they
   * actually hold; a floor is the cheapest thing anyone is willing to part with,
   * which in a collection with any rarity spread is a different asset entirely.
   * Overriding never discards the floor — it stays on the tile as context, so
   * the two numbers can be compared rather than one silently replacing the
   * other.
   */
  const floor = syncedNftFloor(record);

  const price = record.manualUnitValue ?? floor?.unitValue ?? null;
  const meta = syncedChainMeta(record.chain);

  /*
   * Not a slug — neither chain has such a thing. This is the collection's whole
   * on-chain identity, so it doubles as the tile's key. `taxon` is always 0 on
   * XPR (see `syncXprWalletNfts`), which is harmless in a key and is why the
   * name above is read from `issuer` instead.
   */
  const identity = `${record.issuer}-${record.taxon}`;

  return {
    id: record.id,
    source: 'wallet',
    symbol: identity,
    slug: identity.toLowerCase(),
    name: record.name?.trim() || meta.fallbackName(record),
    quantity: record.pieces,
    price,
    value: price === null ? null : price * record.pieces,
    priceNote: pricedNote(record, floor, meta.unpricedNote),
    // Cost basis isn't tracked for synced NFTs: there's no purchase price on
    // the ledger and inventing one would make a fake gain figure.
    gain: null,
    gainPct: null,
    share: 0,
    art: {
      imageUrl: record.imageUrl ?? null,
      name: record.name ?? null,
      verified: false,
      externalUrl: meta.externalUrl(record),
      totalSupply: null,
      checkedAt: (record.checkedAt ?? new Date(0)).toISOString(),
      error: record.lookupError ?? null,
    },
    floor,
    priceSource: typeof record.manualUnitValue === 'number' ? 'manual' : floor ? 'floor' : null,
    wallet: wallet
      ? {
          walletId: record.walletId,
          chain: wallet.chain,
          label: wallet.label,
          address: wallet.address,
          issuer: record.issuer,
          taxon: record.taxon,
        }
      : null,
    inNetWorth: false,
    hidden: record.hidden,
  };
}

/**
 * The gallery view: NFT holdings joined to cached artwork, plus every collection
 * discovered on a connected wallet.
 *
 * Manual holdings read from the same priced snapshot the dashboard uses, so a
 * tile can never disagree with the number on the overview. Synced collections
 * come from `walletNftCollections` and carry no portfolio value at all — see
 * `walletNfts.ts`. Deliberately does no fetching: artwork is filled in by
 * mutations.
 */
export async function buildGallery(owner: Owner): Promise<NftGallery> {
  const snapshot = await computePortfolio(owner);
  const rows = snapshot.holdings.filter((h) => h.assetClass === 'nft');

  const [cached, syncedRecords, wallets] = await Promise.all([
    // No owner here on purpose — `nftCollections` is a shared artwork cache of
    // public data, and the slugs it's queried with came from this owner's rows.
    readCachedCollections(rows.map((h) => toSlug(h.symbol))),
    readSyncedNfts(owner),
    readWalletLabels(owner),
  ]);

  const totalValue = rows.reduce((sum, h) => sum + (h.value ?? 0), 0);

  const manualItems: GalleryItem[] = rows.map((h) => {
    const slug = toSlug(h.symbol);
    const art = toArt(cached.get(slug));

    return {
      id: h.id,
      source: 'manual',
      symbol: h.symbol,
      slug,
      // Prefer the collection's own name: it's better capitalized and better
      // spelled than a slug typed into a form.
      name: art?.name ?? h.name,
      quantity: h.quantity,
      price: h.price,
      value: h.value,
      priceNote: h.priceNote,
      gain: h.gain,
      gainPct: h.gainPct,
      share: totalValue > 0 && h.value !== null ? h.value / totalValue : 0,
      art,
      // Manual tiles are a typed-in slug, not an on-chain collection, so there
      // is nothing to look a floor up against.
      floor: null,
      priceSource: h.price === null ? null : 'manual',
      wallet: null,
      inNetWorth: true,
      // Hiding is a synced-tile affordance: a manual tile is there because the
      // user typed it in, and the way to remove one is to delete the holding.
      hidden: false,
    } satisfies GalleryItem;
  });

  const syncedItems = syncedRecords.map((record) => syncedToItem(record, wallets));

  // Problem counts are about work still worth doing, so they ignore collections
  // the user has already put away. Totals below deliberately don't.
  const visibleRecords = syncedRecords.filter((r) => !r.hidden);

  const synced: SyncedNftSummary = {
    collections: syncedRecords.length,
    pieces: syncedRecords.reduce((sum, r) => sum + r.pieces, 0),
    // Same precedence as a tile: the user's estimate, else the floor. Anything
    // else would make the band disagree with the sum of what's on screen.
    value:
      Math.round(
        syncedRecords.reduce(
          (sum, r) => sum + (r.manualUnitValue ?? r.floorUnitValue ?? 0) * r.pieces,
          0,
        ) * 100,
      ) / 100,
    valued: syncedRecords.filter((r) => typeof r.manualUnitValue === 'number').length,
    floored: syncedRecords.filter(
      (r) => typeof r.manualUnitValue !== 'number' && typeof r.floorUnitValue === 'number',
    ).length,
    floorPending: visibleRecords.filter((r) => !r.floorCheckedAt).length,
    unresolved: visibleRecords.filter((r) => r.checkedAt && !r.imageUrl && !r.name).length,
    withoutArt: visibleRecords.filter((r) => r.checkedAt && !r.imageUrl && !!r.name).length,
    pending: visibleRecords.filter((r) => !r.checkedAt).length,
    hidden: syncedRecords.filter((r) => r.hidden).length,
  };

  const items = [...manualItems, ...syncedItems].sort((a, b) => {
    // Priced positions first (biggest first), then unpriced synced collections
    // by how many pieces are held. Sorting the two together on value alone
    // would scatter the unpriced tiles arbitrarily.
    const av = a.value ?? -1;
    const bv = b.value ?? -1;
    if (av !== bv) return bv - av;
    return b.quantity - a.quantity;
  });

  return {
    items,
    totalValue: Math.round(totalValue * 100) / 100,
    totalItems: rows.reduce((sum, h) => sum + h.quantity, 0),
    portfolioShare: snapshot.totals.value > 0 ? totalValue / snapshot.totals.value : 0,
    // Manual tiles only. Their missing artwork has an OpenSea-shaped fix (retry,
    // or add a key); a synced collection's has a completely different cause and
    // gets its own note, so lumping them into one count would misexplain both.
    missingArt: manualItems.filter((item) => !item.art?.imageUrl).length,
    synced,
    pricedAt: snapshot.pricedAt,
  };
}
