/**
 * METAL priced in dollars from the pool that quotes it.
 *
 * The arithmetic is two multiplications, so what these tests are really about is
 * the *refusals*: a wrong price for this token is the failure this whole path
 * exists to avoid, and every guard below is one that has to keep returning null
 * instead of a number. `metalUsdPrice` takes the pool row and the XPR quote as
 * arguments precisely so that can be checked without a chain.
 */

import { describe, expect, it } from 'vitest';

import { METAL_CONTRACT, METAL_SYMBOL, metalUsdPrice } from './metalToken';
import { poolPricesFromRows, xprPoolPrice } from './metalXPrice';

/**
 * An invented `METAL<>XPR` pool in the on-chain row shape — string quantities,
 * `"8,METAXPR"` symbol form, both contracts. Depth clears the 20M XPR floor
 * by 16×, which matters: a fixture that only just cleared it would make every
 * test below a test of the guard. Amounts are round demo reserves.
 */
const METAXPR = {
  lt_symbol: '8,METAXPR',
  pool1: { quantity: '8000000.00000000 METAL', contract: 'xtokens' },
  pool2: { quantity: '320000000.0000 XPR', contract: 'eosio.token' },
  amplifier: 0,
  memo: 'METAL<>XPR',
};

function poolFrom(row: unknown) {
  return xprPoolPrice(
    { prices: poolPricesFromRows([row]), error: null },
    METAL_SYMBOL,
    METAL_CONTRACT,
  );
}

/** 320,000,000 / 8,000,000 = 40 XPR per METAL. */
const XPR_PER_METAL = 320_000_000 / 8_000_000;

describe('pricing METAL in USD', () => {
  it('multiplies the pool mid by the XPR quote', () => {
    const { usd, reason } = metalUsdPrice(100, poolFrom(METAXPR), 0.002);
    expect(reason).toBeNull();
    expect(usd).toBeCloseTo(XPR_PER_METAL * 0.002, 8);
  });

  it('gives the same unit price whatever the size, up to the guard', () => {
    const one = metalUsdPrice(1, poolFrom(METAXPR), 0.002).usd;
    const many = metalUsdPrice(50_000, poolFrom(METAXPR), 0.002).usd;
    expect(one).not.toBeNull();
    expect(many).toBeCloseTo(one as number, 10);
  });

  it('refuses a position larger than the pool could clear', () => {
    // 2% of the METAL reserve is 160,000; this is comfortably past it.
    const { usd, reason } = metalUsdPrice(500_000, poolFrom(METAXPR), 0.002);
    expect(usd).toBeNull();
    expect(reason).toContain('this pool can quote');
  });

  it('refuses when no pool quotes METAL', () => {
    const { usd, reason } = metalUsdPrice(100, undefined, 0.002);
    expect(usd).toBeNull();
    expect(reason).toBe('no XPR pool quotes METAL');
  });

  it('refuses a stableswap pool rather than reading its ratio as a price', () => {
    const { usd, reason } = metalUsdPrice(100, poolFrom({ ...METAXPR, amplifier: 5000 }), 0.002);
    expect(usd).toBeNull();
    expect(reason).toContain('stableswap');
  });

  it('refuses a pool too shallow to believe', () => {
    const shallow = { ...METAXPR, pool2: { quantity: '19000000.0000 XPR', contract: 'eosio.token' } };
    const { usd, reason } = metalUsdPrice(100, poolFrom(shallow), 0.002);
    expect(usd).toBeNull();
    expect(reason).toContain('Too little liquidity');
  });

  it('refuses when the XPR price is missing, rather than valuing at zero', () => {
    const { usd, reason } = metalUsdPrice(100, poolFrom(METAXPR), null);
    expect(usd).toBeNull();
    expect(reason).toBe('no XPR price to convert against');
  });

  it('never treats a refusal as a zero price', () => {
    for (const price of [
      metalUsdPrice(500_000, poolFrom(METAXPR), 0.002),
      metalUsdPrice(100, undefined, 0.002),
      metalUsdPrice(100, poolFrom(METAXPR), null),
    ]) {
      expect(price.usd).not.toBe(0);
      expect(price.reason).toBeTruthy();
    }
  });

  it('does not confuse METAL on xtokens with a lookalike from another issuer', () => {
    const impostor = {
      ...METAXPR,
      pool1: { quantity: '1.00000000 METAL', contract: 'fake.token' },
    };
    expect(poolFrom(impostor)).toBeUndefined();
  });
});
