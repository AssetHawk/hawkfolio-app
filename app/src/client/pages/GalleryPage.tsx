/**
 * The NFT gallery: holdings rendered as the artwork they actually are.
 *
 * The rest of the app turns NFTs into rows and rectangles like everything else,
 * which is right for aggregation and wrong for looking at. Here the picture is
 * the primary object and the numbers ride on top of it.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createQueryKey, modelenceMutation, modelenceQuery } from '@modelence/react-query';
import {
  BadgeCheck,
  ChevronRight,
  Eye,
  EyeOff,
  ExternalLink,
  ImageIcon,
  ImageOff,
  Info,
  Link2,
  RefreshCw,
  Tag,
  Wallet,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import Page from '@/client/components/Page';
import { FeaturedStage, type StageItem } from '@/client/components/nft/FeaturedStage';
import { NftImage } from '@/client/components/nft/NftImage';
import { AddHoldingDialog } from '@/client/components/portfolio/AddHoldingDialog';
import { Button } from '@/client/components/ui/Button';
import { Input } from '@/client/components/ui/Input';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/client/components/ui/Tooltip';
import { chainBadge, chainGroups, groupOf } from '@/client/lib/nftChainGroups';
import type { ChainFilter } from '@/client/lib/nftChainGroups';
import { deltaClass, formatPct, formatShare } from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import type { GalleryItem, NftGallery, SyncedNftSummary } from '@/shared/portfolio';

/**
 * Tiles rendered before the grid stops and waits to be scrolled to.
 *
 * The cost of a tile is not the DOM node, it is the image: full-resolution art
 * off a public IPFS gateway, 120 KB–800 KB each. Mounting all 45 at once means
 * 45 requests queued six-at-a-time behind one host, in DOM order rather than in
 * the order the reader is looking at. A page of 24 fills a 4-across grid well
 * past the fold on a desktop screen, so the first screen never waits on
 * anything below it.
 */
const PAGE_SIZE = 24;

interface ResolveResult {
  attempted: number;
  resolved: number;
  failed: number;
  remaining: number;
}

interface FloorResult {
  attempted: number;
  priced: number;
  unpriced: number;
  remaining: number;
}

