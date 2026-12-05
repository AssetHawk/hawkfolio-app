/**
 * One asset, however many places it is held.
 *
 * The holdings table is a list of *positions*: 300 FLR sitting in a wallet,
 * 50,000 FLR bonded to a validator, 150,000 FLR posted as FAsset collateral,
 * and the same again for a second wallet. Every one of those is a true row and
 * none of them is the answer to "how much FLR do I have". Six rows for one coin
 * is also simply hard to read.
 *
 * So the overview groups, and the asset page un-groups. Both come from the same
 * `groupHoldings()` call over the same `getPortfolio` payload, which is the
 * point: the breakdown cannot disagree with the total it is a breakdown of,
 * because the total is computed from the breakdown.
 *
 * **Nothing is merged in the database.** `dbHoldings` keeps one row per
 * position, the sync still owns the rows it owns, and edits still apply to a
 * single position. This is a presentation layer over an unchanged data model —
 * which is what makes it safe. The long-standing rule that a synced row is
 * never *stored* merged with a manual one is intact; they are only added
 * together for display, and the detail page shows both separately.
 */

import type { AssetClass, PriceSource, PricedHolding } from './portfolio';

export interface AssetGroup {
  /** Stable and URL-safe. Identifies the asset across every source. */
  key: string;
  assetClass: AssetClass;
  symbol: string;
  /** The asset's own name, never a position description. See `groupName`. */
  name: string;
  logoUrl: string | null;
  /** Total held everywhere, priced or not. */
  quantity: number;
  /** The part of `quantity` that has a price behind it. */
  pricedQuantity: number;
  /** `quantity - pricedQuantity`. Non-zero means `value` understates the truth. */
  unpricedQuantity: number;
  /**
   * Blended unit price = `value / pricedQuantity`.
   *
   * Derived rather than copied off a row, because a group can legitimately mix
   * a live-fed position with a hand-priced one. Dividing the money by the coins
   * is the only figure that is true of the whole group.
   */
  price: number | null;
  priceSource: PriceSource;
  /** Why part of this asset has no price. Null when everything is priced. */
  priceNote: string | null;
  value: number | null;
  /**
   * Cost basis of the positions that have **both** a cost and a value.
   *
   * Partial by design: mixing in a position with a value but no recorded cost
   * would count its gain as pure profit and overstate the group.
   */
  cost: number | null;
  gain: number | null;
  gainPct: number | null;
  /** Value-weighted across the positions whose move is known. */
  change24hPct: number | null;
  /** The positions themselves, largest first. This is the breakdown. */
  sources: PricedHolding[];
}

/**
 * Asset identity: class + ticker, and nothing else.
 *
 * Class is in the key so a crypto token and an equity sharing a ticker stay
 * apart. Contract address deliberately is **not**: on Flare the same FLR is
 * held natively, inside a staking mirror, inside a collateral pool and inside
 * an RNat account — four different contracts, one asset, and keying on the
 * contract would reproduce exactly the fragmentation this exists to remove.
 * Genuinely different tokens carry different tickers (FLR vs WFLR, XRP vs
 * FXRP) and stay in separate groups on that basis.
 */
export function assetGroupKey(assetClass: AssetClass, symbol: string): string {
  return `${assetClass}-${symbol.toLowerCase()}`;
}

/**
 * The best name for the asset among its positions.
 *
 * Position names describe *where* the coins are ("FLR staked with validators",
 * "FXRP fees earned in FAsset pools"), and one of those as the group's name
 * would label the whole holding after one slice of it. Names that restate the
 * ticker are no better. So: prefer a name that neither equals the symbol nor
 * merely prefixes it, take the shortest such name, and fall back to the symbol
 * when every candidate is a position description.
 *
 * FLR → "Flare", ETH → "Ethereum", USDC → "USD Coin", FXRP → "FXRP".
 */
function groupName(symbol: string, names: string[]): string {
  const prefix = `${symbol} `;
  const candidates = names
    .map((name) => name.trim())
    .filter((name) => {
      const upper = name.toUpperCase();
      return name !== '' && upper !== symbol && !upper.startsWith(prefix);
    })
    .sort((a, b) => a.length - b.length || a.localeCompare(b));

  return candidates[0] ?? symbol;
}

function round(value: number, dp = 2) {
  const factor = 10 ** dp;
  return Math.round(value * factor) / factor;
}

/**
 * Collapse positions into one entry per asset.
 *
 * Ordered by value, biggest first, with unpriced assets last — an overview
 * sorted by when a row happened to be created is the other half of why the old
 * table was hard to read.
 */
