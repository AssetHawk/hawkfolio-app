/**
 * NFTs discovered on connected wallets, and the off-chain metadata that gives
 * them a name and a picture.
 *
 * ## Why this is separate from `nft.ts`
 *
 * `nft.ts` resolves *hand-entered* collections by OpenSea slug. Nothing here has
 * a slug. An XRPL NFT carries an issuing account and a taxon number, and that's
 * the whole of its on-chain identity — the name and image live in a JSON file
 * at a URI stored on the token. Two different sources, two different resolvers.
 *
 * ## Why synced NFTs are not holdings
 *
 * Neither ledger publishes a price. Floors can be read keylessly from the
 * marketplaces — see `nftFloors.ts` — but a floor is the lowest ask on one
 * marketplace at one instant: it ignores rarity entirely and implies no bid, so
 * it is not a valuation. Writing 39 such rows into `holdings` would let a
 * marketplace's cheapest listing move the headline figure, so these live in
 * their own store, feed the gallery, and stay out of net worth whether their
 * number came from a floor or from the user's own estimate.
 *
 * (An earlier version of this note claimed no keyless floor source existed for
 * XRPL. That was wrong: `api.xrpl.to` resolves an issuer+taxon pair to a
 * collection slug and quotes its floor, with no key.)
 *
 * ## Metadata resolution is best-effort, and often fails
 *
 * In practice, only about half of collections resolve a
 * name and image; some had no URI at all, and others pointed at content that is gone
 * — Arweave 404s, and CIDs that time out on every public IPFS gateway because
 * nobody is pinning them any more. That's the nature of NFT metadata, not a bug
 * to be fixed here. Unresolved collections still get a tile; they just wear
 * generated artwork and say why.
 */

import { ObjectId } from 'modelence/server';
import type { WalletChain } from '@/shared/portfolio';
import { fetchEvmNfts, fetchXprNfts, fetchXrpNfts, hasEvmNftIndexer } from './chains';
import { dbWalletNfts, dbWallets } from './db';
import { classifyEvmNft } from './evmNftTrust';
import { IPFS_GATEWAYS, gatewayUrls, ipfsPath } from '@/shared/ipfsGateways';
import { BlockedAddressError, fetchPublicUrl } from './net';
import type { Owner } from './owner';

const TIMEOUT_MS = 12_000;
const REQUEST_HEADERS = { accept: 'application/json', 'user-agent': 'Hawkfolio/1.0' };

/** Cap per call, so resolving a large wallet can't stall one request forever. */
const MAX_LOOKUPS_PER_CALL = 8;

/* Gateway list and URL rewriting live in `shared/ipfsGateways.ts`, shared with
   the browser — see that file for the measured ordering. */

/* -------------------------------------------------------------- discovery --- */

/**
 * Reads NFTs off a wallet and reconciles the stored collections against the
 * chain — same contract as balance sync: chain state wins, and a collection
 * that's been sold off disappears.
 *
 * Three sources can do this: **XRP** (XLS-20), **XPR Network** (AtomicAssets)
 * and **EVM chains with a Blockscout indexer** — currently Flare and Ethereum.
 * Anything else is a no-op rather than an error; Hedera would need its own
 * mirror-node reader that isn't built.
 *
 * An earlier version of this note said keyless EVM had no "list my NFTs" call at
 * all. That is true of *RPC* — ERC-721 keeps no reverse index, so finding an
 * account's tokens over `eth_call` means replaying every `Transfer` log ever
 * emitted — but Blockscout's indexer has already done that work and serves it
 * keyless. See `fetchEvmNfts`.
 *
 * The paths are separate functions rather than one parameterized reader because
 * they differ in the thing that matters most: what arrives with the discovery.
 * An XPR or EVM collection arrives already named and pictured; an XRPL one
 * arrives as two opaque numbers. Everything downstream — whether the row joins
 * the artwork retry queue, what a tile falls back to, where it links out —
 * follows from that. EVM adds a second axis the other two don't have: whether the
 * collection is something the owner acquired at all.
 */
