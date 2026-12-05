/**
 * One collection, opened up: every individual piece of it the wallet holds.
 *
 * ## Why the piece list is read live and never stored
 *
 * `walletNftCollections` stores a *count* and one sample token — that is all the
 * gallery needs. The pieces themselves are read from the chain on every view,
 * because the set changes the moment one is sold or transferred, and showing a
 * cached list would tell the user they still hold something they don't. The
 * reads are cheap: one `account_nfts` page on XRPL, one indexer call on XPR.
 *
 * ## Why artwork *is* stored
 *
 * The expensive half is resolving each piece's metadata, and only on XRPL: one
 * IPFS gateway crawl per piece, with a 12s timeout that failures genuinely hit.
 * A 12-piece collection would re-crawl twelve times on every page view, so
 * results land in `walletNftPieces` and are joined back on by token id. XPR
 * needs none of this — the indexer returns each asset's name and image in the
 * same call that lists it.
 *
 * That asymmetry is why the page has a "find artwork" button that only ever has
 * anything to do on XRPL, mirroring the gallery's own retry queue.
 */

import { ObjectId } from 'modelence/server';
import type { NftCollectionPieces, NftPiece, WalletChain } from '@/shared/portfolio';
import {
  fetchEvmNftPieces,
  fetchXprNftPieces,
  fetchXrpNftPieces,
  hasEvmNftIndexer,
} from './chains';
import { dbWalletNftPieces, dbWalletNfts, dbWallets } from './db';
import { syncedChainMeta, syncedNftFloor } from './nft';
import type { Owner } from './owner';
import { lookupPieceMetadata, metadataCandidates } from './walletNfts';

/**
 * Cap per artwork call. Same number as the gallery's collection-level queue and
 * for the same reason: gateways are slow, so one press does a batch and the UI
 * invites another rather than holding a request open for two minutes.
 */
const MAX_LOOKUPS_PER_CALL = 8;

/** Where a single piece can be seen. Per chain, because the explorers differ. */
const PIECE_EXPLORER: Record<string, (tokenId: string) => string> = {
  xrp: (tokenId) => `https://bithomp.com/nft/${tokenId}`,
  // soon.market keys its asset pages on the AtomicAssets asset id.
  xpr: (tokenId) => `https://soon.market/nft/${tokenId}`,
};

/**
 * Loads one collection row plus the wallet it came from, but only if it belongs
 * to this owner.
 *
 * Same reasoning as `requireOwnedCollection` in `walletNfts.ts`: the error says
 * only "Collection not found", which is the identical answer a stranger gets for
 * an id that exists for nobody. Anything more specific turns this into an oracle
 * for what other people hold.
 */
async function requireCollection(owner: Owner, id: string) {
  let objectId: ObjectId;
  try {
    objectId = new ObjectId(id);
  } catch {
    // A malformed id is the same non-answer as an unowned one.
    throw new Error('Collection not found');
  }

  const row = await dbWalletNfts.findOne({ _id: objectId, ...owner.filter });
  if (!row) throw new Error('Collection not found');

  const wallet = await dbWallets.findOne({ _id: new ObjectId(row.walletId), ...owner.filter });
  if (!wallet) throw new Error('Collection not found');

  return { row, wallet };
}

/** Every piece of one collection the wallet holds, with whatever art we have. */
export async function readNftCollectionPieces(
  owner: Owner,
  id: string,
): Promise<NftCollectionPieces> {
  const { row, wallet } = await requireCollection(owner, id);
  const meta = syncedChainMeta(row.chain);
  const explorer = PIECE_EXPLORER[row.chain] ?? PIECE_EXPLORER.xrp;

  let pieces: NftPiece[];
  if (hasEvmNftIndexer(row.chain as WalletChain)) {
    pieces = await readEvmPieces(row.chain, wallet.address, row.issuer, Boolean(row.name?.trim()));
  } else if (row.chain === 'xpr') {
    const assets = await fetchXprNftPieces(wallet.address, row.issuer);
    pieces = assets.map((asset) => ({
      tokenId: asset.assetId,
      name: asset.name,
      serial: asset.mintNumber,
      // The indexer hands back a bare CID as often as a URL, so it goes through
      // the same normalizer the collection tiles use.
      imageUrl: asset.image ? (metadataCandidates(asset.image)[0] ?? null) : null,
      artError: asset.image ? null : 'This piece publishes no image.',
      // Nothing to retry: listing an XPR asset already returned its artwork.
      artPending: false,
      explorerUrl: explorer(asset.assetId),
    }));
  } else {
    const tokens = await fetchXrpNftPieces(wallet.address, row.issuer, row.taxon);

    // One query for the whole page rather than one per piece. Bounded by the
    // collection size, which the gallery already shows.
    const cached = await dbWalletNftPieces.fetch(
      { ...owner.filter, collectionId: id, tokenId: { $in: tokens.map((t) => t.tokenId) } },
      { limit: 1_000 },
    );
    const byToken = new Map(cached.map((entry) => [entry.tokenId, entry]));

    pieces = tokens.map((token) => {
      const art = byToken.get(token.tokenId);
      return {
        tokenId: token.tokenId,
        name: art?.name ?? null,
        serial: token.serial,
        imageUrl: art?.imageUrl ?? null,
        artError: art?.lookupError ?? null,
        artPending: !art,
        explorerUrl: explorer(token.tokenId),
      };
    });
  }

  const floor = syncedNftFloor(row);

  return {
    id,
    name: row.name?.trim() || meta.fallbackName(row),
    chain: row.chain,
    walletLabel: wallet.label,
    issuer: row.issuer,
    taxon: row.taxon,
    price: row.manualUnitValue ?? floor?.unitValue ?? null,
    priceSource: typeof row.manualUnitValue === 'number' ? 'manual' : floor ? 'floor' : null,
    floor,
    collectionUrl: meta.externalUrl(row),
    pieces,
    pendingArt: pieces.filter((piece) => piece.artPending).length,
  };
}

