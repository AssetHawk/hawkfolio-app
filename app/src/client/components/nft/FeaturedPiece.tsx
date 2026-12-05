'use client';

/**
 * The featured stage, fed with the pieces of one collection.
 *
 * All the behaviour lives in `FeaturedStage` — this only decides what a piece
 * is called and where it links. Kept as its own file rather than inlined on
 * the page because "what does a piece go by" is a rule (its own name, else its
 * mint number, else the collection's name) and rules belong somewhere they can
 * be read.
 */

import { FeaturedStage, type StageItem } from '@/client/components/nft/FeaturedStage';
import type { NftPiece } from '@/shared/portfolio';

/** The label a piece goes by: its own name, else its mint number. */
function pieceLabel(piece: NftPiece, collectionName: string): string {
  return piece.name ?? (piece.serial === null ? collectionName : `#${piece.serial}`);
}

export function FeaturedPiece({
  pieces,
  collectionName,
  favourites,
  onToggleFavourite,
}: {
  pieces: NftPiece[];
  collectionName: string;
  /** Token ids the owner picked out. Owned by the page, so the grid agrees. */
  favourites: Set<string>;
  onToggleFavourite: (tokenId: string) => void;
}) {
  const items: StageItem[] = pieces.map((piece) => ({
    id: piece.tokenId,
    imageUrl: piece.imageUrl,
    title: pieceLabel(piece, collectionName),
    /* The collection, not a price. There is no per-piece figure to show and
       the disclaimer below the grid says why. */
    subtitle: collectionName,
    href: piece.explorerUrl,
  }));

  return (
    <FeaturedStage
      heading="Featured piece"
      items={items}
      favourites={favourites}
      onToggleFavourite={onToggleFavourite}
    />
  );
}
