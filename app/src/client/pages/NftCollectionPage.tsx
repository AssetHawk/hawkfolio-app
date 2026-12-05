'use client';

/**
 * One wallet-discovered collection, piece by piece.
 *
 * The gallery deliberately shows one tile per collection — 39 collections and
 * 100 pieces would otherwise be an unreadable wall. That grouping hides the
 * thing people actually want to see when a collection has a dozen pieces in it:
 * which ones. This page is that view.
 *
 * The piece list is read from the chain on every visit, so it is always what is
 * held right now rather than what the last sync recorded. Artwork is a separate,
 * much slower job (an IPFS crawl per piece on XRPL) so it is cached and
 * resolved a batch at a time by an explicit action — same shape as the gallery's
 * own artwork button, for the same reason.
 */

import { useCallback } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createQueryKey, modelenceMutation, modelenceQuery } from '@modelence/react-query';
import { ArrowLeft, ExternalLink, Heart, ImageIcon, ImageOff, Info } from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import Page from '@/client/components/Page';
import { FeaturedPiece } from '@/client/components/nft/FeaturedPiece';
import { NftImage } from '@/client/components/nft/NftImage';
import { Button } from '@/client/components/ui/Button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/client/components/ui/Tooltip';
import { useMoney } from '@/client/lib/currency';
import { WALLET_CHAIN_META } from '@/shared/portfolio';
import type { NftCollectionPieces, NftPiece } from '@/shared/portfolio';

/** Query args must be a type alias rather than an interface — see AGENTS.md. */
type PiecesArgs = { collectionId: string };

interface ArtResult {
  attempted: number;
  resolved: number;
  failed: number;
  remaining: number;
}