export async function syncWalletNfts(
  owner: Owner,
  walletId: string,
  chain: WalletChain,
  address: string,
) {
  if (chain === 'xrp') return syncXrpWalletNfts(owner, walletId, address);
  if (chain === 'xpr') return syncXprWalletNfts(owner, walletId, address);
  if (hasEvmNftIndexer(chain)) return syncEvmWalletNfts(owner, walletId, chain, address);
  return { collections: 0, pieces: 0 };
}

async function syncXrpWalletNfts(owner: Owner, walletId: string, address: string) {
  const groups = await fetchXrpNfts(address);
  const now = new Date();

  for (const group of groups) {
    await dbWalletNfts.upsertOne(
      { ...owner.filter, walletId, issuer: group.issuer, taxon: group.taxon },
      {
        $set: {
          ...owner.stamp,
          chain: 'xrp',
          pieces: group.pieces,
          sampleTokenId: group.sampleTokenId,
          metadataUri: group.metadataUri ?? undefined,
          updatedAt: now,
        },
        // Name, artwork, the user's own valuation and their hidden choice all
        // survive a resync — none are derived from the fields above, re-fetching
        // metadata every sync would mean 39 gateway requests per press of Sync,
        // and a resync resurrecting a dismissed tile would be infuriating.
        $setOnInsert: { createdAt: now },
      },
    );
  }

  await pruneSoldCollections(owner, walletId, new Set(groups.map((g) => `${g.issuer}:${g.taxon}`)));

  return {
    collections: groups.length,
    pieces: groups.reduce((sum, g) => sum + g.pieces, 0),
  };
}

/**
 * XPR Network NFTs, via AtomicAssets.
 *
 * Unlike the XRPL path this **writes the name and artwork on every sync**, and
 * stamps `checkedAt` so the row never joins the retry queue. That's not a
 * shortcut — the indexer hands over both in the same call that discovers the
 * collection, so there is no later moment at which more could be learned, and
 * leaving `checkedAt` absent would park these rows in the "still to look up"
 * count forever while every retry re-fetched what is already stored.
 *
 * Overwriting on resync is safe here for the same reason: nothing being written
 * is user-authored. The two fields the user *does* own — `manualUnitValue` and
 * `hidden` — are untouched, so a hand-set price and a dismissed tile both
 * survive, which is the property the XRPL path was careful about.
 *
 * **Storage note.** `issuer` holds the AtomicAssets `collection_name` and
 * `taxon` is always 0. AtomicAssets has no taxon; the collection name alone is
 * the on-chain identity and it is globally unique, so it carries the whole key
 * on its own. Writing 0 rather than making the field optional keeps one schema,
 * one upsert selector and no migration across both chains — and the pair is
 * still unique, since an XRPL issuer is an `r...` address and can never collide
 * with an Antelope name. Readers must therefore branch on `chain` before showing
 * a taxon, which `syncedToItem` does.
 */
async function syncXprWalletNfts(owner: Owner, walletId: string, address: string) {
  const groups = await fetchXprNfts(address);
  const now = new Date();

  for (const group of groups) {
    const imageUrl = toImageUrl(group.image ?? undefined);

    /*
     * A collection with neither a name nor artwork gets an explanation rather
     * than being left blank, because the gallery's "unresolved" copy offers a
     * retry — and a retry is the wrong advice here. Nothing more is coming: the
     * indexer already answered, and this is what it knows.
     */
    const set: Record<string, unknown> = {
      ...owner.stamp,
      chain: 'xpr',
      pieces: group.pieces,
      sampleTokenId: group.sampleAssetId,
      checkedAt: now,
      updatedAt: now,
    };
    const unset: Record<string, ''> = {};

    if (group.name) set.name = group.name;
    else unset.name = '';
    if (imageUrl) set.imageUrl = imageUrl;
    else unset.imageUrl = '';
    if (!group.name && !imageUrl) {
      set.lookupError = 'This collection publishes no name or artwork on chain.';
    } else {
      unset.lookupError = '';
    }
    // The metadata link is an XRPL concept — an AtomicAssets image is a bare CID
    // resolved above, so there is nothing here for the retry path to re-fetch.
    unset.metadataUri = '';

    await dbWalletNfts.upsertOne(
      { ...owner.filter, walletId, issuer: group.collectionName, taxon: 0 },
      { $set: set, $unset: unset, $setOnInsert: { createdAt: now } },
    );
  }

  await pruneSoldCollections(owner, walletId, new Set(groups.map((g) => `${g.collectionName}:0`)));

  return {
    collections: groups.length,
    pieces: groups.reduce((sum, g) => sum + g.pieces, 0),
  };
}

