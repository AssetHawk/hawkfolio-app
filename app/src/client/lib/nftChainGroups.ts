/**
 * Splits the gallery by where each collection came from.
 *
 * Derived from the items in hand rather than declared from a list of chains,
 * which is the only version that stays honest. NFT reading in this app is
 * XLS-20 on the XRP Ledger and AtomicAssets on XPR Network — those are the two
 * chains a wallet sync can discover NFTs on, so a tab bar offering Polygon or
 * Base would be a row of permanently-empty filters that implies coverage the
 * app does not have. When NFT reading reaches another chain, its tab appears
 * here on its own, because it appears in the data.
 *
 * Hand-added collections get their own group instead of being filed under a
 * chain. A manual tile is an OpenSea collection slug and a quantity typed by
 * the user; OpenSea spans many chains and the slug does not say which, so
 * calling it "Ethereum" would be a guess printed as a fact.
 */

import { WALLET_CHAIN_META } from '@/shared/portfolio';
import type { GalleryItem, WalletChain } from '@/shared/portfolio';

/** A group a tile can actually belong to: a chain, or the hand-added pile. */
export type ChainGroupKey = 'manual' | WalletChain;

/** Those, plus the unfiltered view. `all` is a filter, never a tile's group. */
export type ChainFilter = 'all' | ChainGroupKey;

export interface ChainGroup {
  key: ChainFilter;
  label: string;
  /** Tiles in this group — collections, not individual pieces. */
  collections: number;
  /** Individual NFTs across those collections. */
  pieces: number;
}

/** The group one tile belongs to. */
export function groupOf(item: GalleryItem): ChainGroupKey {
  return item.wallet ? item.wallet.chain : 'manual';
}

/**
 * Tabs for the chains actually represented, biggest first.
 *
 * Counts come from the items passed in, so they agree with what the grid will
 * show — a tab reading "12" that filters down to 4 because some were put away
 * would be worse than no count at all. `all` is included only when there is
 * more than one group: a single-chain gallery does not need a filter for the
 * one thing it holds, and offering one would suggest something is missing.
 */
export function chainGroups(items: GalleryItem[]): ChainGroup[] {
  const counts = new Map<ChainGroupKey, { collections: number; pieces: number }>();

  for (const item of items) {
    const key = groupOf(item);
    const entry = counts.get(key) ?? { collections: 0, pieces: 0 };
    entry.collections += 1;
    entry.pieces += item.quantity;
    counts.set(key, entry);
  }

  const groups: ChainGroup[] = [...counts.entries()]
    .map(([key, entry]) => ({
      key,
      label: key === 'manual' ? 'Added by hand' : WALLET_CHAIN_META[key].label,
      ...entry,
    }))
    // Pieces descending, because that is the order of interest, then label so
    // the bar never reshuffles between two equally-sized chains.
    .sort((a, b) => b.pieces - a.pieces || a.label.localeCompare(b.label));

  // Hand-added last regardless of size: it is the group that is not a chain,
  // and mixing it into the chain ordering makes the bar harder to read.
  groups.sort((a, b) => Number(a.key === 'manual') - Number(b.key === 'manual'));

  if (groups.length < 2) return groups;

  const total = groups.reduce(
    (sum, group) => ({
      collections: sum.collections + group.collections,
      pieces: sum.pieces + group.pieces,
    }),
    { collections: 0, pieces: 0 },
  );

  return [{ key: 'all' as const, label: 'All chains', ...total }, ...groups];
}

/** Short badge text for a tile. Falls back to the group label. */
export function chainBadge(item: GalleryItem): string {
  return item.wallet ? WALLET_CHAIN_META[item.wallet.chain].label : 'Added by hand';
}