export default function GalleryPage() {
  const queryClient = useQueryClient();
  /**
   * Hidden tiles are fetched either way and filtered here, so the toggle is
   * instant. There are tens of collections, not thousands — paying a round trip
   * to see something you already downloaded would be worse than the bytes.
   */
  const [showHidden, setShowHidden] = useState(false);
  const [chain, setChain] = useState<ChainFilter>('all');

  const { data, isLoading, error } = useQuery({
    ...modelenceQuery<NftGallery>('portfolio.getGallery', {}),
    refetchInterval: 120_000,
    /*
     * A background refetch must not blank the grid. Without this, arriving back
     * on the page shows a skeleton and then re-mounts every tile, which throws
     * away the images already loaded and starts the gateway queue again.
     */
    placeholderData: (previous) => previous,
    staleTime: 60_000,
  });

  const invalidate = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: createQueryKey('portfolio.getGallery', {}) });
  }, [queryClient]);

  const { mutate: refreshArt, isPending: isRefreshing } = useMutation({
    ...modelenceMutation<{ attempted: number; resolved: number; failed: number }>(
      'portfolio.refreshNftArt',
    ),
    onSuccess: (result) => {
      invalidate();
      if (result.attempted === 0) {
        toast.success('Nothing to look up');
      } else if (result.resolved > 0) {
        toast.success(
          `Found artwork for ${result.resolved} of ${result.attempted} ${
            result.attempted === 1 ? 'collection' : 'collections'
          }`,
        );
      } else {
        toast.error('No artwork came back — see the note on each tile');
      }
    },
    onError: (err) => toast.error((err as Error).message),
  });

  const { mutate: resolveSynced, isPending: isResolving } = useMutation({
    ...modelenceMutation<ResolveResult>('portfolio.resolveSyncedNftArt'),
    onSuccess: (result) => {
      invalidate();
      if (result.attempted === 0) {
        toast.success('Every synced collection has been looked up');
      } else if (result.resolved > 0) {
        toast.success(
          `Read ${result.resolved} of ${result.attempted}` +
            (result.remaining > 0 ? ` — ${result.remaining} still to go` : ''),
        );
      } else {
        toast.error('None of those could be read — each tile says why');
      }
    },
    onError: (err) => toast.error((err as Error).message),
  });

  const { mutate: checkFloors, isPending: isCheckingFloors } = useMutation({
    ...modelenceMutation<FloorResult>('portfolio.refreshNftFloorPrices'),
    onSuccess: (result) => {
      invalidate();
      if (result.attempted === 0) {
        toast.success('Every collection was checked recently');
      } else if (result.priced > 0) {
        toast.success(
          `Found a floor for ${result.priced} of ${result.attempted}` +
            (result.remaining > 0 ? ` — ${result.remaining} still to check` : ''),
        );
      } else {
        // Not an error: "nothing is listed" is a real, common answer, and each
        // tile already says so. Calling it a failure would be misleading.
        toast.success('None of those have anything listed for sale right now');
      }
    },
    onError: (err) => toast.error((err as Error).message),
  });

  const { mutate: hideWithoutArt, isPending: isHidingBatch } = useMutation({
    ...modelenceMutation<{ hidden: number }>('portfolio.hideSyncedNftsWithoutArt'),
    onSuccess: (result) => {
      invalidate();
      toast.success(
        result.hidden === 0
          ? 'Nothing to put away'
          : `Put away ${result.hidden} ${result.hidden === 1 ? 'collection' : 'collections'}`,
      );
    },
    onError: (err) => toast.error((err as Error).message),
  });

  const { mutate: showAllSynced, isPending: isShowingAll } = useMutation({
    ...modelenceMutation<{ shown: number }>('portfolio.showAllSyncedNfts'),
    onSuccess: (result) => {
      invalidate();
      toast.success(`Brought back ${result.shown}`);
    },
    onError: (err) => toast.error((err as Error).message),
  });

  const allItems = useMemo(() => data?.items ?? [], [data]);
  const synced = data?.synced;
  const hasManual = allItems.some((item) => item.source === 'manual');

  /**
   * Everything the grid could show, before the chain filter. Tabs count from
   * this, so a tab's number always matches what pressing it produces — counting
   * from `allItems` would advertise put-away collections the grid then omits.
   */
  const visible = useMemo(
    () => (showHidden ? allItems : allItems.filter((item) => !item.hidden)),
    [allItems, showHidden],
  );
  const groups = useMemo(() => chainGroups(visible), [visible]);

  /*
   * A filter can stop existing — the last XPR collection gets put away, or the
   * only chain left makes the bar collapse to one tab. Falling back to `all`
   * beats showing an empty grid under a tab that is no longer on screen.
   */
  const activeChain = groups.some((group) => group.key === chain)
    ? chain
    : (groups[0]?.key ?? 'all');

  const items = useMemo(
    () =>
      activeChain === 'all'
        ? visible
        : visible.filter((item) => groupOf(item) === activeChain),
    [visible, activeChain],
  );

  const { shown, sentinel, hasMore } = useIncrementalGrid(
    items,
    `${activeChain}:${showHidden}`,
  );

  /**
   * What the stage at the top rotates through.
   *
   * Built from `items`, so it obeys the chain filter and the put-away state —
   * a tile deliberately hidden must not come back as the centrepiece. It costs
   * no new query: every picture here was already in the gallery payload, which
   * is what makes a hero at the top of this page free.
   *
   * These are collections rather than individual pieces, because collections
   * are what the gallery holds. Listing the pieces inside 39 of them would be
   * 39 chain reads on page load; the collection page is where that already
   * happens, one at a time.
   */
  const featured = useMemo<StageItem[]>(
    () =>
      items.map((item) => ({
        id: item.id,
        imageUrl: item.art?.imageUrl ?? null,
        title: item.name,
        /* A count, never a value. A tile's figure is an estimate or a floor,
           and the disclaimer qualifying it lives further down the page — the
           hero would be quoting a number out of earshot of its caveat. */
        subtitle: item.quantity === 1 ? 'one piece held' : `${item.quantity} pieces held`,
        /* Only wallet-discovered groups have a page to open. A manual tile is
           a hand-typed row, and there is nothing on chain to list. */
        to: item.source === 'wallet' ? `/gallery/${item.id}` : undefined,
      })),
    [items],
  );

  return (
    <Page seo={{ title: 'Gallery' }}>
      <div className="flex flex-col gap-6">
        <div className="animate-rise flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-bone sm:text-[28px]">Gallery</h1>
            <p className="mt-1 max-w-xl text-sm text-mute">
              Your NFT collections as artwork rather than table rows, largest position first.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            {synced && synced.hidden > 0 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setShowHidden((open) => !open)}
                leftIcon={
                  showHidden ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />
                }
              >
                {showHidden ? 'Hide put-away' : `Show ${synced.hidden} put away`}
              </Button>
            )}
            {synced && synced.collections > 0 && (
              <Button
                variant="outline"
                size="sm"
                loading={isResolving}
                onClick={() => resolveSynced({ retryFailed: synced.pending === 0 })}
                leftIcon={<Link2 className="size-3.5" />}
              >
                {/* Names the exact work left, so a press has a predictable
                    result instead of being a shot in the dark. */}
                {synced.pending > 0
                  ? `Read metadata (${synced.pending} left)`
                  : synced.unresolved > 0
                    ? `Retry ${synced.unresolved} unread`
                    : synced.withoutArt > 0
                      ? `Retry ${synced.withoutArt} without artwork`
                      : 'Retry metadata'}
              </Button>
            )}
            {synced && synced.collections > 0 && (
              <Button
                variant="outline"
                size="sm"
                loading={isCheckingFloors}
                // Batched upstream — xrpl.to rate-limits, and a cold XRPL
                // collection costs two calls — so the label names what's left
                // rather than pretending one press does everything.
                onClick={() => checkFloors({ recheckAll: synced.floorPending === 0 })}
                leftIcon={<Tag className="size-3.5" />}
              >
                {synced.floorPending > 0
                  ? `Check floor prices (${synced.floorPending} left)`
                  : 'Recheck floor prices'}
              </Button>
            )}
            {hasManual && (
              <Button
                variant="outline"
                size="sm"
                loading={isRefreshing}
                onClick={() => refreshArt({})}
                leftIcon={<RefreshCw className="size-3.5" />}
              >
                Refresh artwork
              </Button>
            )}
          </div>
        </div>

        {error && (
          <div className="animate-fade-in rounded-lg border border-loss-deep bg-loss/10 px-4 py-3 text-sm text-loss">
            {(error as Error).message}
          </div>
        )}

        {isLoading && <GallerySkeleton />}

        {data && allItems.length === 0 && <EmptyGallery />}

        {data && allItems.length > 0 && (
          <>
            {/* The centrepiece, above everything except the page's own title.
                The grid below stays complete — this is one tile out of it,
                given room, not a replacement for the inventory. */}
            {featured.length > 0 && (
              <FeaturedStage heading="Featured collection" items={featured} />
            )}

            <Summary gallery={data} />
            {synced && synced.collections > 0 && (
              <SyncedNote
                synced={synced}
                onHideWithoutArt={() => hideWithoutArt({})}
                onShowAll={() => {
                  setShowHidden(false);
                  showAllSynced({});
                }}
                busy={isHidingBatch || isShowingAll}
              />
            )}
            {groups.length > 1 && (
              <ChainTabs groups={groups} active={activeChain} onChange={setChain} />
            )}

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4">
              {shown.map((item, index) => (
                <Tile key={item.id} item={item} index={index} onChanged={invalidate} />
              ))}
            </div>

            {/* Both the trigger for the next page and its own progress
                indicator: skeleton tiles standing where the real ones land, so
                the scroll position doesn't jump when they arrive. */}
            {hasMore && (
              <div ref={sentinel} className="flex flex-col gap-3">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4">
                  {Array.from({ length: Math.min(items.length - shown.length, 4) }).map(
                    (_, index) => (
                      <div
                        key={index}
                        className="animate-breathe aspect-square rounded-lg border border-line bg-navy-light"
                        style={{ animationDelay: `${index * 120}ms` }}
                      />
                    ),
                  )}
                </div>
                <p className="text-center text-xs text-faint">
                  {items.length - shown.length} more — keep scrolling
                </p>
              </div>
            )}

            {/* Only reachable when the chain filter is showing a chain that has
                nothing left in it. The chain-less empty case is below. */}
            {items.length === 0 && visible.length > 0 && (
              <p className="animate-fade-in rounded-lg border border-dashed border-line bg-navy/60 px-4 py-8 text-center text-sm text-mute">
                No collections on{' '}
                <span className="text-bone-dim">
                  {groups.find((group) => group.key === activeChain)?.label ?? 'this chain'}
                </span>
                .{' '}
                <button
                  type="button"
                  onClick={() => setChain('all')}
                  className="cursor-pointer text-gold underline-offset-2 hover:underline"
                >
                  Show every chain
                </button>
                .
              </p>
            )}

            {/* Everything visible is put away, so the grid above is empty and
                would otherwise read as "you own nothing". */}
            {visible.length === 0 && (
              <p className="animate-fade-in rounded-lg border border-dashed border-line bg-navy/60 px-4 py-8 text-center text-sm text-mute">
                Every collection is put away.{' '}
                <button
                  type="button"
                  onClick={() => setShowHidden(true)}
                  className="cursor-pointer text-gold underline-offset-2 hover:underline"
                >
                  Show them
                </button>
                .
              </p>
            )}
            {data.missingArt > 0 && <MissingArtNote count={data.missingArt} />}
          </>
        )}
      </div>
    </Page>
  );
}