/**
 * EVM NFTs, via a Blockscout indexer. Flare and Ethereum today.
 *
 * Structurally this is the XPR path — the indexer resolves name and artwork in
 * the same call that discovers the collection, so rows are written complete and
 * stamped `checkedAt`, and nothing here ever joins the artwork retry queue.
 *
 * What's different is that on an EVM chain **arriving in the wallet is not
 * evidence the owner wanted it**. ERC-721 lets anyone mint into any address for
 * the cost of gas, a typical busy Flare address is mostly
 * unsolicited phishing bait, with a few DeFi position receipts already priced
 * elsewhere in the app. Only a small minority are art. So
 * each group is put past `classifyEvmNft` first, and the verdict decides how —
 * or whether — it is stored:
 *
 * - `position` — **not stored at all.** A Uniswap-V3-style position is a real
 *   ERC-721, and `flarePools.ts` already reads it as a priced liquidity
 *   position. Storing it here too would show the same money twice, once as a
 *   number and once as a picture. Because it is also left out of `liveKeys`, a
 *   row written by an earlier version gets pruned on the next sync.
 *
 * - `suspect` — stored, but with **no name and no artwork**. The name is the
 *   attack: "ATTENTION SECURITY WARNING" is chosen to be read, and repeating it
 *   inside the owner's own portfolio would make this app the delivery
 *   mechanism. The tile shows the contract address instead — the same rule
 *   `flarePools.ts` applies to unrecognised tokens — plus the observed reason,
 *   and arrives `hidden`.
 *
 * - `art` — stored the way an XPR collection is.
 *
 * `hidden` is written on insert only. Auto-hiding is a guess, the owner can
 * disagree with it, and a resync overruling them every two minutes would be
 * worse than not hiding anything.
 */
async function syncEvmWalletNfts(
  owner: Owner,
  walletId: string,
  chain: WalletChain,
  address: string,
) {
  const groups = await fetchEvmNfts(chain, address);
  const now = new Date();
  const liveKeys = new Set<string>();

  let collections = 0;
  let pieces = 0;

  for (const group of groups) {
    const verdict = classifyEvmNft(group);
    if (verdict.kind === 'position') continue;

    liveKeys.add(`${group.contract}:0`);
    collections += 1;
    pieces += group.pieces;

    const suspect = verdict.kind === 'suspect';
    // Trimmed on the way in, not on the way out of the reader: the classifier
    // needs the raw padding, storage does not.
    const name = suspect ? null : (group.name?.trim() || null);
    const imageUrl = suspect ? null : group.image;

    const set: Record<string, unknown> = {
      ...owner.stamp,
      chain,
      pieces: group.pieces,
      sampleTokenId: group.sampleTokenId,
      checkedAt: now,
      updatedAt: now,
    };
    const unset: Record<string, ''> = {};

    if (name) set.name = name;
    else unset.name = '';
    if (imageUrl) set.imageUrl = imageUrl;
    else unset.imageUrl = '';

    if (suspect) set.lookupError = verdict.reason;
    else if (!name && !imageUrl) {
      set.lookupError = 'This contract publishes no name or artwork on chain.';
    } else unset.lookupError = '';

    // An EVM image URL is absolute and already resolved; there is no ledger
    // metadata link for the retry path to re-read.
    unset.metadataUri = '';

    await dbWalletNfts.upsertOne(
      { ...owner.filter, walletId, issuer: group.contract, taxon: 0 },
      {
        $set: set,
        $unset: unset,
        $setOnInsert: suspect ? { createdAt: now, hidden: true } : { createdAt: now },
      },
    );
  }

  await pruneSoldCollections(owner, walletId, liveKeys);

  return { collections, pieces };
}