export default function NftCollectionPage() {
  const { collectionId = '' } = useParams<{ collectionId: string }>();
  const queryClient = useQueryClient();

  const args: PiecesArgs = { collectionId };
  const { data, isLoading, error } = useQuery({
    ...modelenceQuery<NftCollectionPieces>('portfolio.getNftCollectionPieces', args),
    enabled: Boolean(collectionId),
    /*
     * Not refetched on an interval. Every visit costs a chain read, and NFT
     * holdings do not move minute to minute the way a price does — the wallet
     * sync is the thing that notices a transfer.
     */
    staleTime: 60_000,
  });

  const invalidate = useCallback(() => {
    queryClient.invalidateQueries({
      queryKey: createQueryKey('portfolio.getNftCollectionPieces', args),
    });
  }, [queryClient, collectionId]);

  /*
   * Favourites are their own query, deliberately. The piece list above costs a
   * chain read; this one is an index hit on a table the user owns. Keeping them
   * apart is what lets a heart tap settle without re-reading the ledger.
   */
  const favouritesKey = createQueryKey('portfolio.getNftFavourites', args);
  const { data: favourites = [] } = useQuery({
    ...modelenceQuery<string[]>('portfolio.getNftFavourites', args),
    enabled: Boolean(collectionId),
  });
  const favouriteSet = new Set(favourites);

  const { mutate: toggleFavourite } = useMutation({
    ...modelenceMutation<{ favourite: boolean }>('portfolio.toggleNftFavourite'),
    /*
     * Optimistic, because a heart that waits for a round trip before filling
     * feels broken — this is the one interaction on the page where the user
     * already knows the answer before the server does. The previous list is
     * captured so a failed write puts it back rather than leaving a lie on
     * screen.
     */
    onMutate: async (vars: { collectionId: string; tokenId: string }) => {
      await queryClient.cancelQueries({ queryKey: favouritesKey });
      const previous = queryClient.getQueryData<string[]>(favouritesKey) ?? [];
      queryClient.setQueryData<string[]>(
        favouritesKey,
        previous.includes(vars.tokenId)
          ? previous.filter((id) => id !== vars.tokenId)
          : [...previous, vars.tokenId],
      );
      return { previous };
    },
    onError: (err: unknown, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(favouritesKey, context.previous);
      toast.error((err as Error).message || 'Could not save that');
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: favouritesKey }),
  });

  const onToggleFavourite = useCallback(
    (tokenId: string) => toggleFavourite({ collectionId, tokenId }),
    [toggleFavourite, collectionId],
  );

  const { mutate: findArt, isPending: isFindingArt } = useMutation({
    ...modelenceMutation<ArtResult>('portfolio.resolveNftPieceArtwork'),
    onSuccess: (result) => {
      invalidate();
      if (result.attempted === 0) {
        toast.success('Nothing left to look up');
      } else if (result.resolved > 0) {
        toast.success(
          `Found artwork for ${result.resolved} of ${result.attempted}` +
            (result.remaining > 0 ? ` — ${result.remaining} still to go` : ''),
        );
      } else {
        // Not framed as an error. Unpinned IPFS content is the normal outcome
        // for a lot of older NFTs, and each piece says so individually.
        toast.success('None of those could be found — each piece says why');
      }
    },
    onError: (err: unknown) => toast.error((err as Error).message || 'Could not look up artwork'),
  });

  return (
    <Page seo={{ title: data ? data.name : 'Collection' }}>
      <div className="flex flex-col gap-6">
        <Link
          to="/gallery"
          className="animate-fade-in flex w-fit items-center gap-1.5 text-sm text-mute transition-colors hover:text-gold"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          Back to gallery
        </Link>

        {error && (
          <div className="animate-fade-in rounded-lg border border-loss-deep bg-loss/10 px-4 py-3 text-sm text-loss">
            {(error as Error).message}
          </div>
        )}

        {isLoading && <Skeleton />}

        {data && (
          <>
            <Header data={data} />

            {/* Above the grid, never instead of it. The grid is the inventory —
                it answers "what do I hold" and has to stay complete. This is
                one piece of that inventory given room. */}
            {data.pieces.length > 0 && (
              <FeaturedPiece
                pieces={data.pieces}
                collectionName={data.name}
                favourites={favouriteSet}
                onToggleFavourite={onToggleFavourite}
              />
            )}

            <section className="animate-rise stagger-1 flex flex-col gap-4">
              <div className="flex flex-wrap items-baseline justify-between gap-3">
                <h2 className="text-base font-semibold text-bone">
                  {data.pieces.length} piece{data.pieces.length === 1 ? '' : 's'} held
                </h2>

                {/* Only XRPL ever has anything to resolve: an XPR piece arrives
                    from the indexer with its artwork already attached. */}
                {data.pendingArt > 0 && (
                  <Button
                    variant="outline"
                    size="sm"
                    loading={isFindingArt}
                    onClick={() => findArt({ collectionId })}
                    leftIcon={<ImageIcon className="size-3.5" />}
                  >
                    Find artwork ({data.pendingArt} left)
                  </Button>
                )}
                {/* XRPL only, because the resolver is: every other chain's pieces
                    arrive with whatever artwork exists already attached, so a retry
                    here would be a button that truthfully reports doing nothing. */}
                {data.chain === 'xrp' &&
                  data.pendingArt === 0 &&
                  data.pieces.some((piece) => piece.artError) && (
                    <Button
                      variant="outline"
                      size="sm"
                      loading={isFindingArt}
                      onClick={() => findArt({ collectionId, retryFailed: true })}
                      leftIcon={<ImageIcon className="size-3.5" />}
                    >
                      Try the missing artwork again
                    </Button>
                  )}
              </div>

              {data.pieces.length === 0 ? (
                <p className="rounded-xl border border-dashed border-line px-6 py-10 text-center text-sm text-mute">
                  The chain reports no pieces of this collection on{' '}
                  <span className="text-bone-dim">{data.walletLabel}</span> any more. It was
                  probably sold or transferred — the next wallet sync will drop the tile.
                </p>
              ) : (
                <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                  {data.pieces.map((piece, index) => (
                    <PieceTile
                      key={piece.tokenId}
                      piece={piece}
                      collectionName={data.name}
                      index={index}
                      favourite={favouriteSet.has(piece.tokenId)}
                    />
                  ))}
                </ul>
              )}

              <p className="text-xs leading-relaxed text-faint">
                Read from the chain just now, so this is what the wallet holds at this moment. Any
                price shown is per piece and applies to the whole collection — neither ledger quotes
                a price for an individual NFT, so nothing here is a valuation of one specific piece.
              </p>
            </section>
          </>
        )}
      </div>
    </Page>
  );
}