export function groupHoldings(holdings: PricedHolding[]): AssetGroup[] {
  const buckets = new Map<string, PricedHolding[]>();

  for (const holding of holdings) {
    const key = assetGroupKey(holding.assetClass, holding.symbol);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(holding);
    else buckets.set(key, [holding]);
  }

  const groups = [...buckets].map(([key, rows]) => {
    const symbol = rows[0].symbol;

    const quantity = rows.reduce((sum, row) => sum + row.quantity, 0);
    const pricedRows = rows.filter((row) => row.value !== null);
    const pricedQuantity = pricedRows.reduce((sum, row) => sum + row.quantity, 0);
    const value = pricedRows.length ? pricedRows.reduce((sum, row) => sum + (row.value ?? 0), 0) : null;

    // Both sides of the gain come from the same subset of rows, so the
    // percentage is a percentage of the basis it was actually measured against.
    const withBasis = rows.filter((row) => row.value !== null && row.cost !== null);
    const cost = withBasis.length ? withBasis.reduce((sum, row) => sum + (row.cost ?? 0), 0) : null;
    const gain = withBasis.length
      ? withBasis.reduce((sum, row) => sum + ((row.value ?? 0) - (row.cost ?? 0)), 0)
      : null;

    // Weighted by value, not averaged across rows: a 0.3% move on $150k and a
    // -4% move on $12 are not two data points of equal standing.
    let movedValue = 0;
    let previousValue = 0;
    for (const row of rows) {
      if (row.value === null || row.change24hPct === null) continue;
      movedValue += row.value;
      previousValue += row.value / (1 + row.change24hPct / 100);
    }

    const unpriced = rows.find((row) => row.value === null);

    return {
      key,
      assetClass: rows[0].assetClass,
      symbol,
      name: groupName(symbol, rows.map((row) => row.name)),
      logoUrl: rows.find((row) => row.logoUrl)?.logoUrl ?? null,
      quantity,
      pricedQuantity,
      unpricedQuantity: quantity - pricedQuantity,
      price: value !== null && pricedQuantity > 0 ? value / pricedQuantity : null,
      priceSource: (pricedRows.some((row) => row.priceSource === 'live')
        ? 'live'
        : pricedRows.length
          ? 'manual'
          : 'unavailable') as PriceSource,
      priceNote: unpriced?.priceNote ?? null,
      value: value === null ? null : round(value),
      cost: cost === null ? null : round(cost),
      gain: gain === null ? null : round(gain),
      gainPct: gain !== null && cost ? round((gain / cost) * 100) : null,
      change24hPct: previousValue > 0 ? round(((movedValue - previousValue) / previousValue) * 100) : null,
      // Largest position first, so the breakdown opens on the part that matters.
      sources: [...rows].sort((a, b) => (b.value ?? -1) - (a.value ?? -1) || b.quantity - a.quantity),
    } satisfies AssetGroup;
  });

  return groups.sort((a, b) => (b.value ?? -1) - (a.value ?? -1) || a.symbol.localeCompare(b.symbol));
}

/**
 * Filter the overview list by ticker or asset name.
 *
 * Lives here rather than in the page so it is covered by the same tests as the
 * grouping it filters, and so the asset page can reuse it later.
 *
 * Matches are re-ranked rather than left in value order, because value order
 * answers the wrong question once someone has typed. Searching "eth" with a
 * large WETH position and a small ETH one should not bury ETH: an exact ticker
 * is almost always the thing being looked for, a ticker the query starts is the
 * next best guess, and everything else — including name-only hits like "Flare"
 * finding FLR — keeps its place in the value ordering behind them.
 */
export function filterAssetGroups(groups: AssetGroup[], rawQuery: string): AssetGroup[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return groups;

  const ranked: Array<{ group: AssetGroup; rank: number }> = [];

  for (const group of groups) {
    const symbol = group.symbol.toLowerCase();
    const name = group.name.toLowerCase();

    const rank = symbol === query ? 0 : symbol.startsWith(query) ? 1 : symbol.includes(query) || name.includes(query) ? 2 : -1;

    if (rank >= 0) ranked.push({ group, rank });
  }

  // A stable sort keeps the incoming value ordering inside each rank, so the
  // list only ever reorders for a reason the user can see.
  return ranked.sort((a, b) => a.rank - b.rank).map((entry) => entry.group);
}

/**
 * A holding worth less than this is dust and doesn't get a line by default.
 *
 * A dollar rather than a cent or ten: below a dollar a row can't move the
 * total by an amount anyone would notice, and the airdropped fractions,
 * abandoned test tokens and swap remainders that accumulate in a real wallet
 * all land under it. Ten dollars would start hiding positions someone might
 * actually sell.
 */
export const DUST_THRESHOLD_USD = 1;

/**
 * Split the list into what to show and what to put away.
 *
 * Three rules, all deliberate:
 *
 * - **Unpriced assets are never dust.** `value === null` means "we don't know",
 *   not "it's worth nothing", and folding the two together would quietly hide
 *   the exact rows the unpriced warning exists to draw attention to. A feed
 *   outage must not look like a tidier portfolio.
 * - **Totals are untouched.** This is a display filter and nothing else.
 *   Net worth, cost basis, the allocation ring and the snapshot history all
 *   still count every dollar — same invariant the NFT tiles hold to. A
 *   threshold that silently changed what the portfolio is reported to be worth
 *   would be a bug wearing a feature's clothes.
 * - **Order is preserved**, because both halves come out of the same
 *   value-sorted input and neither is re-sorted.
 */
export function partitionDust(
  groups: AssetGroup[],
  threshold: number = DUST_THRESHOLD_USD
): { shown: AssetGroup[]; dust: AssetGroup[] } {
  const shown: AssetGroup[] = [];
  const dust: AssetGroup[] = [];

  for (const group of groups) {
    if (group.value !== null && group.value < threshold) dust.push(group);
    else shown.push(group);
  }

  return { shown, dust };
}

/** Share of an asset's total quantity sitting in one position, 0–1. */
export function sourceShare(group: AssetGroup, holding: PricedHolding): number {
  return group.quantity > 0 ? holding.quantity / group.quantity : 0;
}