/**
 * Drops stored collections the wallet no longer holds. Scoped to one wallet, so
 * a chain whose reader failed can never delete another chain's rows.
 */
async function pruneSoldCollections(owner: Owner, walletId: string, liveKeys: Set<string>) {
  const stored = await dbWalletNfts.fetch({ ...owner.filter, walletId }, { limit: 500 });
  for (const row of stored) {
    if (!liveKeys.has(`${row.issuer}:${row.taxon}`)) {
      await dbWalletNfts.deleteOne({ _id: row._id });
    }
  }
}

/** Wallet rows go when the wallet does, same as its holdings. */
export async function removeWalletNfts(owner: Owner, walletId: string) {
  await dbWalletNfts.deleteMany({ ...owner.filter, walletId });
}

/* --------------------------------------------------------------- metadata --- */

/**
 * Turns whatever was stored in the token's `URI` field into something fetchable.
 *
 * Real URIs seen on one wallet: `https://arweave.net/<id>/166.json`,
 * `ipfs://<cid>`, `ipfs://<cid>/2840.json`,
 * `https://ipfs.filebase.io/ipfs/<cid>`,
 * `https://<cidv1>.ipfs.w3s.link/metadata.json`, and a bare `<cid>/373.json`
 * with no scheme at all. Returns candidates in preference order — anything
 * IPFS-shaped becomes one URL per gateway so a single dead gateway isn't fatal.
 *
 * Gateway selection lives in `shared/ipfsGateways.ts` and is shared with the
 * browser, which loads the artwork these point at. An earlier version of this
 * function handled `ipfs://` and subdomain gateways but returned a *plain path
 * gateway URL alone*, with no alternatives — so a stored
 * `https://ipfs.io/ipfs/<cid>` had exactly one chance, against the host most
 * likely to be rate-limiting.
 */