function Header({ data }: { data: NftCollectionPieces }) {
  const money = useMoney();
  const chain = WALLET_CHAIN_META[data.chain];

  return (
    <header className="animate-rise flex flex-col gap-4 rounded-xl border border-line bg-navy p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display truncate text-2xl font-semibold text-bone">{data.name}</h1>
            <span className="rounded-pill border border-line-bright/70 px-2 py-0.5 text-[10px] font-medium tracking-wide text-bone-dim">
              {chain.label}
            </span>
          </div>
          <p className="mt-1.5 text-sm text-mute">
            Held on <span className="text-bone-dim">{data.walletLabel}</span>
          </p>
          {/* The collection's on-chain identity, in full. It is the only handle
              that survives a rename, and people paste it into explorers. */}
          <p className="num mt-2 break-all text-[11px] text-faint">
            {data.issuer}
            {data.chain === 'xrp' && ` · taxon ${data.taxon}`}
          </p>
        </div>

        <div className="flex shrink-0 flex-col items-end gap-2">
          <span className="num text-xl text-bone-dim">
            {data.price === null ? '—' : money(data.price)}
          </span>
          <span className="text-[11px] text-faint">
            {data.priceSource === 'floor' && data.floor
              ? `floor on ${data.floor.source} · ${data.floor.native}`
              : data.priceSource === 'manual'
                ? data.floor
                  ? `your estimate · floor ${data.floor.native}`
                  : 'your estimate'
                : 'no price for this collection'}
          </span>
          <a
            href={data.collectionUrl}
            target="_blank"
            rel="noreferrer noopener"
            className="flex items-center gap-1.5 text-xs text-mute transition-colors hover:text-gold"
          >
            <ExternalLink className="size-3.5" aria-hidden="true" />
            View the collection
          </a>
        </div>
      </div>

      {/* Stated on the page, not just in a tooltip: this whole surface shows a
          per-collection number against individual pieces, and that gap is the
          thing most likely to mislead. */}
      <p className="rounded-lg border border-line/70 bg-navy-light/50 px-3 py-2 text-[11px] leading-relaxed text-faint">
        Informational only. A floor is the cheapest listing in the collection, not what any of these
        pieces is worth — rarity is ignored entirely. Nothing here counts toward net worth.
      </p>
    </header>
  );
}

function PieceTile({
  piece,
  collectionName,
  index,
  favourite,
}: {
  piece: NftPiece;
  collectionName: string;
  index: number;
  /** Read-only here. The heart is tapped on the stage above, not on 200 tiles. */
  favourite: boolean;
}) {
  const label = piece.name ?? (piece.serial === null ? collectionName : `#${piece.serial}`);

  return (
    <li
      className="animate-tile-in group relative overflow-hidden rounded-lg border border-line bg-navy-light transition-colors duration-200 hover:border-line-bright"
      style={{ animationDelay: `${Math.min(index, 11) * 45}ms` }}
    >
      <a
        href={piece.explorerUrl}
        target="_blank"
        rel="noreferrer noopener"
        className="block focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold"
      >
        {/* One collection can hold hundreds of pieces, all pinned to the same
            gateway, so the same viewport-gated loading and one-retry behaviour
            the grid uses applies here — seeded on the token id so each piece
            gets its own placeholder colour rather than a wall of identical
            squares. */}
        <div className="aspect-square overflow-hidden">
          <div className="size-full transition-transform duration-500 group-hover:scale-[1.04]">
            <NftImage
              url={piece.imageUrl}
              alt={label}
              seed={piece.tokenId.toLowerCase()}
              name={label}
            />
          </div>
        </div>

        {/* A mark, not a control. Tapping hearts is done on the stage above;
            here it only answers "which ones did I pick" while scrolling. */}
        {favourite && (
          <span className="animate-fade-in absolute left-2 top-2 rounded-pill bg-navy-deep/70 p-1.5 text-gold">
            <Heart className="size-3.5 fill-current" aria-label="Favourite" />
          </span>
        )}

        <div className="flex items-center justify-between gap-2 border-t border-line/70 px-2.5 py-2">
          <span className="truncate text-xs text-bone-dim">{label}</span>

          {!piece.imageUrl &&
            (piece.artError ? (
              <Hint label={piece.artError}>
                <span className="shrink-0 cursor-help text-mute">
                  <ImageOff className="size-3.5" aria-label="No artwork" />
                </span>
              </Hint>
            ) : (
              <Hint label="Artwork not looked up yet — use Find artwork.">
                <span className="shrink-0 cursor-help text-mute">
                  <Info className="size-3.5" aria-label="Not looked up" />
                </span>
              </Hint>
            ))}
        </div>
      </a>
    </li>
  );
}

/** Matches the gallery's helper: a tooltip with no chrome of its own. */
function Hint({ label, children }: { label: string; children: React.ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function Skeleton() {
  return (
    <div className="flex flex-col gap-6">
      <div className="animate-breathe h-40 rounded-xl border border-line bg-navy" />
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {Array.from({ length: 8 }).map((_, index) => (
          <li
            key={index}
            className="animate-breathe aspect-square rounded-lg border border-line bg-navy-light"
            style={{ animationDelay: `${index * 60}ms` }}
          />
        ))}
      </ul>
    </div>
  );
}
