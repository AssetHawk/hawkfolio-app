/**
 * Tests for the cost-basis lot engine.
 *
 * This is the one subsystem in the app where a bug does not look like a bug. A
 * broken chain reader shows a zero; a broken lot engine shows a confident,
 * plausible, wrong gain that someone may file a tax return against. So the
 * assertions here are deliberately about the properties that would be violated
 * *quietly*: that a partial sale leaves the right fragment behind, that a sale
 * with no lot behind it is reported rather than treated as pure profit, that the
 * holding-period clock survives a wrap, and that changing the accounting method
 * changes which lots are consumed and nothing else.
 *
 * Every fixture is hand-built rather than loaded, because the point is to pin
 * the arithmetic, not to describe the current contents of the database.
 */

import { describe, expect, it } from 'vitest';
import type { BasisFlag, BasisMethod } from '@/shared/costBasis';
import type { LedgerKind } from '@/shared/ledger';
import {
  type BasisEvent,
  type EventAsset,
  type WorkingLot,
  consumptionOrder,
  replay,
  shareOf,
  treatmentFor,
} from './basisEngine';

const DAY = 24 * 60 * 60 * 1000;
const START = Date.UTC(2024, 0, 1);

/** A day offset from a fixed epoch, so every fixture date is readable as "day N". */
function at(dayOffset: number): Date {
  return new Date(START + dayOffset * DAY);
}

function asset(symbol: string, amount: number, priceUsd: number | null = null): EventAsset {
  return {
    key: `flare:${symbol.toLowerCase()}`,
    chain: 'flare',
    address: symbol.toLowerCase(),
    symbol,
    amount,
    priceUsd,
    priceDate: priceUsd === null ? null : '2024-01-01',
  };
}

let serial = 0;

/**
 * One event, with the treatment stated outright.
 *
 * `treatmentFor` is tested separately; passing the treatment in here keeps the
 * replay tests from failing for two different reasons at once.
 */
function event(options: {
  treatment: BasisEvent['treatment'];
  day: number;
  received?: EventAsset[];
  given?: EventAsset[];
  kind?: LedgerKind;
  flags?: BasisFlag[];
  walletId?: string;
}): BasisEvent {
  const when = at(options.day);
  return {
    id: `e${serial++}`,
    chain: 'flare',
    walletId: options.walletId ?? 'w1',
    txHash: `0xtx${serial}`,
    at: when,
    day: when.toISOString().slice(0, 10),
    kind: options.kind ?? 'transfer_in',
    label: 'test',
    treatment: options.treatment,
    received: options.received ?? [],
    given: options.given ?? [],
    flags: options.flags ?? [],
  };
}

/** A buy: n units arriving with a known price. */
function buy(day: number, amount: number, priceUsd: number): BasisEvent {
  return event({ treatment: 'acquire', day, received: [asset('FLR', amount, priceUsd)] });
}

/** A sale: n units leaving, priced, with nothing received. */
function sell(day: number, amount: number, priceUsd: number): BasisEvent {
  return event({
    treatment: 'dispose',
    day,
    kind: 'transfer_out',
    given: [asset('FLR', amount, priceUsd)],
    flags: ['assumed_disposal'],
  });
}

function totalCost(result: { realized: { costUsd: number }[] }): number {
  return result.realized.reduce((sum, row) => sum + row.costUsd, 0);
}

function totalProceeds(result: {
  realized: { proceedsUsd: number }[];
  unmatchedProceedsUsd: number;
}): number {
  return (
    result.realized.reduce((sum, row) => sum + row.proceedsUsd, 0) + result.unmatchedProceedsUsd
  );
}

