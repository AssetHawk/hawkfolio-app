/**
 * Pieces the owner picked out of a collection.
 *
 * Read separately from the piece list on purpose. `getNftCollectionPieces`
 * costs a chain read every time it runs, so folding favourites into it would
 * mean tapping a heart re-reads `account_nfts` to find out a heart was tapped.
 * This query touches one indexed collection and nothing else, which is what
 * lets the toggle invalidate it freely.
 */

import { dbNftFavourites } from './db';
import type { Owner } from './owner';

/** Token ids the owner has favourited within one collection. */
export async function readNftFavourites(
  owner: Owner,
  collectionId: string
): Promise<string[]> {
  const rows = await dbNftFavourites.fetch({ ...owner.filter, collectionId });
  return rows.map((row) => row.tokenId);
}

/**
 * Flip one piece's favourite state, returning where it landed.
 *
 * Returns the resulting state rather than taking a desired one: the client
 * already knows what it is looking at, and a desired-state call from a stale
 * tab would quietly undo a change made in another. The unique index means a
 * double-fire inserts once.
 */
export async function toggleNftFavourite(
  owner: Owner,
  collectionId: string,
  tokenId: string
): Promise<{ favourite: boolean }> {
  const { deletedCount } = await dbNftFavourites.deleteOne({
    ...owner.filter,
    tokenId,
  });
  if (deletedCount > 0) return { favourite: false };

  await dbNftFavourites.insertOne({
    ...owner.stamp,
    tokenId,
    collectionId,
    createdAt: new Date(),
  });
  return { favourite: true };
}
