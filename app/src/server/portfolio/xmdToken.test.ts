/**
 * Metal Dollar on XPR Network.
 *
 * There is no arithmetic here to check — XMD is priced by feed, not by pool —
 * so what these tests hold down is everything *around* the number: that the
 * balance is read off the right contract's reply shape, that a malformed reply
 * produces no row rather than a `NaN` one, that dust is not a position, and
 * that the row carries the same CoinGecko id `protonLoan.ts` uses. That last
 * one is the real subject: the reason this token gets a feed id instead of a
 * measured price is so one token cannot carry two prices in one portfolio, and
 * a test is the only thing that keeps the two files agreeing.
 */

import { describe, expect, it } from 'vitest';

import {
  XMD_CHAIN_ASSET,
  XMD_COIN_ID,
  XMD_SYMBOL,
  hasXmdRow,
  parseXmdBalance,
  xmdWalletRows,
} from './xmdToken';

describe('reading an XMD balance', () => {
  it('parses the Antelope asset string', () => {
    // Verbatim shape from `get_currency_balance` against `xmd.token`.
    expect(parseXmdBalance(['7.5 XMD'])).toBe(7.5);
  });

  it('reads an empty reply as nothing held', () => {
    // The same answer for "holds none" and "never opened a row" — and for our
    // purposes they are the same thing.
    expect(parseXmdBalance([])).toBe(0);
  });

  it('reads a malformed reply as nothing held rather than NaN', () => {
    expect(parseXmdBalance(['nonsense'])).toBe(0);
    expect(parseXmdBalance(null)).toBe(0);
    expect(parseXmdBalance({ quantity: '5 XMD' })).toBe(0);
  });

  it('refuses a reply for a different token', () => {
    // A routing mistake must not become a wrong balance.
    expect(parseXmdBalance(['5.0000 XPR'])).toBe(0);
  });
});

describe('the emitted row', () => {
  it('points at the same feed the lending side uses', () => {
    const [row] = xmdWalletRows(7.5);
    expect(row.coinId).toBe(XMD_COIN_ID);
    expect(XMD_COIN_ID).toBe('metal-dollar');
    // No measured price: a feed outage must show a quantity with no value, not
    // a second opinion on what a Metal Dollar is worth.
    expect(row.unitPrice).toBeUndefined();
  });

  it('carries the quantity and a stable key', () => {
    const [row] = xmdWalletRows(7.5);
    expect(row.quantity).toBe(7.5);
    expect(row.symbol).toBe(XMD_SYMBOL);
    expect(row.chainAsset).toBe(XMD_CHAIN_ASSET);
  });

  it('emits nothing for an empty or dust balance', () => {
    expect(xmdWalletRows(0)).toEqual([]);
    // XMD has 6 decimals, so this is a tenth of the smallest unit.
    expect(xmdWalletRows(1e-8)).toEqual([]);
    expect(xmdWalletRows(Number.NaN)).toEqual([]);
  });

  it('emits a row for the smallest real unit', () => {
    expect(xmdWalletRows(0.000001)).toHaveLength(1);
  });
});

describe('hasXmdRow', () => {
  it('is true only when a row was emitted', () => {
    expect(hasXmdRow(xmdWalletRows(7.5))).toBe(true);
    expect(hasXmdRow(xmdWalletRows(0))).toBe(false);
    // The sweep's own XPR row must never be mistaken for this one — the count
    // of "not imported yet" tokens is decremented off this answer.
    expect(
      hasXmdRow([{ chainAsset: 'native', symbol: 'XPR', name: 'XPR', quantity: 1 }]),
    ).toBe(false);
  });
});