describe('treatmentFor', () => {
  it('ignores rows where nothing moved', () => {
    expect(treatmentFor('swap', false, false).treatment).toBe('ignore');
  });

  it('reads a stake as a carry or a delegation from the asset shape alone', () => {
    // sFLR arriving as FLR leaves: one container swapped for another.
    expect(treatmentFor('stake', true, true).treatment).toBe('carry');
    // FLR leaving with nothing back: a validator delegation, still owned.
    expect(treatmentFor('stake', false, true).treatment).toBe('ignore');
  });

  it('treats an unmatched outbound swap as a sale, and says it assumed that', () => {
    const out = treatmentFor('swap', false, true);
    expect(out.treatment).toBe('dispose');
    expect(out.flags).toContain('assumed_disposal');
  });

  it('flags an inbound with no counterparty as unknown-basis rather than free', () => {
    const inbound = treatmentFor('transfer_in', true, false);
    expect(inbound.treatment).toBe('acquire');
    expect(inbound.flags).toContain('basis_unknown');
  });

  it('ignores both halves of an escrow so the quantity reconciles', () => {
    // Asymmetry here is what would make XRP appear to be sold and rebought.
    expect(treatmentFor('escrow_lock', false, true).treatment).toBe('ignore');
    expect(treatmentFor('escrow_release', true, false).treatment).toBe('ignore');
  });

  it('marks pool entry contested rather than picking a side silently', () => {
    const add = treatmentFor('lp_add', true, true);
    expect(add.treatment).toBe('carry');
    expect(add.flags).toContain('contested_treatment');
  });

  it('opens a lot for a borrow and closes one for a repay', () => {
    expect(treatmentFor('borrow', true, false).treatment).toBe('acquire');
    expect(treatmentFor('repay', false, true).treatment).toBe('dispose');
  });
});

describe('replay — disposals', () => {
  it('leaves a fragment lot behind after a partial sale', () => {
    const result = replay([buy(0, 10, 1), sell(30, 4, 3)], 'fifo');

    expect(result.disposals).toBe(1);
    expect(result.realized).toHaveLength(1);
    expect(result.realized[0].proceedsUsd).toBeCloseTo(12, 10);
    expect(result.realized[0].costUsd).toBeCloseTo(4, 10);

    // The remainder stays open, and remembers it was once bigger.
    expect(result.lots).toHaveLength(1);
    expect(result.lots[0].quantity).toBeCloseTo(6, 10);
    expect(result.lots[0].originalQuantity).toBeCloseTo(10, 10);
    expect(result.lots[0].costPerUnit).toBe(1);
  });

  it('spans several lots when one is not enough, splitting proceeds by quantity', () => {
    const result = replay([buy(0, 5, 1), buy(10, 5, 2), sell(30, 8, 10)], 'fifo');

    expect(result.realized).toHaveLength(2);
    // FIFO: all 5 of the $1 lot, then 3 of the $2 lot.
    expect(result.realized[0].quantity).toBeCloseTo(5, 10);
    expect(result.realized[0].costUsd).toBeCloseTo(5, 10);
    expect(result.realized[1].quantity).toBeCloseTo(3, 10);
    expect(result.realized[1].costUsd).toBeCloseTo(6, 10);
    expect(totalProceeds(result)).toBeCloseTo(80, 10);
    expect(result.lots[0].quantity).toBeCloseTo(2, 10);
  });

  it('reports a sale larger than every open lot instead of calling it all profit', () => {
    const result = replay([buy(0, 1, 1), sell(30, 3, 10)], 'fifo');

    expect(result.unmatched).toBe(1);
    // One unit had a lot; two did not. Their proceeds are set aside, not
    // reported as a $20 gain against a basis of nothing.
    expect(result.realized).toHaveLength(1);
    expect(result.realized[0].proceedsUsd).toBeCloseTo(10, 10);
    expect(result.unmatchedProceedsUsd).toBeCloseTo(20, 10);
    expect(result.lots).toHaveLength(0);
  });

  it('reports the whole sale as unmatched when there is no lot at all', () => {
    const result = replay([sell(30, 3, 10)], 'fifo');

    expect(result.realized).toHaveLength(0);
    expect(result.unmatched).toBe(1);
    expect(result.unmatchedProceedsUsd).toBeCloseTo(30, 10);
  });

  it('sets aside proceeds rather than reporting a gain against an unknown basis', () => {
    // An inbound with no price: the lot exists, the basis does not.
    const arrival = event({
      treatment: 'acquire',
      day: 0,
      received: [asset('FLR', 10, null)],
      flags: ['basis_unknown'],
    });
    const result = replay([arrival, sell(30, 10, 2)], 'fifo');

    expect(result.realized).toHaveLength(0);
    expect(result.unmatched).toBe(0); // the lot covered it; only the basis is missing
    expect(result.unmatchedProceedsUsd).toBeCloseTo(20, 10);
  });
});

