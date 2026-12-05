/**
 * Fixtures are made-up `dex/markets` rows and an invented `/orders/open`
 * answer in the shape Metal X returns, for a demo account with round sizes.
 */
import { describe, expect, it } from 'vitest';
import { coinIdFor, dexChainAsset, dexRows, groupOrders, heldOnDex, lockedByOrders, marketsFromRows, ordersFromApi, parseAsset } from './metalXOrders';

const MARKET_ROWS = [
  { market_id: 1, bid_token: { sym: '4,XPR', contract: 'eosio.token' }, ask_token: { quantity: '0.002500 XMD', contract: 'xmd.token' } },
  { market_id: 2, bid_token: { sym: '8,XBTC', contract: 'xtokens' }, ask_token: { quantity: '80000.000000 XMD', contract: 'xmd.token' } },
  { market_id: 9, bid_token: { sym: '8,METAL', contract: 'xtokens' }, ask_token: { quantity: '40.0000 XPR', contract: 'eosio.token' } },
  { market_id: 7, bid_token: { sym: 'junk' } },
];
const markets = marketsFromRows(MARKET_ROWS);

const sells = [1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500];
const API_ROWS = [
  ...sells.map((q, i) => ({ account_name: 'demobot1', market_id: 1, order_side: 2, quantity_curr: q, order_id: String(i) })),
  ...Array.from({ length: 8 }, (_, i) => ({ account_name: 'demobot1', market_id: 1, order_side: 1, quantity_curr: 5, order_id: `b${i}` })),
  { account_name: 'someoneelse', market_id: 1, order_side: 2, quantity_curr: 1e9 },
];

describe('markets', () => {
  it('maps bid_token to base and ask_token to quote, with precision', () => {
    expect(markets.get(1)).toEqual({ marketId: 1, base: { symbol: 'XPR', precision: 4, contract: 'eosio.token' }, quote: { symbol: 'XMD', precision: 6, contract: 'xmd.token' } });
    expect(markets.get(2)?.base.precision).toBe(8);
    expect(markets.has(7)).toBe(false);
  });
  it('parses assets', () => {
    expect(parseAsset('0.002500 XMD')).toEqual({ amount: 0.0025, symbol: 'XMD', precision: 6 });
    expect(parseAsset('5 FOO')).toEqual({ amount: 5, symbol: 'FOO', precision: 0 });
    expect(parseAsset('nope')).toBeNull();
  });
});

describe('locked by orders', () => {
  const orders = ordersFromApi(API_ROWS, 'demobot1');
  it("keeps only the account's own orders", () => expect(orders).toHaveLength(16));
  it('sells lock the base, buys lock the quote', () => {
    const locked = lockedByOrders(orders, markets);
    const xpr = locked.find((l) => l.token.symbol === 'XPR');
    const xmd = locked.find((l) => l.token.symbol === 'XMD');
    expect(xpr?.quantity).toBe(22000);
    expect(xmd?.quantity).toBe(40);
  });
  it('rounds to the token precision', () => {
    const locked = lockedByOrders([{ marketId: 1, side: 2, quantity: 0.1 }, { marketId: 1, side: 2, quantity: 0.2 }], markets);
    expect(locked[0].quantity).toBe(0.3);
  });
  it('skips orders on unknown markets', () => {
    expect(lockedByOrders([{ marketId: 99, side: 1, quantity: 5 }], markets)).toEqual([]);
  });
  it('works for a non-XMD quote (METAL/XPR buy locks XPR)', () => {
    const [l] = lockedByOrders([{ marketId: 9, side: 1, quantity: 12 }], markets);
    expect(l.token).toEqual({ symbol: 'XPR', precision: 4, contract: 'eosio.token' });
  });
});