/**
 * The individual ERC-721/1155 tokens of one EVM collection held by one address.
 *
 * The indexer returns each instance's own name and image alongside it, so like
 * XPR there is nothing to resolve later and `artPending` is always false.
 *
 * `trusted` is the load-bearing argument. Per-piece metadata is written by the
 * same contract author as the collection name, so a phishing collection's
 * *pieces* carry the bait too — often more of it, since that's where the
 * "connect your wallet to claim" artwork lives. A collection only has a stored
 * `name` if `classifyEvmNft` judged its text worth repeating at sync time, so
 * that is what gates the pieces: no stored name, no piece text and no piece
 * artwork either. It fails closed — a genuinely nameless art contract loses its
 * piece titles, which costs nothing, where the reverse mistake would put an
 * attacker's instructions on the page.
 */
async function readEvmPieces(
  chain: string,
  address: string,
  contract: string,
  trusted: boolean,
): Promise<NftPiece[]> {
  const explorer = syncedChainMeta(chain).externalUrl({
    issuer: contract,
    taxon: 0,
    sampleTokenId: '',
  });
  const instances = await fetchEvmNftPieces(chain as WalletChain, address, contract);

  return instances.map((instance) => ({
    tokenId: instance.tokenId,
    name: trusted ? instance.name : null,
    // Token ids on these chains are decimal counters far more often than not, so
    // this reads as the mint number it usually is — and stays null rather than
    // guessing when the id is a hash or a 1155 bitfield.
    serial: /^\d{1,9}$/.test(instance.tokenId) ? Number(instance.tokenId) : null,
    imageUrl: trusted ? instance.image : null,
    artError: trusted
      ? instance.image
        ? null
        : 'This piece publishes no image.'
      : 'Artwork and titles are not shown for this contract — see the collection note above.',
    artPending: false,
    // `externalUrl` gave us the collection's token page; an instance hangs off it.
    explorerUrl: `${explorer}/instance/${encodeURIComponent(instance.tokenId)}`,
  }));
}

/**
 * Resolves artwork for pieces that don't have it yet, a batch at a time.
 *
 * XRPL only, and for the same reason the gallery's queue is XRPL only: the
 * resolver decodes a hex XLS-20 `URI`, so handing it an AtomicAssets asset id
 * would produce a confident lookup against something that doesn't exist.
 *
 * `force` re-attempts pieces that previously failed. Worth offering — a gateway
 * that timed out once often answers later — but it will not invent artwork for a
 * token that carries no URI at all.
 */
export async function resolveNftPieceArt(
  owner: Owner,
  id: string,
  { force = false }: { force?: boolean } = {},
) {
  const { row, wallet } = await requireCollection(owner, id);

  if (row.chain !== 'xrp') {
    // Not an error: there is genuinely nothing to do, and the page's button is
    // hidden for these. Reported as zero work so the caller can say so.
    return { attempted: 0, resolved: 0, failed: 0, remaining: 0 };
  }

  const tokens = await fetchXrpNftPieces(wallet.address, row.issuer, row.taxon);
  const cached = await dbWalletNftPieces.fetch(
    { ...owner.filter, collectionId: id },
    { limit: 1_000 },
  );
  const byToken = new Map(cached.map((entry) => [entry.tokenId, entry]));

  const queue = tokens.filter((token) => {
    const art = byToken.get(token.tokenId);
    if (!art) return true;
    // Already has a picture: never re-fetch, even under `force`. Re-resolving a
    // working image risks writing an error over it if the gateway is down now.
    if (art.imageUrl) return false;
    return force;
  });

  let resolved = 0;
  let failed = 0;

  for (const token of queue.slice(0, MAX_LOOKUPS_PER_CALL)) {
    const result = await lookupPieceMetadata(token.metadataUri ?? undefined);

    /*
     * Split `$set`/`$unset`, because the Mongo driver drops `undefined` from an
     * update document — `$set: { lookupError: undefined }` would leave the old
     * error sitting on a piece that has just resolved successfully.
     */
    const next = {
      metadataUri: token.metadataUri ?? undefined,
      name: result.name,
      imageUrl: result.imageUrl,
      lookupError: result.error,
    };
    const set: Record<string, unknown> = { checkedAt: new Date() };
    const unset: Record<string, ''> = {};
    for (const [key, value] of Object.entries(next)) {
      if (value === undefined) unset[key] = '';
      else set[key] = value;
    }

    await dbWalletNftPieces.upsertOne(
      { collectionId: id, tokenId: token.tokenId },
      Object.keys(unset).length > 0
        ? { $set: { ...set, ...owner.filter }, $unset: unset }
        : { $set: { ...set, ...owner.filter } },
    );

    if (result.imageUrl || result.name) resolved += 1;
    else failed += 1;
  }

  return {
    attempted: Math.min(queue.length, MAX_LOOKUPS_PER_CALL),
    resolved,
    failed,
    remaining: Math.max(queue.length - MAX_LOOKUPS_PER_CALL, 0),
  };
}