describe('replay — arithmetic edges', () => {
  it('closes a lot cleanly when the sale is exactly its size', () => {
    const result = replay([buy(0, 10, 1), sell(30, 10, 2)], 'fifo');

    expect(result.lots).toHaveLength(0);
    expect(result.unmatched).toBe(0);
    expect(result.unmatchedProceedsUsd).toBe(0);
  });

  it('does not report float dust as missing history', () => {
    // 0.1 × 3 is 0.30000000000000004. A sale of that against three deposits of
    // 0.1 is a whole-position sale, and calling it an unexplained shortfall
    // would put a spurious "history missing" warning on a correct account.
    const result = replay(
      [buy(0, 0.1, 1), buy(1, 0.1, 1), buy(2, 0.1, 1), sell(30, 0.1 + 0.1 + 0.1, 2)],
      'fifo'
    );

    expect(result.unmatched).toBe(0);
    expect(result.lots).toHaveLength(0);
    expect(totalCost(result)).toBeCloseTo(0.3, 10);
  });

  it('opens a reward lot at the day it was received', () => {
    // Income and basis are two uses of one measurement: the lot opens at the
    // same FMV that is reported as income, so the reward cannot be taxed once as
    // income and again as gain.
    const reward = event({
      treatment: 'income',
      day: 5,
      kind: 'reward_claim',
      received: [asset('FLR', 100, 0.04)],
    });
    const result = replay([reward, sell(50, 100, 0.04)], 'fifo');

    expect(result.realized).toHaveLength(1);
    expect(result.realized[0].costUsd).toBeCloseTo(4, 10);
    // Sold at the price it was received at, so no gain on top of the income.
    expect(result.realized[0].proceedsUsd - result.realized[0].costUsd).toBeCloseTo(0, 10);
  });

  it('does nothing at all for an ignored event', () => {
    const delegation = event({
      treatment: 'ignore',
      day: 10,
      kind: 'delegate',
      given: [asset('FLR', 10, 1)],
    });
    const result = replay([buy(0, 10, 1), delegation], 'fifo');

    expect(result.lots).toHaveLength(1);
    expect(result.lots[0].quantity).toBeCloseTo(10, 10);
    expect(result.disposals).toBe(0);
  });

  it('keeps assets in separate pools', () => {
    const buyWflr = event({ treatment: 'acquire', day: 0, received: [asset('WFLR', 10, 5)] });
    const result = replay([buy(0, 10, 1), buyWflr, sell(30, 10, 2)], 'fifo');

    // Selling FLR must not reach into the WFLR pool, however similar the name.
    expect(result.realized).toHaveLength(1);
    expect(result.realized[0].costUsd).toBeCloseTo(10, 10);
    expect(result.lots).toHaveLength(1);
    expect(result.lots[0].symbol).toBe('WFLR');
  });
});