describe('rows', () => {
  it('emits feed-pinned rows with their own keys', () => {
    const { assets, unpriced } = dexRows(lockedByOrders(ordersFromApi(API_ROWS, 'demobot1'), markets));
    expect(unpriced).toBe(0);
    expect(assets).toEqual([
      { chainAsset: 'metalxorders:eosio.token:XPR', symbol: 'XPR', name: 'XPR in Metal X open orders', quantity: 22000, coinId: 'proton' },
      { chainAsset: 'metalxorders:xmd.token:XMD', symbol: 'XMD', name: 'XMD in Metal X open orders', quantity: 40, coinId: 'metal-dollar' },
    ]);
  });
  it('never collides with the liquid XMD, native XPR or farm keys', () => {
    const key = dexChainAsset({ token: { symbol: 'XMD', contract: 'xmd.token', precision: 6 }, quantity: 1, source: 'orders' });
    expect(['xmd:liquid', 'native', 'metalx:XMD']).not.toContain(key);
    expect(dexChainAsset({ token: { symbol: 'XMD', contract: 'xmd.token', precision: 6 }, quantity: 1, source: 'balance' })).toBe('metalxdex:xmd.token:XMD');
  });
  it('pins prices by contract, not ticker', () => {
    expect(coinIdFor({ symbol: 'XMD', contract: 'fake.token', precision: 6 })).toBeNull();
    expect(coinIdFor({ symbol: 'XPR', contract: 'xtokens', precision: 4 })).toBeNull();
    expect(coinIdFor({ symbol: 'XBTC', contract: 'xtokens', precision: 8 })).toBe('bitcoin');
  });
  it('counts unpriceable tokens instead of emitting them', () => {
    const r = dexRows([{ token: { symbol: 'FOO', contract: 'foo.token', precision: 4 }, quantity: 3, source: 'orders' }]);
    expect(r).toEqual({ assets: [], unpriced: 1 });
  });
  it('keeps METAL with a measured price, or without one', () => {
    const metal = { token: { symbol: 'METAL', contract: 'xtokens', precision: 8 }, quantity: 10, source: 'orders' as const };
    expect(dexRows([metal], () => 0.1).assets[0].unitPrice).toBe(0.1);
    expect(dexRows([metal]).assets[0]).not.toHaveProperty('unitPrice');
  });
});

describe('dex balances', () => {
  it('reads extended_asset[] and drops zeros', () => {
    const held = heldOnDex({ account: 'a', balances: [{ quantity: '1.500000 XMD', contract: 'xmd.token' }, { quantity: '0.0000 XPR', contract: 'eosio.token' }] });
    expect(held).toEqual([{ token: { symbol: 'XMD', precision: 6, contract: 'xmd.token' }, quantity: 1.5, source: 'balance' }]);
    expect(heldOnDex(null)).toEqual([]);
  });
});

describe('grouping the ladder', () => {
  const prices = [0.0025, 0.0026, 0.0027, 0.0028, 0.0029, 0.003, 0.0031, 0.0032];
  const priced = API_ROWS.map((row, i) =>
    row.order_side === 2 ? { ...row, price: prices[i] } : row,
  );
  const groups = groupOrders(ordersFromApi(priced, 'demobot1'), markets);

  it('folds one row per market and side', () => {
    expect(groups).toHaveLength(2);
    expect(groups.map((g) => g.side)).toEqual(['buy', 'sell']);
  });
  it('names the token each side actually locks', () => {
    expect(groups.find((g) => g.side === 'sell')).toMatchObject({
      market: 'XPR/XMD',
      orders: 8,
      locked: 22000,
      lockedSymbol: 'XPR',
    });
    expect(groups.find((g) => g.side === 'buy')).toMatchObject({
      orders: 8,
      locked: 40,
      lockedSymbol: 'XMD',
    });
  });
  it('spans the ladder with a low and a high', () => {
    const sell = groups.find((g) => g.side === 'sell');
    expect(sell?.priceLow).toBe(0.0025);
    expect(sell?.priceHigh).toBe(0.0032);
  });
  it('leaves the range null rather than zero when no order carries a price', () => {
    const buy = groups.find((g) => g.side === 'buy');
    expect(buy?.priceLow).toBeNull();
    expect(buy?.priceHigh).toBeNull();
  });
  it('rounds the locked total to the token precision', () => {
    const [g] = groupOrders(
      [
        { marketId: 1, side: 2, quantity: 0.1 },
        { marketId: 1, side: 2, quantity: 0.2 },
      ],
      markets,
    );
    expect(g.locked).toBe(0.3);
  });
  it('drops orders on markets the table does not list', () => {
    expect(groupOrders([{ marketId: 99, side: 1, quantity: 5 }], markets)).toEqual([]);
  });
  it('sorts stably, so a refresh does not reshuffle the ladder', () => {
    const shuffled = groupOrders(
      [
        { marketId: 9, side: 2, quantity: 1 },
        { marketId: 1, side: 2, quantity: 1 },
        { marketId: 1, side: 1, quantity: 1 },
      ],
      markets,
    ).map((g) => `${g.marketId}:${g.side}`);
    expect(shuffled).toEqual(['1:buy', '1:sell', '9:sell']);
  });
});
