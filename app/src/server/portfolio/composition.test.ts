import { describe, expect, it } from 'vitest';

import type { PortfolioSnapshot, PricedHolding } from '@/shared/portfolio';

import { attribute, census, type Census } from './composition';

function holding(id: string, quantity: number, price: number | null): PricedHolding {
  return {
    id,
    assetClass: 'crypto',
    symbol: id.toUpperCase(),
    name: id,
    quantity,
    unitCost: null,
    price,
    priceSource: 'live',
    priceNote: null,
    value: price === null ? null : quantity * price,
    cost: null,
    gain: null,
    gainPct: null,
    change24hPct: null,
    origin: 'manual',
    walletId: null,
    walletLabel: null,
    exchangeId: null,
    exchangeLabel: null,
    logoUrl: null,
    createdAt: new Date().toISOString(),
  } as unknown as PricedHolding;
}

function at(...entries: [string, number, number | null][]): Census {
  return census({ holdings: entries.map(([id, q, p]) => holding(id, q, p)) } as PortfolioSnapshot);
}

describe('attribute', () => {
  it('reports no change when the same positions are re-read', () => {
    const result = attribute(at(['btc', 1, 100]), at(['btc', 1, 100]));
    expect(result.changed).toBe(false);
    expect(result.positions).toBe(0);
  });

  it('reports no change when only prices moved', () => {
    // The whole point of the chip's scoping: a price tick is not a composition
    // change, and must not produce an event at all — never mind a dollar figure.
    const result = attribute(at(['btc', 1, 100]), at(['btc', 1, 250]));
    expect(result.changed).toBe(false);
    expect(result.value).toBeNull();
  });

  it('reports no change when a sync only updates a quantity', () => {
    // A background sync re-reading a balance is not the user acquiring anything,
    // and it does not name the row as hand-edited, so it stays invisible here.
    const result = attribute(at(['btc', 1, 100]), at(['btc', 2, 100]));
    expect(result.changed).toBe(false);
  });

  it('attributes an appearing position its own value', () => {
    const result = attribute(at(['btc', 1, 100]), at(['btc', 1, 100], ['eth', 3, 50]));
    expect(result).toEqual({ value: 150, positions: 1, changed: true });
  });

  it('never blends a simultaneous price move into an arrival', () => {
    // btc trebles in the same read that eth arrives. The chip must say what eth
    // is worth, not what the portfolio gained.
    const before = at(['btc', 1, 100]);
    const after = at(['btc', 1, 300], ['eth', 3, 50]);
    expect(attribute(before, after).value).toBe(150);
  });

  it('attributes a departing position its value from the reading that had it', () => {
    const result = attribute(at(['btc', 1, 100], ['eth', 3, 50]), at(['btc', 1, 100]));
    expect(result).toEqual({ value: -150, positions: 1, changed: true });
  });

  it('nets an arrival against a departure without touching retained rows', () => {
    const before = at(['btc', 1, 100], ['eth', 2, 50]);
    const after = at(['btc', 1, 9999], ['sol', 4, 25]);
    expect(attribute(before, after)).toEqual({ value: 0, positions: 2, changed: true });
  });

  it('reports a real change with a null value when nothing was priceable', () => {
    // "$0.00 was added" would be a false claim; a count is the honest fallback.
    const result = attribute(at(), at(['weird', 5, null]));
    expect(result).toEqual({ value: null, positions: 1, changed: true });
  });

  it('distinguishes an unpriceable event from one that nets to zero dollars', () => {
    expect(attribute(at(), at(['weird', 5, null])).value).toBeNull();
    expect(attribute(at(['a', 1, 10]), at(['b', 1, 10])).value).toBe(0);
  });

  it('prices a named hand-edit at a single price', () => {
    // (q2 - q1) * p, so a price change between the readings cannot leak in.
    const result = attribute(at(['btc', 1, 100]), at(['btc', 3, 100]), ['btc']);
    expect(result).toEqual({ value: 200, positions: 0, changed: true });
  });

  it('uses the later price for a hand-edit rather than differencing two prices', () => {
    // q2*p2 - q1*p1 would be 3*200 - 1*100 = 500. The honest figure is 2*200.
    const result = attribute(at(['btc', 1, 100]), at(['btc', 3, 200]), ['btc']);
    expect(result.value).toBe(400);
  });

  it('reports a downward hand-edit as a loss', () => {
    expect(attribute(at(['btc', 5, 10]), at(['btc', 2, 10]), ['btc']).value).toBe(-30);
  });

  it('reports no change when a named id was edited but its quantity held', () => {
    // Editing a label or a cost basis changes nothing about what is owned.
    expect(attribute(at(['btc', 1, 100]), at(['btc', 1, 100]), ['btc']).changed).toBe(false);
  });

  it('does not double-count a named id that also arrived', () => {
    const result = attribute(at(), at(['btc', 2, 50]), ['btc']);
    expect(result).toEqual({ value: 100, positions: 1, changed: true });
  });

  it('does not double-count a named id that also departed', () => {
    const result = attribute(at(['btc', 2, 50]), at(), ['btc']);
    expect(result).toEqual({ value: -100, positions: 1, changed: true });
  });

  it('rounds to cents', () => {
    const result = attribute(at(), at(['btc', 3, 0.1]));
    expect(result.value).toBe(0.3);
  });

  it('counts every position of a multi-position arrival', () => {
    const after = at(['a', 1, 10], ['b', 1, 20], ['c', 1, 30]);
    expect(attribute(at(), after)).toEqual({ value: 60, positions: 3, changed: true });
  });
});

describe('census', () => {
  it('keys positions by id, not by symbol', () => {
    const map = census({
      holdings: [holding('one', 1, 10), holding('two', 2, 10)],
    } as PortfolioSnapshot);
    expect([...map.keys()]).toEqual(['one', 'two']);
    expect(map.get('two')).toEqual({ quantity: 2, price: 10, value: 20 });
  });
});