describe('replay — holding period', () => {
  it('counts whole days and never contradicts itself at the boundary', () => {
    const short = replay([buy(0, 1, 1), sell(365, 1, 2)], 'fifo').realized[0];
    const long = replay([buy(0, 1, 1), sell(366, 1, 2)], 'fifo').realized[0];

    expect(short.holdingDays).toBe(365);
    expect(short.longTerm).toBe(false);
    expect(long.holdingDays).toBe(366);
    expect(long.longTerm).toBe(true);
  });

  it('keeps the clock running through a wrap', () => {
    // This is the property naive implementations lose: re-dating the lot on a
    // wrap turns a long-term gain into a short-term one.
    const wrap = event({
      treatment: 'carry',
      day: 100,
      kind: 'wrap',
      given: [asset('FLR', 10, 1)],
      received: [asset('WFLR', 10, 1)],
    });
    const disposeWrapped = event({
      treatment: 'dispose',
      day: 400,
      kind: 'transfer_out',
      given: [asset('WFLR', 10, 3)],
    });
    const result = replay([buy(0, 10, 1), wrap, disposeWrapped], 'fifo');

    expect(result.realized).toHaveLength(1);
    expect(result.realized[0].acquiredAt.getTime()).toBe(at(0).getTime());
    expect(result.realized[0].holdingDays).toBe(400);
    expect(result.realized[0].longTerm).toBe(true);
    // Basis travelled too — the WFLR cost what the FLR cost, not the wrap-day price.
    expect(result.realized[0].costUsd).toBeCloseTo(10, 10);
  });
});

describe('replay — carry', () => {
  it('re-opens one lot per source lot so several dates survive one wrap', () => {
    const wrap = event({
      treatment: 'carry',
      day: 100,
      kind: 'wrap',
      given: [asset('FLR', 10, 1)],
      received: [asset('WFLR', 10, 1)],
    });
    const result = replay([buy(0, 4, 0.5), buy(50, 6, 2), wrap], 'fifo');

    expect(result.lots).toHaveLength(2);
    const dates = result.lots.map((lot) => lot.acquiredAt.getTime()).sort();
    expect(dates).toEqual([at(0).getTime(), at(50).getTime()]);
    expect(result.lots.every((lot) => lot.symbol === 'WFLR')).toBe(true);
    expect(result.lots.every((lot) => lot.carriedFrom === 'FLR')).toBe(true);
    // Nothing was realised: a wrap is not a sale.
    expect(result.realized).toHaveLength(0);
    // 4 × 0.50 + 6 × 2.00 = $14 of basis, spread over 10 WFLR.
    const basis = result.lots.reduce((sum, lot) => sum + (lot.costPerUnit ?? 0) * lot.quantity, 0);
    expect(basis).toBeCloseTo(14, 10);
  });

  it('carries basis in dollars when the ratio is not one to one', () => {
    // 100 FLR at $1 becomes 80 sFLR shares: the same $100 of basis, $1.25 each.
    const stake = event({
      treatment: 'carry',
      day: 10,
      kind: 'stake',
      given: [asset('FLR', 100, 1)],
      received: [asset('sFLR', 80, 1.25)],
    });
    const result = replay([buy(0, 100, 1), stake], 'fifo');

    expect(result.lots).toHaveLength(1);
    expect(result.lots[0].quantity).toBeCloseTo(80, 10);
    expect(result.lots[0].costPerUnit).toBeCloseTo(1.25, 10);
  });

  it('keeps the inbound tokens when there is nothing to carry from', () => {
    const wrap = event({
      treatment: 'carry',
      day: 10,
      kind: 'wrap',
      given: [asset('FLR', 5, 1)],
      received: [asset('WFLR', 5, 1)],
    });
    const result = replay([wrap], 'fifo');

    // The WFLR is real and held; only its provenance is missing.
    expect(result.lots).toHaveLength(1);
    expect(result.lots[0].symbol).toBe('WFLR');
    expect(result.lots[0].quantity).toBeCloseTo(5, 10);
    expect([...result.lots[0].flags]).toContain('basis_estimated');
  });

  it('conserves basis through a two-token pool round trip', () => {
    // The hardest carry: two assets in, one LP token out, then two different
    // amounts of the same two assets back. Nothing was sold at any point, so the
    // $40 that went in has to be the $40 still held — split across the returned
    // tokens by value, since counts of FLR and USDT do not add up to anything.
    const buyFlr = event({ treatment: 'acquire', day: 0, received: [asset('FLR', 1000, 0.02)] });
    const buyUsdt = event({ treatment: 'acquire', day: 0, received: [asset('USDT', 20, 1)] });
    const add = event({
      treatment: 'carry',
      day: 10,
      kind: 'lp_add',
      given: [asset('FLR', 1000, 0.02), asset('USDT', 20, 1)],
      received: [asset('LP', 5, 8)],
    });
    const remove = event({
      treatment: 'carry',
      day: 20,
      kind: 'lp_remove',
      given: [asset('LP', 5, 8)],
      // Impermanent loss and fees: different amounts come back out.
      received: [asset('FLR', 900, 0.03), asset('USDT', 24, 1)],
    });
    const result = replay([buyFlr, buyUsdt, add, remove], 'fifo');

    expect(result.realized).toHaveLength(0);
    const basis = result.lots.reduce((sum, lot) => sum + (lot.costPerUnit ?? 0) * lot.quantity, 0);
    expect(basis).toBeCloseTo(40, 8);

    const held = new Map<string, number>();
    for (const lot of result.lots) held.set(lot.symbol, (held.get(lot.symbol) ?? 0) + lot.quantity);
    expect(held.get('FLR')).toBeCloseTo(900, 8);
    expect(held.get('USDT')).toBeCloseTo(24, 8);
    expect(held.has('LP')).toBe(false);

    // Two round trips later, the original purchase date is still the one on file.
    expect(result.lots.every((lot) => lot.acquiredAt.getTime() === at(0).getTime())).toBe(true);
  });

  it('flags an over-carry rather than handing the missing share to the real lots', () => {
    const wrap = event({
      treatment: 'carry',
      day: 10,
      kind: 'wrap',
      given: [asset('FLR', 10, 1)],
      received: [asset('WFLR', 10, 1)],
    });
    const result = replay([buy(0, 4, 0.5), wrap], 'fifo');

    // All 10 WFLR are accounted for, 4 from the known lot and 6 from a stand-in.
    const held = result.lots.reduce((sum, lot) => sum + lot.quantity, 0);
    expect(held).toBeCloseTo(10, 10);
    const oversold = result.lots.filter((lot) => lot.flags.has('oversold'));
    expect(oversold).toHaveLength(1);
    expect(oversold[0].quantity).toBeCloseTo(6, 10);
  });
});

