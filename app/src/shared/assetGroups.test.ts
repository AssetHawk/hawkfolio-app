import { describe, expect, it } from 'vitest';
import {
  assetGroupKey,
  filterAssetGroups,
  groupHoldings,
  partitionDust,
  sourceShare,
} from './assetGroups';
import type { AssetClass, PricedHolding } from './portfolio';

/**
 * Rows are built from realistic shapes — several FLR positions
 * across two wallets, FXRP split between loose balance, vaults and pool fees —
 * because that portfolio is what exposed the problem this module solves.
 */
function row(over: Partial<PricedHolding> & { symbol: string; quantity: number }): PricedHolding {
  const price = over.price ?? null;
  const quantity = over.quantity;
  return {
    id: over.id ?? `${over.symbol}-${quantity}`,
    assetClass: (over.assetClass ?? 'crypto') as AssetClass,
    symbol: over.symbol,
    name: over.name ?? over.symbol,
    quantity,
    unitCost: over.unitCost ?? null,
    price,
    priceSource: over.priceSource ?? (price === null ? 'unavailable' : 'live'),
    priceNote: over.priceNote ?? null,
    valuedAt: over.valuedAt ?? null,
    deathBenefit: over.deathBenefit ?? null,
    value: 'value' in over ? (over.value ?? null) : price === null ? null : price * quantity,
    cost: 'cost' in over ? (over.cost ?? null) : over.unitCost != null ? over.unitCost * quantity : null,
    gain: over.gain ?? null,
    gainPct: over.gainPct ?? null,
    change24hPct: over.change24hPct ?? null,
    origin: over.origin ?? 'wallet',
    walletId: over.walletId ?? null,
    walletLabel: over.walletLabel ?? null,
    exchangeId: over.exchangeId ?? null,
    exchangeLabel: over.exchangeLabel ?? null,
    logoUrl: over.logoUrl ?? null,
    createdAt: over.createdAt ?? '2026-01-01T00:00:00.000Z',
  };
}

const FLR_POSITIONS = [
  row({ symbol: 'FLR', name: 'Flare', quantity: 300, price: 0.02, walletLabel: 'Main' }),
  row({ symbol: 'FLR', name: 'Flare', quantity: 100, price: 0.02, walletLabel: 'Second' }),
  row({ symbol: 'FLR', name: 'FLR staked with validators', quantity: 50_000, price: 0.02 }),
  row({ symbol: 'FLR', name: 'FLR rewards held in RNat', quantity: 1_500, price: 0.02 }),
  row({ symbol: 'FLR', name: 'FLR in FAsset collateral pools', quantity: 150_000, price: 0.02 }),
];

describe('assetGroupKey', () => {
  it('is case-insensitive on the ticker', () => {
    expect(assetGroupKey('crypto', 'FLR')).toBe(assetGroupKey('crypto', 'flr'));
  });

  it('keeps a token and an equity with the same ticker apart', () => {
    expect(assetGroupKey('crypto', 'BITQ')).not.toBe(assetGroupKey('stock', 'BITQ'));
  });

  it('survives a ticker with a dot in it', () => {
    // BRK.B is a real holding shape; the key ends up in a URL path segment.
    expect(assetGroupKey('stock', 'BRK.B')).toBe('stock-brk.b');
  });
});