/**
 * Grows the grid a page at a time as the reader reaches the bottom.
 *
 * Infinite scroll rather than numbered pages: a gallery is something you browse
 * down, and paging it would mean the reader has to decide to see the rest. The
 * data all arrives in one query — the server reads cached art only, so it is
 * fast — so this is purely about how many images are allowed to be in flight.
 *
 * Resets to the first page when `resetKey` changes — which is switching chain
 * tab or the hidden toggle, and nothing else. Landing three pages deep in a
 * freshly filtered list would put the reader in the middle of something they
 * have not seen the top of. Resetting on the array's *identity* instead would
 * be wrong: the two-minute background refetch hands back a new array of the
 * same collections, and snapping a deep scroll back to 24 tiles because prices
 * were re-read is not something the reader asked for.
 */
function useIncrementalGrid(items: GalleryItem[], resetKey: string) {
  const [limit, setLimit] = useState(PAGE_SIZE);
  const sentinel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setLimit(PAGE_SIZE);
  }, [resetKey]);

  const hasMore = items.length > limit;

  useEffect(() => {
    const node = sentinel.current;
    if (!node || !hasMore) return;

    if (typeof IntersectionObserver === 'undefined') {
      // No observer: show everything rather than trapping the reader at 24 with
      // no way to go further.
      setLimit(items.length);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setLimit((current) => current + PAGE_SIZE);
        }
      },
      // Fires a little before the sentinel is actually on screen, so a steady
      // scroll meets tiles that have already started loading.
      { rootMargin: '300px 0px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, items.length]);

  return { shown: items.slice(0, limit), sentinel, hasMore };
}

/**
 * Chain filter. Sticky, because it is the control you want after scrolling past
 * thirty tiles, and scrolling back to the top to change filter is the thing
 * that makes a long gallery feel like work.
 *
 * Rendered only when there is more than one group to choose between — see
 * `chainGroups`.
 */
function ChainTabs({
  groups,
  active,
  onChange,
}: {
  groups: ReturnType<typeof chainGroups>;
  active: ChainFilter;
  onChange: (key: ChainFilter) => void;
}) {
  return (
    <div
      // `top-14` clears the app header, which is `h-14` and sticky at `top-0`
      // (Page.tsx). The z-index sits above a tile's corner affordances (`z-30`,
      // and tiles come later in the DOM so they would otherwise win the tie) and
      // below the header's `z-40`. Overflow-x rather than wrapping, because a
      // wrapped filter bar changes height as you scroll a narrow screen.
      className="sticky top-14 z-[35] flex gap-1 overflow-x-auto rounded-lg border border-line bg-navy-light/95 p-1 backdrop-blur-md"
      role="group"
      aria-label="Filter by chain"
    >
      {groups.map((group) => {
        const isActive = group.key === active;
        return (
          <button
            key={group.key}
            type="button"
            onClick={() => onChange(group.key)}
            aria-pressed={isActive}
            className={`flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-xs transition-colors duration-200 ${
              isActive ? 'bg-navy-lift text-bone' : 'text-mute hover:text-bone-dim'
            }`}
          >
            {group.label}
            {/* Collections, matching what the grid shows one tile per. The piece
                count is a different number and putting both here would make the
                bar unreadable — the tiles carry pieces themselves. */}
            <span className={`num text-[11px] ${isActive ? 'text-mute' : 'text-faint'}`}>
              {group.collections}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function Summary({ gallery }: { gallery: NftGallery }) {
  const money = useMoney();
  const { synced } = gallery;
  return (
    <section className="animate-rise stagger-1 flex flex-wrap items-end justify-between gap-6 rounded-xl border border-line bg-navy p-5 sm:p-6">
      <div>
        <span className="text-xs font-medium text-faint">Collection value</span>
        <p className="num mt-1.5 text-3xl font-semibold leading-none text-bone sm:text-4xl">
          {money(gallery.totalValue, { compact: true })}
        </p>
        {/* Two totals would invite the reader to add them together, and they
            don't add: only this one is in net worth. */}
        {synced.value > 0 && (
          <p className="mt-2 text-xs text-faint">
            plus <span className="num text-mute">{money(synced.value, { compact: true })}</span>{' '}
            {/* Wording has to survive a mix: some tiles are the user's own
                number, some are a marketplace floor. "Estimated" would be
                wrong for the floors, "floor" wrong for the estimates. */}
            {synced.floored > 0 && synced.valued > 0
              ? ' across floors and your estimates, not counted in net worth'
              : synced.floored > 0
                ? ' in marketplace floors, not counted in net worth'
                : ' estimated on synced collections, not counted in net worth'}
          </p>
        )}
      </div>
      <dl className="flex flex-wrap gap-x-8 gap-y-3">
        <Stat label="Collections" value={String(gallery.items.length)} />
        <Stat label="Pieces" value={String(gallery.totalItems + synced.pieces)} />
        <Stat label="Of portfolio" value={formatShare(gallery.portfolioShare)} />
      </dl>
    </section>
  );
}

/**
 * The synced half needs explaining once, up front. Without this the reader is
 * left to guess why a wall of artwork shows no prices, and would reasonably
 * conclude the app is broken rather than that the data doesn't exist.
 */
function SyncedNote({
  synced,
  onHideWithoutArt,
  onShowAll,
  busy,
}: {
  synced: SyncedNftSummary;
  onHideWithoutArt: () => void;
  onShowAll: () => void;
  busy: boolean;
}) {
  return (
    <div
      className="animate-rise flex items-start gap-3 rounded-lg border border-line bg-navy-light px-4 py-3"
      style={{ animationDelay: '90ms' }}
    >
      <Wallet className="mt-0.5 size-4 shrink-0 text-class-nft" aria-hidden="true" />
      <div className="text-sm text-mute">
        <p>
          <span className="font-medium text-bone-dim">
            {synced.collections} collection{synced.collections === 1 ? '' : 's'} read off your
            wallets
          </span>{' '}
          ({synced.pieces} piece{synced.pieces === 1 ? '' : 's'}) across the XRP Ledger and XPR
          Network. Neither ledger publishes prices, so where a marketplace has something listed we
          show its <span className="text-bone-dim">floor</span> — the cheapest piece on offer. A
          floor ignores rarity and nobody has bid it, so it is not a valuation: it stays out of net
          worth, and your own estimate always wins over it. Hover a tile to set one.
        </p>
        {(synced.floored > 0 || synced.valued > 0) && (
          <p className="mt-1.5 text-xs text-faint">
            {synced.floored > 0 && (
              <>
                {synced.floored} priced from a marketplace floor
                {synced.valued > 0 ? ', ' : '. '}
              </>
            )}
            {synced.valued > 0 && <>{synced.valued} valued by you. </>}
            Neither counts toward net worth.
          </p>
        )}
        {(synced.pending > 0 || synced.unresolved > 0 || synced.withoutArt > 0) && (
          <p className="mt-1.5 text-xs text-faint">
            {synced.pending > 0 && <>{synced.pending} still to look up. </>}
            {/* Two different problems, and conflating them would overstate the
                bad one: a named collection with no picture still reads fine. */}
            {synced.withoutArt > 0 && (
              <>
                {synced.withoutArt} {synced.withoutArt === 1 ? 'collection is' : 'collections are'}{' '}
                named but can't show artwork — NFT pictures live off-chain on IPFS or Arweave, and
                these have stopped being hosted, so nothing can fetch them any more. They keep
                generated artwork.{' '}
                {/* The failure is permanent and outside anyone's control, so the
                    only useful action left is to stop looking at it. */}
                <InlineAction onClick={onHideWithoutArt} disabled={busy}>
                  Put {synced.withoutArt === 1 ? 'it' : 'them'} away
                </InlineAction>
                .{' '}
              </>
            )}
            {synced.unresolved > 0 && (
              <>{synced.unresolved} could not be identified at all, even from the NFT index.</>
            )}
          </p>
        )}
        {synced.hidden > 0 && (
          <p className="mt-1.5 text-xs text-faint">
            {synced.hidden} put away — still held and still counted above, just not shown.{' '}
            <InlineAction onClick={onShowAll} disabled={busy}>
              Bring {synced.hidden === 1 ? 'it' : 'them all'} back
            </InlineAction>
            .
          </p>
        )}
      </div>
    </div>
  );
}

/** Bare hostname for a link label, e.g. `xrpl.to`. Falsy input never throws. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'the explorer';
  }
}

/** A verb inside a sentence. Reads as prose, behaves as a button. */
function InlineAction({
  onClick,
  disabled,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="cursor-pointer text-gold underline-offset-2 transition-opacity hover:underline disabled:cursor-not-allowed disabled:opacity-50"
    >
      {children}
    </button>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-faint">{label}</dt>
      <dd className="num mt-0.5 text-bone-dim">{value}</dd>
    </div>
  );
}

/**
 * Tooltip shorthand. The base component is a compound (Root/Trigger/Content)
 * and the trigger needs a `render` element, which is four levels of JSX for one
 * hint icon — the tiles need four of them, so it's worth collapsing here.
 */
function Hint({ label, children }: { label: string; children: React.ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent className="max-w-[16rem]">{label}</TooltipContent>
    </Tooltip>
  );
}

function Tile({
  item,
  index,
  onChanged,
}: {
  item: GalleryItem;
  index: number;
  onChanged: () => void;
}) {
  const money = useMoney();
  const [pricing, setPricing] = useState(false);
  const art = item.art;
  /*
   * Whether this collection has a URL to try at all — which is a different
   * question from whether the picture arrived. Loading, retrying and falling
   * back are `NftImage`'s job now; this flag only decides whether the corner
   * says "never looked up" or "looked up and there is nothing there".
   */
  const hasArtUrl = Boolean(art?.imageUrl);
  const isSynced = item.source === 'wallet';
  /*
   * Only wallet-discovered groups of more than one open. A manual tile is a
   * hand-typed row with a quantity, not a set of distinct pieces — there is
   * nothing on the chain to list — and a single-piece group has nothing to
   * expand into.
   */
  const canOpen = isSynced && item.quantity > 1;

  const { mutate: setHidden, isPending: isHiding } = useMutation({
    ...modelenceMutation('portfolio.setSyncedNftHidden'),
    onSuccess: onChanged,
    onError: (err: unknown) => toast.error((err as Error).message || 'Could not save'),
  });

  return (
    <figure
      // A put-away tile only appears at all when "show hidden" is on, so it's
      // dimmed to stay visibly distinct from the collections you kept — and
      // lifts on hover so you can still see what you're bringing back.
      className={`animate-tile-in group relative aspect-square overflow-hidden rounded-lg border bg-navy-light transition-all duration-200 hover:border-line-bright ${
        item.hidden
          ? 'border-line/60 opacity-40 grayscale hover:opacity-100 hover:grayscale-0'
          : 'border-line'
      }`}
      style={{ animationDelay: `${Math.min(index, 11) * 45}ms` }}
    >
      {/* The zoom lives on the wrapper rather than inside `NftImage`, so the
          placeholder and the real picture scale as one thing and the component
          stays reusable somewhere that doesn't zoom. */}
      <div className="size-full transition-transform duration-500 group-hover:scale-[1.04]">
        <NftImage
          url={art?.imageUrl ?? null}
          alt={`${item.name} collection artwork`}
          seed={item.slug}
          name={item.name}
        />
      </div>

      {/* Which ledger this came from, always visible rather than hover-revealed.
          Collections arrive from two chains with two different notions of what a
          collection even is, and that is the thing that explains why a tile's
          neighbour behaves differently — so it can't be hidden behind an
          interaction. Hand-added tiles say so instead of naming a chain: an
          OpenSea slug does not record which chain it is on, and guessing would
          print a guess as a fact. Top-left because the corner affordances own
          top-right. */}
      <span className="pointer-events-none absolute left-2 top-2 z-20 rounded-pill border border-line-bright/70 bg-navy-deep/75 px-2 py-0.5 text-[10px] font-medium tracking-wide text-bone-dim backdrop-blur-sm">
        {chainBadge(item)}
      </span>

      {/* Opens the collection's own page. Only for a group of more than one:
          a single-piece tile *is* the piece, so a page listing "all pieces"
          would just be the same artwork again at a different size.

          An overlay rather than wrapping the figure, because the corner
          affordances and the caption's tooltip are interactive too and nesting
          buttons inside a link is invalid. The z-layers below keep those on top
          of this. */}
      {canOpen && (
        <Link
          to={`/gallery/${item.id}`}
          aria-label={`See all ${item.quantity} pieces of ${item.name}`}
          className="absolute inset-0 z-10 rounded-lg ring-inset ring-gold/0 transition-[box-shadow] duration-200 hover:ring-2 hover:ring-gold/60 focus-visible:ring-2 focus-visible:ring-gold"
        />
      )}

      {/* Scrim: the numbers have to stay legible over arbitrary artwork, so the
          text sits on its own gradient rather than trusting the image. */}
      <figcaption className="pointer-events-none absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-navy-deep via-navy-deep/85 to-transparent px-3 pb-2.5 pt-8">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-sm font-medium text-bone">{item.name}</span>
          {art?.verified && (
            <Hint label="Verified collection on OpenSea">
              {/* The caption is click-through so the tile's own link works
                  underneath it; anything that needs hover opts back in. */}
              <span className="pointer-events-auto inline-flex shrink-0 cursor-help">
                <BadgeCheck className="size-3.5 text-gold" aria-label="Verified" />
              </span>
            </Hint>
          )}
        </div>

        <div className="mt-1 flex items-baseline justify-between gap-2">
          <span className="num text-sm text-bone-dim">
            {item.value === null ? '—' : money(item.value, { compact: true })}
          </span>
          {/* The piece count doubles as the affordance for opening the group —
              it is the thing on the tile that says "there is more than one of
              these", so the arrow belongs on it rather than somewhere else. */}
          <span
            className={`num flex items-center gap-0.5 text-[11px] ${
              canOpen ? 'text-bone-dim' : 'text-mute'
            }`}
          >
            {item.quantity === 1 ? '1 piece' : `${item.quantity} pieces`}
            {canOpen && (
              <ChevronRight
                className="size-3 text-gold transition-transform duration-200 group-hover:translate-x-0.5"
                aria-hidden="true"
              />
            )}
          </span>
        </div>

        {item.gainPct !== null && (
          <span className={`num text-[11px] ${deltaClass(item.gain)}`}>
            {formatPct(item.gainPct, { signed: true })}
          </span>
        )}

        {/* Share of NFT value, as a hairline — the tiles are all the same size,
            so weight has to be encoded somewhere. Synced tiles have no share of
            net worth, so they show provenance in that space instead. */}
        {isSynced ? (
          // The one-liner has to fit a tile, but the distinction it compresses
          // — floor vs estimate vs never checked — is exactly the thing that
          // could mislead, so the full sentence is a hover away.
          <Hint label={item.priceNote ?? 'No price for this collection.'}>
            <p className="pointer-events-auto mt-1.5 cursor-help truncate text-[11px] text-faint">
              {/* Chain moved out to its own badge above; what's left is which
                  wallet it came from and what kind of number sits beside it. */}
              {item.wallet ? `${item.wallet.label} · ` : ''}
              {item.priceSource === 'floor' && item.floor
                ? `floor ${item.floor.native} on ${item.floor.source}`
                : item.priceSource === 'manual'
                  ? item.floor
                    ? `your estimate · floor ${item.floor.native}`
                    : 'your estimate'
                  : 'no price'}
            </p>
          </Hint>
        ) : (
          <div className="mt-2 h-0.5 w-full overflow-hidden rounded-pill bg-bone/10">
            <div
              className="animate-bar-grow h-full origin-left rounded-pill bg-gold"
              style={{ width: `${Math.max(item.share * 100, 1.5)}%` }}
            />
          </div>
        )}
      </figcaption>

      {/* Corner affordances, revealed on hover so they never fight the art. */}
      <div className="absolute right-2 top-2 z-30 flex gap-1.5 opacity-0 transition-opacity duration-200 group-hover:opacity-100 focus-within:opacity-100">
        {!hasArtUrl && art?.error && (
          <Hint label={art.error}>
            <span className="flex size-7 cursor-help items-center justify-center rounded-md border border-line-bright bg-navy-deep/80 text-mute backdrop-blur-sm">
              <ImageOff className="size-3.5" aria-label="No artwork" />
            </span>
          </Hint>
        )}
        {!hasArtUrl && !art?.error && (
          <Hint
            label={
              isSynced
                ? 'Artwork not read yet — use Read metadata.'
                : 'Artwork not looked up yet — use Refresh artwork.'
            }
          >
            <span className="flex size-7 cursor-help items-center justify-center rounded-md border border-line-bright bg-navy-deep/80 text-mute backdrop-blur-sm">
              <Info className="size-3.5" aria-label="Not looked up" />
            </span>
          </Hint>
        )}
        {isSynced && (
          <Hint label={item.price === null ? 'Set a value per piece' : 'Change value per piece'}>
            <button
              type="button"
              onClick={() => setPricing((open) => !open)}
              aria-label="Set value per piece"
              className="flex size-7 cursor-pointer items-center justify-center rounded-md border border-line-bright bg-navy-deep/80 text-bone-dim backdrop-blur-sm transition-colors hover:border-gold hover:text-gold"
            >
              <Tag className="size-3.5" />
            </button>
          </Hint>
        )}
        {/* Only synced tiles can be put away. A manual tile exists because the
            user typed it in, so the way to remove one is to delete the holding
            — offering two different disappearing acts would be confusing. */}
        {isSynced && (
          <Hint
            label={
              item.hidden
                ? 'Bring this collection back'
                : 'Put this collection away — nothing is deleted'
            }
          >
            <button
              type="button"
              onClick={() => setHidden({ id: item.id, hidden: !item.hidden })}
              disabled={isHiding}
              aria-label={item.hidden ? 'Bring this collection back' : 'Put this collection away'}
              className="flex size-7 cursor-pointer items-center justify-center rounded-md border border-line-bright bg-navy-deep/80 text-bone-dim backdrop-blur-sm transition-colors hover:border-gold hover:text-gold disabled:cursor-not-allowed disabled:opacity-50"
            >
              {item.hidden ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
            </button>
          </Hint>
        )}
        {/* The synced link target now depends on whether a floor lookup has
            resolved a collection page, so name the host rather than guessing a
            marketplace and being wrong half the time. */}
        {art?.externalUrl && (
          <Hint
            label={
              isSynced ? `View this collection on ${hostOf(art.externalUrl)}` : 'Open on OpenSea'
            }
          >
            <a
              href={art.externalUrl}
              target="_blank"
              rel="noreferrer noopener"
              className="flex size-7 items-center justify-center rounded-md border border-line-bright bg-navy-deep/80 text-bone-dim backdrop-blur-sm transition-colors hover:border-gold hover:text-gold"
            >
              <ExternalLink className="size-3.5" aria-label="View this NFT" />
            </a>
          </Hint>
        )}
      </div>

      {pricing && <ValueEditor item={item} onDone={onChanged} onClose={() => setPricing(false)} />}
    </figure>
  );
}

/**
 * Per-piece valuation for a synced collection, inline on the tile.
 *
 * Per *piece* rather than per collection because the piece count changes on
 * every sync — a per-collection total would silently become wrong the moment
 * another NFT from the same issuer arrived.
 */
function ValueEditor({
  item,
  onDone,
  onClose,
}: {
  item: GalleryItem;
  onDone: () => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(item.price === null ? '' : String(item.price));

  const { mutate: setValueMutation, isPending } = useMutation({
    ...modelenceMutation('portfolio.setSyncedNftValue'),
    onSuccess: () => {
      onDone();
      onClose();
    },
    onError: (err: unknown) => toast.error((err as Error).message || 'Could not save'),
  });

  const submit = useCallback(
    (event: React.FormEvent) => {
      event.preventDefault();
      const trimmed = value.trim();
      if (trimmed !== '' && !Number.isFinite(Number(trimmed))) {
        return toast.error('Enter a number, or leave it blank to clear');
      }
      setValueMutation({ id: item.id, unitValue: trimmed === '' ? null : Number(trimmed) });
    },
    [item.id, setValueMutation, value],
  );

  return (
    <form
      onSubmit={submit}
      // z-40: above the tile-wide link overlay, so a click in the editor never
      // navigates away mid-edit.
      className="animate-fade-in absolute inset-0 z-40 flex flex-col justify-center gap-2 bg-navy-deep/95 px-3 backdrop-blur-sm"
    >
      <label className="text-[11px] text-faint" htmlFor={`value-${item.id}`}>
        Value per piece (USD)
      </label>
      <Input
        id={`value-${item.id}`}
        className="num h-8 text-sm"
        inputMode="decimal"
        placeholder="0.00"
        autoFocus
        value={value}
        onChange={(event) => setValue(event.target.value)}
      />
      <div className="flex gap-1.5">
        <Button type="submit" size="sm" color="primary" loading={isPending} className="flex-1">
          Save
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </div>
      <p className="text-[11px] leading-tight text-faint">
        {item.quantity} piece{item.quantity === 1 ? '' : 's'} · stays out of net worth
      </p>
    </form>
  );
}

function MissingArtNote({ count }: { count: number }) {
  return (
    <p className="animate-fade-in flex items-start gap-2 rounded-lg border border-line bg-navy-light px-4 py-3 text-sm text-mute">
      <ImageOff className="mt-0.5 size-4 shrink-0 text-class-nft" aria-hidden="true" />
      <span>
        {count === 1 ? 'One collection has' : `${count} collections have`} no artwork yet. Artwork
        comes from OpenSea, which only answers without an API key when the collection is already in
        its public cache — so a retry often works. Add{' '}
        <code className="num rounded-sm bg-navy-lift px-1.5 py-0.5 text-xs text-bone">
          portfolio.openSeaApiKey
        </code>{' '}
        in your Modelence dashboard for lookups that always work.
      </span>
    </p>
  );
}

function EmptyGallery() {
  return (
    <section className="animate-rise flex flex-col items-center justify-center rounded-xl border border-dashed border-line bg-navy/60 px-6 py-16 text-center">
      <span className="flex size-12 items-center justify-center rounded-lg border border-gold-deep bg-gold/10 text-gold">
        <ImageIcon className="size-5" aria-hidden="true" />
      </span>
      <h2 className="mt-5 text-lg font-semibold text-bone">No collections yet</h2>
      <p className="mt-2 max-w-sm text-sm text-mute">
        Connect an XRP or XPR Network address on the wallets page and every NFT it holds shows up
        here automatically. Or add one by hand using its OpenSea collection slug — the last part of
        the collection's OpenSea URL, like{' '}
        <span className="num text-bone-dim">boredapeyachtclub</span> — and the artwork is pulled in
        for you.
      </p>
      <div className="mt-6">
        <AddHoldingDialog />
      </div>
    </section>
  );
}

function GallerySkeleton() {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4">
      {Array.from({ length: 8 }).map((_, index) => (
        <div
          key={index}
          className="aspect-square animate-pulse rounded-lg border border-line bg-navy"
          style={{ animationDelay: `${index * 60}ms` }}
        />
      ))}
    </div>
  );
}