describe('replay — swaps', () => {
  it('counts a swap as a disposal and an acquisition at once', () => {
    const swap = event({
      treatment: 'swap',
      day: 100,
      kind: 'swap',
      given: [asset('FLR', 100, 0.03)],
      received: [asset('USDT', 3, 1)],
    });
    const result = replay([buy(0, 100, 0.01), swap], 'fifo');

    // Sold side: $3 of proceeds against $1 of basis.
    expect(result.realized).toHaveLength(1);
    expect(result.realized[0].symbol).toBe('FLR');
    expect(result.realized[0].proceedsUsd).toBeCloseTo(3, 10);
    expect(result.realized[0].costUsd).toBeCloseTo(1, 10);

    // Bought side: a fresh lot, dated today, based at what was given up for it.
    expect(result.lots).toHaveLength(1);
    expect(result.lots[0].symbol).toBe('USDT');
    expect(result.lots[0].costPerUnit).toBeCloseTo(1, 10);
    expect(result.lots[0].acquiredAt.getTime()).toBe(at(100).getTime());
  });

  it('prices a swap off the side that has a feed', () => {
    // The received token has no price; the given one does.
    const swap = event({
      treatment: 'swap',
      day: 100,
      kind: 'swap',
      given: [asset('FLR', 100, 0.03)],
      received: [asset('WEIRD', 50, null)],
    });
    const result = replay([buy(0, 100, 0.01), swap], 'fifo');

    expect(result.realized[0].proceedsUsd).toBeCloseTo(3, 10);
    const weird = result.lots.find((lot) => lot.symbol === 'WEIRD');
    expect(weird?.costPerUnit).toBeCloseTo(0.06, 10);
  });
});