describe('groupHoldings', () => {
  it('collapses six FLR positions into one row', () => {
    const groups = groupHoldings(FLR_POSITIONS);
    expect(groups).toHaveLength(1);
    expect(groups[0].sources).toHaveLength(5);
  });

  it('totals the quantity across wallets and DeFi positions', () => {
    const [flr] = groupHoldings(FLR_POSITIONS);
    // The whole point of the feature: this is the number the old table never showed.
    expect(flr.quantity).toBeCloseTo(201_900, 6);
  });

  it('makes the breakdown sum to the total it breaks down', () => {
    const [flr] = groupHoldings(FLR_POSITIONS);
    const fromSources = flr.sources.reduce((sum, source) => sum + source.quantity, 0);
    expect(fromSources).toBeCloseTo(flr.quantity, 9);
    const valueFromSources = flr.sources.reduce((sum, source) => sum + (source.value ?? 0), 0);
    expect(valueFromSources).toBeCloseTo(flr.value ?? 0, 2);
  });

  it('names the group after the asset, not after one of its positions', () => {
    expect(groupHoldings(FLR_POSITIONS)[0].name).toBe('Flare');
  });

  it('prefers a real name over a row that just restates the ticker', () => {
    const groups = groupHoldings([
      row({ symbol: 'ETH', name: 'ETH', quantity: 1, price: 3000 }),
      row({ symbol: 'ETH', name: 'Ethereum', quantity: 2, price: 3000 }),
    ]);
    expect(groups[0].name).toBe('Ethereum');
  });

  it('falls back to the ticker when every name describes a position', () => {
    // FXRP's three rows are "FXRP", "FXRP deposited in vaults" and "FXRP fees
    // earned in FAsset pools" — none of them is the asset's name.
    const groups = groupHoldings([
      row({ symbol: 'FXRP', name: 'FXRP', quantity: 0.2, price: 2 }),
      row({ symbol: 'FXRP', name: 'FXRP deposited in vaults', quantity: 1_500, price: 2 }),
      row({ symbol: 'FXRP', name: 'FXRP fees earned in FAsset pools', quantity: 4.5, price: 2 }),
    ]);
    expect(groups[0].name).toBe('FXRP');
  });

  it('keeps different tickers in different groups', () => {
    // FLR and WFLR are one economic exposure but two tokens; XRP and FXRP the
    // same. Merging them would be a judgement the tracker is not entitled to make.
    const groups = groupHoldings([
      row({ symbol: 'FLR', quantity: 1, price: 0.02 }),
      row({ symbol: 'WFLR', quantity: 1, price: 0.02 }),
    ]);
    expect(groups.map((group) => group.symbol).sort()).toEqual(['FLR', 'WFLR']);
  });

  it('keeps a crypto token apart from an equity with the same ticker', () => {
    const groups = groupHoldings([
      row({ symbol: 'BITQ', assetClass: 'crypto', quantity: 1, price: 10 }),
      row({ symbol: 'BITQ', assetClass: 'stock', quantity: 2, price: 10 }),
    ]);
    expect(groups).toHaveLength(2);
  });

  it('merges a hand-entered position with a synced one', () => {
    // Storage still keeps these apart — see the module docblock. Display adds
    // them, and the detail page shows which is which.
    const groups = groupHoldings([
      row({ symbol: 'BTC', quantity: 0.5, price: 60_000, origin: 'wallet', walletLabel: 'Cold' }),
      row({ symbol: 'BTC', quantity: 0.25, price: 60_000, origin: 'manual' }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0].quantity).toBe(0.75);
    expect(groups[0].sources.map((source) => source.origin)).toEqual(['wallet', 'manual']);
  });

  it('orders assets by value, biggest first', () => {
    const groups = groupHoldings([
      row({ symbol: 'SUI', quantity: 52, price: 1 }),
      row({ symbol: 'BTC', quantity: 1, price: 60_000 }),
      row({ symbol: 'GRT', quantity: 7, price: 0.1 }),
    ]);
    expect(groups.map((group) => group.symbol)).toEqual(['BTC', 'SUI', 'GRT']);
  });

  it('sinks unpriced assets below priced ones', () => {
    const groups = groupHoldings([
      row({ symbol: 'XPR', quantity: 1000, price: null }),
      row({ symbol: 'GRT', quantity: 7, price: 0.1 }),
    ]);
    expect(groups.map((group) => group.symbol)).toEqual(['GRT', 'XPR']);
  });

  it('orders the breakdown by value, biggest position first', () => {
    const [flr] = groupHoldings(FLR_POSITIONS);
    expect(flr.sources[0].name).toBe('FLR in FAsset collateral pools');
    expect(flr.sources.at(-1)?.name).toBe('Flare');
  });

  it('blends the unit price out of value over quantity', () => {
    const groups = groupHoldings([
      row({ symbol: 'SOL', quantity: 10, price: 100, priceSource: 'live' }),
      row({ symbol: 'SOL', quantity: 10, price: 200, priceSource: 'manual' }),
    ]);
    // Not "the first row's price" and not "the mean of 100 and 200" when the
    // sizes differ — money divided by coins.
    expect(groups[0].price).toBe(150);
    expect(groups[0].value).toBe(3000);
  });

  it('reports partial pricing instead of quietly shrinking the balance', () => {
    const groups = groupHoldings([
      row({ symbol: 'FLR', quantity: 100, price: 0.02 }),
      row({ symbol: 'FLR', quantity: 400, price: null, priceNote: 'Crypto feed unavailable' }),
    ]);
    const [flr] = groups;
    expect(flr.quantity).toBe(500);
    expect(flr.pricedQuantity).toBe(100);
    expect(flr.unpricedQuantity).toBe(400);
    expect(flr.value).toBe(2);
    // The blended price is the price of what could be priced, not value/500.
    expect(flr.price).toBe(0.02);
    expect(flr.priceNote).toBe('Crypto feed unavailable');
  });

  it('leaves value null when nothing in the group is priced', () => {
    const [xpr] = groupHoldings([row({ symbol: 'XPR', quantity: 1000, price: null })]);
    expect(xpr.value).toBeNull();
    expect(xpr.price).toBeNull();
    expect(xpr.priceSource).toBe('unavailable');
  });

  it('calls the group live when any position is live-priced', () => {
    const groups = groupHoldings([
      row({ symbol: 'SOL', quantity: 1, price: 100, priceSource: 'manual' }),
      row({ symbol: 'SOL', quantity: 1, price: 100, priceSource: 'live' }),
    ]);
    expect(groups[0].priceSource).toBe('live');
  });

  it('measures gain only against positions that recorded a cost', () => {
    const groups = groupHoldings([
      row({ symbol: 'BTC', quantity: 1, price: 100, unitCost: 60 }),
      row({ symbol: 'BTC', quantity: 1, price: 100 }),
    ]);
    // Not 200 - 60. The second position's whole value would count as profit.
    expect(groups[0].cost).toBe(60);
    expect(groups[0].gain).toBe(40);
    expect(groups[0].gainPct).toBeCloseTo(66.67, 2);
  });

  it('weights the 24h move by value, not by row count', () => {
    const groups = groupHoldings([
      row({ symbol: 'FLR', quantity: 1_000_000, price: 0.02, change24hPct: 1 }),
      row({ symbol: 'FLR', quantity: 1, price: 0.02, change24hPct: -50 }),
    ]);
    // A -50% move on 2 cents must not drag a $20,000 position's +1% to -24.5%.
    expect(groups[0].change24hPct).toBeCloseTo(1, 1);
  });

  it('leaves the 24h move null when no position knows its move', () => {
    const [group] = groupHoldings([row({ symbol: 'XPR', quantity: 1000, price: 0.001 })]);
    expect(group.change24hPct).toBeNull();
  });

  it('returns nothing for an empty portfolio', () => {
    expect(groupHoldings([])).toEqual([]);
  });
});

describe('filterAssetGroups', () => {
  /*
   * WETH is deliberately worth far more than ETH here: that ordering is what
   * makes the ranking observable, since value order alone would hide ETH.
   */
  const groups = groupHoldings([
    row({ symbol: 'WETH', name: 'Wrapped Ether', quantity: 100, price: 3_000 }),
    row({ symbol: 'ETH', name: 'Ethereum', quantity: 1, price: 3_000 }),
    row({ symbol: 'FLR', name: 'Flare', quantity: 1_000, price: 0.02 }),
    row({ symbol: 'BTC', name: 'Bitcoin', quantity: 0.5, price: 60_000 }),
  ]);

  it('returns everything for an empty query', () => {
    expect(filterAssetGroups(groups, '')).toHaveLength(4);
    expect(filterAssetGroups(groups, '   ')).toHaveLength(4);
  });

  it('puts an exact ticker first even when another match is worth more', () => {
    const [first, second] = filterAssetGroups(groups, 'eth');
    expect(first.symbol).toBe('ETH');
    expect(second.symbol).toBe('WETH');
  });

  it('matches on the asset name, not just the ticker', () => {
    expect(filterAssetGroups(groups, 'flare').map((g) => g.symbol)).toEqual(['FLR']);
  });

  it('ignores case and surrounding whitespace', () => {
    expect(filterAssetGroups(groups, '  BtC ').map((g) => g.symbol)).toEqual(['BTC']);
  });

  it('preserves value order among equally-ranked matches', () => {
    // Both are name-only matches, so neither outranks the other and the
    // incoming (value-descending) order has to survive.
    const byName = filterAssetGroups(groups, 'r');
    const values = byName.map((g) => g.value ?? 0);
    expect([...values].sort((a, b) => b - a)).toEqual(values);
  });

  it('returns nothing when there is no match', () => {
    expect(filterAssetGroups(groups, 'doge')).toEqual([]);
  });
});

describe('partitionDust', () => {
  const groups = groupHoldings([
    row({ symbol: 'BTC', name: 'Bitcoin', quantity: 0.5, price: 60_000 }),
    // Exactly a dollar — the boundary is inclusive on the "keep it" side.
    row({ symbol: 'EDGE', quantity: 1, price: 1 }),
    row({ symbol: 'CENT', quantity: 1, price: 0.99 }),
    row({ symbol: 'DUST', quantity: 1_000, price: 0.000_02 }),
    // A genuine zero is still a number, so it is still dust.
    row({ symbol: 'ZERO', quantity: 0, price: 5 }),
    row({ symbol: 'NOFEED', quantity: 12, price: null }),
  ]);

  it('puts anything under a dollar away and keeps the rest', () => {
    const { shown, dust } = partitionDust(groups);
    expect(shown.map((g) => g.symbol)).toEqual(['BTC', 'EDGE', 'NOFEED']);
    expect(dust.map((g) => g.symbol).sort()).toEqual(['CENT', 'DUST', 'ZERO']);
  });

  it('never treats an unpriced asset as dust', () => {
    // The whole point: "we could not price this" must not look like "it is
    // worth nothing", or a feed outage would quietly tidy the portfolio.
    const { shown, dust } = partitionDust(groups);
    expect(shown.some((g) => g.symbol === 'NOFEED')).toBe(true);
    expect(dust.some((g) => g.value === null)).toBe(false);
  });

  it('keeps every asset — nothing is dropped on the floor', () => {
    const { shown, dust } = partitionDust(groups);
    expect(shown.length + dust.length).toBe(groups.length);
  });

  it('leaves the incoming value order alone in both halves', () => {
    const { shown, dust } = partitionDust(groups);
    for (const half of [shown, dust]) {
      const positions = half.map((g) => groups.indexOf(g));
      expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    }
  });

  it('honours a caller-supplied threshold', () => {
    const { dust } = partitionDust(groups, 100_000);
    expect(dust.map((g) => g.symbol)).toContain('BTC');
  });

  it('hides nothing when every asset clears the bar', () => {
    const rich = groupHoldings([row({ symbol: 'BTC', quantity: 1, price: 60_000 })]);
    expect(partitionDust(rich).dust).toEqual([]);
  });
});

describe('sourceShare', () => {
  it('splits the asset across its positions and sums to one', () => {
    const [flr] = groupHoldings(FLR_POSITIONS);
    const total = flr.sources.reduce((sum, source) => sum + sourceShare(flr, source), 0);
    expect(total).toBeCloseTo(1, 9);
  });

  it('is zero rather than NaN when the asset has no quantity', () => {
    const [group] = groupHoldings([row({ symbol: 'GHOST', quantity: 0, price: 1 })]);
    expect(sourceShare(group, group.sources[0])).toBe(0);
  });
});