export function metadataCandidates(uri: string): string[] {
  const trimmed = uri.trim();
  if (!trimmed) return [];

  const path = ipfsPath(trimmed);
  if (path) return gatewayUrls(trimmed);

  if (/^https?:\/\//i.test(trimmed)) return [trimmed];

  // Scheme-less: a bare CID, optionally with a path.
  if (/^(Qm[1-9A-HJ-NP-Za-km-z]{44}|baf[a-z0-9]{20,})/.test(trimmed)) {
    return IPFS_GATEWAYS.map((gateway) => gateway + trimmed);
  }

  return [];
}

/**
 * Collection names have to be derived from a *token* name, because that's all
 * the metadata has: "XFLOKI GENERATION 1 #012712" is one NFT, not a collection.
 * Dropping the trailing edition number leaves something that reads as a
 * collection and matches across every piece in the group.
 */
export function collectionNameFrom(tokenName: string): string {
  return tokenName
    .replace(/\s*[#]\s*\d+\s*$/, '')
    .replace(/\s*\d+\s*\/\s*\d+\s*$/, '')
    .trim();
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

/** Rewrites an image reference from metadata into something a browser can load. */
function toImageUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const [candidate] = metadataCandidates(raw);
  return candidate;
}

interface MetadataResult {
  name?: string;
  /**
   * The raw title from the metadata, before `collectionNameFrom` strips the
   * edition number off it. `name` is what a *collection* tile wants; this is
   * what a single piece wants ("Example Collection #1" identifies the piece,
   * and collapsing it to the collection name would make every piece read alike).
   */
  tokenName?: string;
  imageUrl?: string;
  error?: string;
}

/**
 * `api.xrpl.to` — a keyless XRPL NFT indexer, used as a **fallback** when the
 * ledger's own metadata link can't be read (or doesn't exist).
 *
 * Why this exists: for the collections whose
 * on-chain metadata failed, this indexer returned a real collection name for
 * **every one**, including those that carry *no* `URI` on the ledger at all — it
 * captured their metadata at mint time, so information the ledger no longer
 * exposes is still recoverable. It also reports `IPFSUnpinned`, which is a
 * straight answer to "is this picture still hosted anywhere".
 *
 * It is a fallback and not the primary source because the on-chain URI is
 * authoritative, free, and doesn't rate-limit. This does: **429 after roughly 8
 * rapid calls**, cleared entirely by ~1.3s spacing, hence the throttle below.
 */
const XRPLTO_NFT_ENDPOINT = 'https://api.xrpl.to/api/nft/';
const XRPLTO_MIN_GAP_MS = 1_300;

/** Shared across calls so two concurrent batches can't defeat the spacing. */
let xrplToNextAllowedAt = 0;

async function lookupViaIndexer(tokenId: string): Promise<MetadataResult> {
  const wait = xrplToNextAllowedAt - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  xrplToNextAllowedAt = Date.now() + XRPLTO_MIN_GAP_MS;

  try {
    const res = await fetch(XRPLTO_NFT_ENDPOINT + tokenId, {
      headers: REQUEST_HEADERS,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    if (res.status === 429) {
      return { error: 'The NFT index is rate-limiting us right now — try again in a minute.' };
    }
    if (res.status === 404) {
      return { error: 'Neither the ledger nor the NFT index has any metadata for these.' };
    }
    if (!res.ok) return { error: `The NFT index responded ${res.status}.` };

    const body: any = await res.json();

    // `collection` is a genuine collection name here (the indexer groups for
    // us), which beats deriving one by stripping "#123" off a token name.
    const collectionName = firstString(body?.collection, body?.meta?.collection?.name);
    const tokenName = firstString(body?.name, body?.meta?.name);
    const name = collectionName ?? (tokenName ? collectionNameFrom(tokenName) : undefined);

    // The indexer tells us outright when the content has been unpinned. Trust
    // it and don't hand the browser a URL that will only hang and fall back.
    if (body?.IPFSUnpinned) {
      return {
        name,
        error: 'The artwork was unpinned from IPFS, so only the name could be recovered.',
      };
    }

    const imageUrl = toImageUrl(firstString(body?.meta?.image, body?.meta?.video, body?.url));
    if (!name && !imageUrl) {
      return { error: 'The NFT index has no name or image for these.' };
    }
    return { name, imageUrl };
  } catch (error) {
    const message = (error as Error).message;
    return {
      error: /abort|timed out/i.test(message) ? 'The NFT index did not respond in time.' : message,
    };
  }
}

/**
 * Resolves one collection's name and artwork: the ledger's metadata link first,
 * then the indexer. `tokenId` is a sample token from the group — enough for the
 * indexer, since every piece in a group shares a collection.
 */
async function lookupMetadata(uri: string | undefined, tokenId: string): Promise<MetadataResult> {
  const direct = await lookupFromLedgerUri(uri);
  if (direct.name || direct.imageUrl) return direct;

  const indexed = await lookupViaIndexer(tokenId);
  if (indexed.name || indexed.imageUrl) return indexed;

  // Both failed. Prefer the ledger's error — it describes the authoritative
  // source, so it's the more useful thing to show.
  return { error: direct.error ?? indexed.error };
}

/**
 * Metadata for one individual token, for the collection detail page.
 *
 * Uses the same gateway crawl as a collection lookup, but keeps the raw title
 * and does **not** fall back to the indexer: `lookupViaIndexer` answers about
 * the collection a token belongs to, so on a page showing twelve pieces it
 * would hand all twelve the same name and the same picture — which looks like
 * working artwork and is not.
 */
export async function lookupPieceMetadata(
  uri: string | undefined,
): Promise<{ name?: string; imageUrl?: string; error?: string }> {
  const result = await lookupFromLedgerUri(uri);
  return { name: result.tokenName ?? result.name, imageUrl: result.imageUrl, error: result.error };
}

/** Fetches and interprets one token's on-chain metadata JSON. Never throws. */
async function lookupFromLedgerUri(uri: string | undefined): Promise<MetadataResult> {
  if (!uri) {
    return { error: 'These NFTs carry no metadata link on the ledger.' };
  }

  const candidates = metadataCandidates(uri);
  if (candidates.length === 0) {
    return { error: `Unrecognized metadata link on the ledger: ${uri.slice(0, 80)}` };
  }

  let lastError = 'Metadata could not be fetched.';

  for (const url of candidates) {
    try {
      // Not bare `fetch`: this URL came off the ledger, so a minter chooses it.
      // See `net.ts` — the guard also re-checks every redirect hop.
      const res = await fetchPublicUrl(url, {
        headers: REQUEST_HEADERS,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });

      if (res.status === 404 || res.status === 410) {
        lastError = 'The metadata file this NFT points to no longer exists.';
        continue;
      }
      if (!res.ok) {
        /*
         * Deliberately does not include the status code. `lookupError` is
         * persisted and rendered, so a per-status message would let someone who
         * controls a metadata URI read back what the server saw — a usable
         * host and port oracle even with the address guard in place. The real
         * status is logged server-side instead.
         */
        console.warn(`[walletNfts] metadata host responded ${res.status} for ${url}`);
        lastError =
          res.status === 504 || res.status === 524
            ? 'No IPFS gateway could find this metadata — it looks like nobody is pinning it any more.'
            : 'The metadata host could not be reached.';
        continue;
      }

      const text = await res.text();
      let body: any;
      try {
        body = JSON.parse(text);
      } catch {
        lastError = 'The metadata link returned something that is not JSON.';
        continue;
      }

      // Field naming is entirely unstandardized across XRPL issuers, hence the
      // spread of aliases. `collection.name` wins when present: it's the only
      // one that is genuinely a collection name rather than a token name.
      const collectionName = firstString(body?.collection?.name, body?.collection);
      const tokenName = firstString(body?.name, body?.title, body?.nftName);
      const name = collectionName ?? (tokenName ? collectionNameFrom(tokenName) : undefined);
      const imageUrl = toImageUrl(
        firstString(
          body?.image,
          body?.image_url,
          body?.imageUrl,
          body?.animation_url,
          body?.thumbnail,
        ),
      );

      if (!name && !imageUrl) {
        lastError = 'The metadata file has no name or image in it.';
        continue;
      }

      return { name, tokenName, imageUrl };
    } catch (error) {
      /*
       * Mapped to fixed strings rather than echoed. The raw message
       * distinguishes ECONNREFUSED from EHOSTUNREACH from a TLS failure, and
       * this text is stored on the row and shown in the gallery — which would
       * hand a minter a scanner that reports back through the UI.
       */
      const message = (error as Error).message;
      console.warn(`[walletNfts] metadata fetch failed for ${url}: ${message}`);

      if (error instanceof BlockedAddressError) {
        lastError = 'This NFT points its metadata at a private address, so it was not fetched.';
      } else if (/abort|timed out/i.test(message)) {
        lastError = 'The metadata host did not respond in time.';
      } else {
        lastError = 'The metadata host could not be reached.';
      }
    }
  }

  return { error: lastError };
}

/**
 * Resolves metadata for collections that don't have it yet.
 *
 * Batched and sequential on purpose: public gateways are slow (a 12s timeout
 * each, and failures do hit it), so one press resolves up to
 * `MAX_LOOKUPS_PER_CALL` and the UI invites another. `force` retries the ones
 * that previously failed — worth offering, because a gateway that timed out
 * once sometimes answers later.
 *
 * `force` deliberately does **not** filter on `metadataUri` existing. A
 * collection with no metadata link on the ledger used to be hopeless, but the
 * indexer fallback resolves exactly those, so excluding them would permanently
 * strand the 9 rows this feature was added to rescue.
 */
export async function resolveWalletNftArt(
  owner: Owner,
  { force = false }: { force?: boolean } = {},
) {
  /*
   * XRPL rows only. Both resolvers below are XLS-20-specific — the gateway path
   * needs a hex-decoded ledger `URI`, and `api.xrpl.to` is keyed by NFTokenID —
   * so handing either an AtomicAssets `asset_id` would produce a confident
   * lookup against an id that doesn't exist on the XRP Ledger, then write the
   * resulting 404 over artwork that was already correct. XPR rows arrive
   * resolved at sync time and have nothing to retry; see `syncXprWalletNfts`.
   */
  const filter: Record<string, unknown> = force
    ? {
        ...owner.filter,
        chain: 'xrp',
        $or: [{ lookupError: { $exists: true } }, { checkedAt: { $exists: false } }],
      }
    : { ...owner.filter, chain: 'xrp', checkedAt: { $exists: false } };

  /**
   * Least-recently-checked first, *not* biggest-collection-first. A retry leaves
   * a permanent failure still failing, so ordering by size made every press
   * re-attempt the same top 8 rows forever while the tail was never touched
   * once. `checkedAt` missing sorts before any date, so unchecked rows still go
   * first, and repeated presses then round-robin through the rest.
   */
  const rows = await dbWalletNfts.fetch(filter, {
    sort: { checkedAt: 1, pieces: -1 },
    limit: MAX_LOOKUPS_PER_CALL,
  });

  let resolved = 0;
  let failed = 0;

  for (const row of rows) {
    const result = await lookupMetadata(row.metadataUri, row.sampleTokenId);

    /**
     * Split into `$set`/`$unset` rather than setting `undefined` straight
     * through. The Mongo driver drops undefined values from an update document,
     * so `$set: { lookupError: undefined }` leaves the *old* error in place — a
     * collection that just resolved successfully would keep displaying the
     * failure that no longer applies, and stay in the `force` retry filter for
     * good. Absent fields have to be unset explicitly.
     */
    const next = {
      name: result.name,
      imageUrl: result.imageUrl,
      lookupError: result.error,
    };
    const set: Record<string, unknown> = { checkedAt: new Date(), updatedAt: new Date() };
    const unset: Record<string, ''> = {};
    for (const [key, value] of Object.entries(next)) {
      if (value === undefined) unset[key] = '';
      else set[key] = value;
    }

    await dbWalletNfts.updateOne(
      { _id: row._id },
      Object.keys(unset).length > 0 ? { $set: set, $unset: unset } : { $set: set },
    );

    if (result.imageUrl || result.name) resolved += 1;
    else failed += 1;
  }

  const remaining = await dbWalletNfts.countDocuments({
    ...owner.filter,
    chain: 'xrp',
    checkedAt: { $exists: false },
  });
  return { attempted: rows.length, resolved, failed, remaining };
}

/* ------------------------------------------------------------- valuation --- */

/**
 * Loads one collection row, but only if it belongs to this owner.
 *
 * Deliberately not `requireOne`: its error names the internal collection, and
 * "Collection not found" is all a stranger should ever learn — the identical
 * answer they'd get for an id that exists for nobody. Anything more specific
 * turns these mutations into an oracle for what other people hold.
 */
async function requireOwnedCollection(owner: Owner, id: string) {
  const row = await dbWalletNfts.findOne({ _id: new ObjectId(id), ...owner.filter });
  if (!row) {
    throw new Error('Collection not found');
  }
  return row;
}

/**
 * Sets (or clears) the user's own estimate of what one piece in a collection is
 * worth. Their number is the only price signal available for XRPL NFTs, so it's
 * stored verbatim and never extrapolated from.
 */
export async function setWalletNftValue(owner: Owner, id: string, unitValue: number | null) {
  const row = await requireOwnedCollection(owner, id);
  await dbWalletNfts.updateOne(
    { _id: row._id },
    unitValue === null
      ? { $unset: { manualUnitValue: '' }, $set: { updatedAt: new Date() } }
      : { $set: { manualUnitValue: unitValue, updatedAt: new Date() } },
  );
}

/* ----------------------------------------------------------------- hiding --- */

/**
 * Puts a collection away, or brings it back.
 *
 * Hiding is a display preference, not a deletion: the wallet still holds the
 * pieces, so the row stays, keeps its hand-set value, and keeps counting toward
 * the piece total. Unhiding **unsets** rather than storing `false`, so a
 * never-hidden row and an unhidden one look identical in the database.
 */
export async function setWalletNftHidden(owner: Owner, id: string, hidden: boolean) {
  const row = await requireOwnedCollection(owner, id);
  await dbWalletNfts.updateOne(
    { _id: row._id },
    hidden
      ? { $set: { hidden: true, updatedAt: new Date() } }
      : { $unset: { hidden: '' }, $set: { updatedAt: new Date() } },
  );
}

/**
 * Hides every collection that has no artwork to show, in one press.
 *
 * Exists because the alternative is eight identical clicks: the pictures are
 * unpinned, the user can't fix that, and the only sensible bulk action is "put
 * all of these away". Deliberately scoped to rows already looked up — an
 * unchecked row might still resolve, and hiding it would hide a success.
 */
export async function hideWalletNftsWithoutArt(owner: Owner) {
  const { modifiedCount } = await dbWalletNfts.updateMany(
    {
      ...owner.filter,
      imageUrl: { $exists: false },
      checkedAt: { $exists: true },
      hidden: { $ne: true },
    },
    { $set: { hidden: true, updatedAt: new Date() } },
  );
  return { hidden: modifiedCount };
}

/** Brings every hidden collection back. The undo for the bulk hide above. */
export async function showAllWalletNfts(owner: Owner) {
  const { modifiedCount } = await dbWalletNfts.updateMany(
    { ...owner.filter, hidden: true },
    { $unset: { hidden: '' }, $set: { updatedAt: new Date() } },
  );
  return { shown: modifiedCount };
}

/* ----------------------------------------------------------------- reads --- */

export interface SyncedNftRecord {
  id: string;
  walletId: string;
  chain: WalletChain;
  issuer: string;
  taxon: number;
  pieces: number;
  sampleTokenId: string;
  name?: string;
  imageUrl?: string;
  manualUnitValue?: number;
  /** Cheapest open listing per piece, in USD. See `nftFloors.ts`. */
  floorUnitValue?: number;
  floorNative?: string;
  floorSource?: string;
  floorSlug?: string;
  floorCheckedAt?: Date;
  floorError?: string;
  checkedAt?: Date;
  lookupError?: string;
  hidden: boolean;
}

/** Every synced collection, largest holding first. Never fetches metadata. */
export async function readSyncedNfts(owner: Owner): Promise<SyncedNftRecord[]> {
  const rows = await dbWalletNfts.fetch(owner.filter, { sort: { pieces: -1 }, limit: 500 });
  return rows.map((row) => ({
    id: row._id.toString(),
    walletId: row.walletId,
    chain: row.chain as WalletChain,
    issuer: row.issuer,
    taxon: row.taxon,
    pieces: row.pieces,
    sampleTokenId: row.sampleTokenId,
    name: row.name,
    imageUrl: row.imageUrl,
    manualUnitValue: row.manualUnitValue,
    floorUnitValue: row.floorUnitValue,
    floorNative: row.floorNative,
    floorSource: row.floorSource,
    floorSlug: row.floorSlug,
    floorCheckedAt: row.floorCheckedAt,
    floorError: row.floorError,
    checkedAt: row.checkedAt,
    lookupError: row.lookupError,
    // Normalized to a real boolean here so nothing downstream has to know that
    // "not hidden" is stored as an absent field.
    hidden: Boolean(row.hidden),
  }));
}

/** Wallet label/address/chain for provenance on a tile. */
export async function readWalletLabels(owner: Owner) {
  const wallets = await dbWallets.fetch(owner.filter, { limit: 50 });
  return new Map(
    wallets.map((wallet) => [
      wallet._id.toString(),
      { chain: wallet.chain as WalletChain, label: wallet.label, address: wallet.address },
    ]),
  );
}