describe('replay — method selection', () => {
  const history = [buy(0, 1, 10), buy(10, 1, 30), buy(20, 1, 20), sell(100, 1, 50)];

  it('consumes the oldest lot under FIFO', () => {
    expect(replay(history, 'fifo').realized[0].costUsd).toBeCloseTo(10, 10);
  });

  it('consumes the newest lot under LIFO', () => {
    expect(replay(history, 'lifo').realized[0].costUsd).toBeCloseTo(20, 10);
  });

  it('consumes the dearest lot under HIFO', () => {
    expect(replay(history, 'hifo').realized[0].costUsd).toBeCloseTo(30, 10);
  });

  it('reports the same proceeds whatever the method', () => {
    // The invariant that proves the methods differ only in which lots they
    // consume. If a method could change total proceeds, one of them would be
    // losing or inventing a sale.
    const methods: BasisMethod[] = ['fifo', 'lifo', 'hifo'];
    const proceeds = methods.map((method) => totalProceeds(replay(history, method)));
    expect(proceeds[0]).toBeCloseTo(50, 10);
    expect(proceeds[1]).toBeCloseTo(proceeds[0], 10);
    expect(proceeds[2]).toBeCloseTo(proceeds[0], 10);
  });

  it('conserves quantity whatever the method', () => {
    const methods: BasisMethod[] = ['fifo', 'lifo', 'hifo'];
    for (const method of methods) {
      const result = replay(history, method);
      const held = result.lots.reduce((sum, lot) => sum + lot.quantity, 0);
      expect(held).toBeCloseTo(2, 10);
      // And the basis of what is left plus the basis of what went is the whole $60.
      const remaining = result.lots.reduce(
        (sum, lot) => sum + (lot.costPerUnit ?? 0) * lot.quantity,
        0
      );
      expect(remaining + totalCost(result)).toBeCloseTo(60, 10);
    }
  });
});

describe('consumptionOrder', () => {
  function lot(id: string, dayOffset: number, costPerUnit: number | null): WorkingLot {
    return {
      id,
      key: 'flare:flr',
      chain: 'flare',
      address: 'flr',
      symbol: 'FLR',
      walletId: 'w1',
      acquiredAt: at(dayOffset),
      txHash: `0x${id}`,
      origin: 'transfer_in',
      originLabel: 'test',
      originalQuantity: 1,
      quantity: 1,
      costPerUnit,
      priceDate: null,
      flags: new Set(),
      carriedFrom: null,
    };
  }

  it('breaks a HIFO tie with the older lot', () => {
    const order = consumptionOrder([lot('new', 10, 5), lot('old', 0, 5)], 'hifo');
    expect(order.map((entry) => entry.id)).toEqual(['old', 'new']);
  });

  it('sorts unknown-basis lots last under HIFO', () => {
    // Using them first would report the entire proceeds as gain while a lot with
    // a real basis sat untouched — the most expensive possible wrong answer.
    const order = consumptionOrder([lot('unknown', 0, null), lot('known', 10, 1)], 'hifo');
    expect(order.map((entry) => entry.id)).toEqual(['known', 'unknown']);
  });

  it('does not reorder the caller’s array', () => {
    const lots = [lot('a', 10, 1), lot('b', 0, 1)];
    consumptionOrder(lots, 'fifo');
    expect(lots.map((entry) => entry.id)).toEqual(['a', 'b']);
  });
});

describe('shareOf', () => {
  it('splits by value, not by count', () => {
    const flr = asset('FLR', 1000, 0.03);
    const usdt = asset('USDT', 30, 1);
    expect(shareOf(flr, [flr, usdt])).toBeCloseTo(0.5, 10);
    expect(shareOf(usdt, [flr, usdt])).toBeCloseTo(0.5, 10);
  });

  it('gives a lone asset the whole side', () => {
    const flr = asset('FLR', 1000, null);
    expect(shareOf(flr, [flr])).toBe(1);
  });

  it('splits evenly when any part of the side is unpriceable', () => {
    // Arbitrary, but it does not scale with an irrelevant unit size.
    const flr = asset('FLR', 1_000_000, 0.03);
    const weird = asset('WEIRD', 1, null);
    expect(shareOf(flr, [flr, weird])).toBeCloseTo(0.5, 10);
  });
});
