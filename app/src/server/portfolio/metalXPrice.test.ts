/**
 * LOAN pricing from the Metal X pool.
 *
 * The `XPRLOAN` fixture below is an invented `proton.swaps` `pools` row in the
 * on-chain shape — string quantities, `"8,XPRLOAN"` symbol form, contract names
 * and all — because every field in it is a decode that could quietly change
 * shape. The other fixtures are that row with one thing broken. Amounts are
 * round demo reserves, not a live pool snapshot.
 *
 * Most of these tests assert a *refusal*, which is the point: the whole value of
 * this module over a ticker search is that it declines to answer when it cannot
 * answer honestly, and a decline that silently becomes a number is the exact
 * failure it exists to prevent.
 */

import { describe, expect, it } from 'vitest';

import {
  loanToXpr,
  maxPriceableAmount,
  maxPriceableLoan,
  poolPricesFromRows,
  poolUsdPrice,
  priceFromPoolRows,
  tokenToXpr,
  xprPoolKey,
  type LoanPrice,
} from './metalXPrice';

/** Invented XPR<>LOAN pool in the on-chain row shape. */
const XPRLOAN = {
  lt_symbol: '8,XPRLOAN',
  pool1: { quantity: '500000000.0000 XPR', contract: 'eosio.token' },
  pool2: { quantity: '2500000000.0000 LOAN', contract: 'loan.token' },
  amplifier: 0,
  memo: 'XPR<>LOAN',
};

/** A pool with no LOAN in it, so the scan has something to skip past. */
const METAXPR = {
  lt_symbol: '8,METAXPR',
  pool1: { quantity: '500000.00000000 METAL', contract: 'xtokens' },
  pool2: { quantity: '25000000.0000 XPR', contract: 'eosio.token' },
  amplifier: 0,
  memo: 'METAL<>XPR',
};

describe('reading LOAN from the pool', () => {
  it('quotes the reserve ratio, and finds the pool past unrelated ones', () => {
    const price = priceFromPoolRows([METAXPR, XPRLOAN]);
    expect(price.reason).toBeNull();
    // 500,000,000 / 2,500,000,000
    expect(price.xprPerLoan).toBeCloseTo(0.2, 8);
    expect(price.pool).toBe('XPR<>LOAN');
    expect(price.loanReserve).toBeCloseTo(2_500_000_000, 3);
    expect(price.xprReserve).toBeCloseTo(500_000_000, 4);
  });

  it('has no price when no pool quotes LOAN', () => {
    const price = priceFromPoolRows([METAXPR]);
    expect(price.xprPerLoan).toBeNull();
    expect(price.reason).toBe('No Metal X pool quotes LOAN.');
  });

  it('ignores a LOAN from the wrong contract', () => {
    // An Antelope symbol is not an identity. Anyone may issue `LOAN`, and this
    // impostor's ratio would read 1000x high.
    const impostor = {
      ...XPRLOAN,
      pool2: { quantity: '2500000.0000 LOAN', contract: 'scam.token' },
    };
    expect(priceFromPoolRows([impostor]).xprPerLoan).toBeNull();
  });

  it('ignores an XPR leg from the wrong contract', () => {
    const wrapped = {
      ...XPRLOAN,
      pool1: { quantity: '500000000.0000 XPR', contract: 'xtokens' },
    };
    expect(priceFromPoolRows([wrapped]).xprPerLoan).toBeNull();
  });

  it('refuses a stableswap pool, whose mid is not its reserve ratio', () => {
    const price = priceFromPoolRows([{ ...XPRLOAN, amplifier: 5000 }]);
    expect(price.xprPerLoan).toBeNull();
    expect(price.reason).toMatch(/stableswap/);
    // Still names the pool it refused, so the UI can say which.
    expect(price.pool).toBe('XPR<>LOAN');
  });

  it('refuses a pool drained on one side', () => {
    const price = priceFromPoolRows([
      { ...XPRLOAN, pool2: { quantity: '0.0000 LOAN', contract: 'loan.token' } },
    ]);
    expect(price.xprPerLoan).toBeNull();
    expect(price.reason).toMatch(/empty on one side/);
  });

  it('refuses a pool too shallow to price against', () => {
    const price = priceFromPoolRows([
      {
        ...XPRLOAN,
        pool1: { quantity: '19999999.0000 XPR', contract: 'eosio.token' },
      },
    ]);
    expect(price.xprPerLoan).toBeNull();
    expect(price.reason).toMatch(/Too little liquidity/);
  });

  it('never answers zero — the refusal is null', () => {
    // Zero would be a claim that the tokens are worthless. They are not; this
    // app just cannot say what they are worth.
    for (const price of [
      priceFromPoolRows([]),
      priceFromPoolRows([{ ...XPRLOAN, amplifier: 5000 }]),
    ]) {
      expect(price.xprPerLoan).not.toBe(0);
      expect(price.xprPerLoan).toBeNull();
      expect(price.reason).toBeTruthy();
    }
  });
});

describe('converting a LOAN amount to XPR', () => {
  const price = priceFromPoolRows([XPRLOAN]);
  const unpriced: LoanPrice = priceFromPoolRows([]);

  it('prices a pending reward', () => {
    // Invented pending-reward size, well under the 2% cap.
    expect(loanToXpr(5_000, price)).toBeCloseTo(1_000, 2);
  });

  it('prices a sample locked position', () => {
    // 1,000,000 locked, i.e. 0.04% of the reserve.
    expect(loanToXpr(1_000_000, price)).toBeCloseTo(200_000, 2);
  });

  it('returns null when there is no price, rather than zero', () => {
    expect(loanToXpr(1_000, unpriced)).toBeNull();
  });

  it('refuses an amount too large for the pool to have priced it', () => {
    // Above 2% of the reserve the mid stops describing what could be sold.
    expect(maxPriceableLoan(price)).toBeCloseTo(50_000_000, 2);
    expect(loanToXpr(maxPriceableLoan(price) - 1, price)).not.toBeNull();
    expect(loanToXpr(maxPriceableLoan(price) + 1, price)).toBeNull();
  });

  it('refuses nonsense amounts', () => {
    expect(loanToXpr(0, price)).toBeNull();
    expect(loanToXpr(-5, price)).toBeNull();
    expect(loanToXpr(Number.NaN, price)).toBeNull();
    expect(loanToXpr(Number.POSITIVE_INFINITY, price)).toBeNull();
  });
});

/* ------------------------------------------- every token, not just LOAN --- */

/**
 * Slice 78. The reward tokens the farms actually pay — LOAN on `loan.token` and
 * METAL on `xtokens` — plus `STRX`, which is the example of a token quoted
 * only by a pool too shallow to price against. Depths below are invented
 * demo reserves.
 */
const METAL_XPR = {
  lt_symbol: '8,METAXPR',
  pool1: { quantity: '10000000.00000000 METAL', contract: 'xtokens' },
  pool2: { quantity: '400000000.0000 XPR', contract: 'eosio.token' },
  amplifier: 0,
  memo: 'METAL<>XPR',
};

const STRX_XPR = {
  lt_symbol: '8,XPRSTRX',
  pool1: { quantity: '5000000.0000 XPR', contract: 'eosio.token' },
  pool2: { quantity: '12000000.0000 STRX', contract: 'storex' },
  amplifier: 0,
  memo: 'XPR<>STRX',
};

/** No XPR leg at all — the XPM/XMEME case, one chain over. */
const NO_XPR_LEG = {
  lt_symbol: '8,METAXMD',
  pool1: { quantity: '150000.0000 METAL', contract: 'xtokens' },
  pool2: { quantity: '250000.0000 XMD', contract: 'xmd.token' },
  amplifier: 0,
  memo: 'METAL<>XMD',
};

describe('quoting any token Metal X pairs with XPR', () => {
  const prices = poolPricesFromRows([METAL_XPR, STRX_XPR, XPRLOAN, NO_XPR_LEG]);

  it('quotes each token from its own pool ratio', () => {
    const metal = prices.get(xprPoolKey('METAL', 'xtokens'));
    expect(metal?.xprPerToken).toBeCloseTo(40, 6);
    expect(metal?.reason).toBeNull();
    expect(metal?.pool).toBe('METAL<>XPR');

    const loan = prices.get(xprPoolKey('LOAN', 'loan.token'));
    expect(loan?.xprPerToken).toBeCloseTo(0.2, 8);
  });

  it('skips a pool with no XPR leg rather than guessing which side prices which', () => {
    expect(prices.get(xprPoolKey('XMD', 'xmd.token'))).toBeUndefined();
    // And METAL is still the *XPR* pool's METAL, not this pool's.
    expect(prices.get(xprPoolKey('METAL', 'xtokens'))?.pool).toBe('METAL<>XPR');
  });

  it('refuses a shallow pool but keeps its depth, so a caller can say how shallow', () => {
    const strx = prices.get(xprPoolKey('STRX', 'storex'));
    expect(strx?.xprPerToken).toBeNull();
    expect(strx?.reason).toMatch(/Too little liquidity/);
    // The reserves survive the refusal — 5M XPR against a 20M floor.
    expect(strx?.xprReserve).toBeCloseTo(5_000_000, 4);
    expect(strx?.tokenReserve).toBeCloseTo(12_000_000, 4);
  });

  it('keeps the same symbol from two issuers apart', () => {
    const impostor = {
      ...METAL_XPR,
      pool1: { quantity: '10.00000000 METAL', contract: 'scam.token' },
      memo: 'METAL<>XPR',
    };
    const both = poolPricesFromRows([METAL_XPR, impostor]);
    expect(both.get(xprPoolKey('METAL', 'xtokens'))?.tokenReserve).toBeCloseTo(10_000_000, 4);
    expect(both.get(xprPoolKey('METAL', 'scam.token'))?.tokenReserve).toBeCloseTo(10, 8);
  });

  it('prefers a real quote over a refusal, and the deeper of two quotes', () => {
    const shallow = {
      ...METAL_XPR,
      pool2: { quantity: '19999999.0000 XPR', contract: 'eosio.token' },
    };
    // Either order, same answer: the quote wins over the refusal.
    for (const rows of [[shallow, METAL_XPR], [METAL_XPR, shallow]]) {
      const one = poolPricesFromRows(rows).get(xprPoolKey('METAL', 'xtokens'));
      expect(one?.xprPerToken).toBeCloseTo(40, 6);
    }

    const deeper = {
      ...METAL_XPR,
      pool2: { quantity: '800000000.0000 XPR', contract: 'eosio.token' },
    };
    const best = poolPricesFromRows([METAL_XPR, deeper]).get(xprPoolKey('METAL', 'xtokens'));
    expect(best?.xprReserve).toBeCloseTo(800_000_000, 4);
  });

  it('refuses a stableswap pool for any token, not just LOAN', () => {
    const amplified = poolPricesFromRows([{ ...METAL_XPR, amplifier: 5000 }]);
    const metal = amplified.get(xprPoolKey('METAL', 'xtokens'));
    expect(metal?.xprPerToken).toBeNull();
    expect(metal?.reason).toMatch(/stableswap/);
  });

  it('agrees with the LOAN-specific reader on the same rows', () => {
    const loan = priceFromPoolRows([METAL_XPR, STRX_XPR, XPRLOAN]);
    expect(loan.xprPerLoan).toBe(prices.get(xprPoolKey('LOAN', 'loan.token'))?.xprPerToken);
    expect(loan.loanReserve).toBe(prices.get(xprPoolKey('LOAN', 'loan.token'))?.tokenReserve);
  });
});

describe('converting a farm reward to XPR', () => {
  const prices = poolPricesFromRows([METAL_XPR, STRX_XPR, XPRLOAN]);
  const metal = prices.get(xprPoolKey('METAL', 'xtokens'));

  it('prices a sample METAL reward', () => {
    // Invented pending METAXPR farm reward.
    expect(tokenToXpr(200, metal)).toBeCloseTo(8_000, 3);
  });

  it('prices a sample LOAN reward', () => {
    // Invented pending LOAN reward, well under the 2% cap.
    const loan = prices.get(xprPoolKey('LOAN', 'loan.token'));
    expect(tokenToXpr(20_000, loan)).toBeCloseTo(4_000, 3);
  });

  it('returns null for a token no pool quotes, rather than zero', () => {
    expect(tokenToXpr(100, prices.get(xprPoolKey('SNIPS', 'snipcoins')))).toBeNull();
    expect(tokenToXpr(100, undefined)).toBeNull();
  });

  it('returns null for a token whose only pool was refused', () => {
    expect(tokenToXpr(100, prices.get(xprPoolKey('STRX', 'storex')))).toBeNull();
  });

  it('refuses a reward larger than its pool can price', () => {
    expect(maxPriceableAmount(metal!)).toBeCloseTo(200_000, 4);
    expect(tokenToXpr(199_999, metal)).not.toBeNull();
    expect(tokenToXpr(200_001, metal)).toBeNull();
  });
});

/* --------------------------------------------- LOAN in dollars, slice 97 --- */

/**
 * Locked LOAN and pending LOAN are stored as LOAN now, which means a USD per
 * unit figure has to come out of this module rather than an XPR one. These
 * assert the arithmetic on the fixture pool and — mostly — the refusals, since a
 * refusal that turns into a number is what would put a wrong dollar figure on a
 * seven-figure locked position.
 */
describe('pricing LOAN in USD', () => {
  const prices = poolPricesFromRows([METAL_XPR, STRX_XPR, XPRLOAN]);
  const loan = prices.get(xprPoolKey('LOAN', 'loan.token'));
  const XPR_USD = 0.0021;

  it('is the pool mid times the XPR quote', () => {
    const { usd, reason } = poolUsdPrice('LOAN', 1_000_000, loan, XPR_USD);
    expect(reason).toBeNull();
    // 0.2 XPR per LOAN at this fixture's depths, so $0.00042.
    expect(usd).toBeCloseTo(0.2 * XPR_USD, 8);
  });

  it('gives the same unit price whatever the position size', () => {
    // The guard is about size; the price it clears at is not. A holder with one
    // LOAN and a holder with a million see the same number until the guard bites.
    const one = poolUsdPrice('LOAN', 1, loan, XPR_USD).usd;
    const many = poolUsdPrice('LOAN', 1_000_000, loan, XPR_USD).usd;
    expect(one).toBeCloseTo(many!, 12);
  });

  it('refuses a position larger than the pool can quote, and says how large', () => {
    const cap = maxPriceableAmount(loan!);
    const { usd, reason } = poolUsdPrice('LOAN', cap + 1, loan, XPR_USD);
    expect(usd).toBeNull();
    expect(reason).toContain('LOAN');
  });

  it('refuses without an XPR quote rather than valuing LOAN at nothing', () => {
    const { usd, reason } = poolUsdPrice('LOAN', 1000, loan, null);
    expect(usd).toBeNull();
    expect(reason).toBe('no XPR price to convert against');
  });

  it('refuses when the pool itself was refused', () => {
    const refused = poolPricesFromRows([{ ...XPRLOAN, amplifier: 5000 }]);
    const { usd, reason } = poolUsdPrice(
      'LOAN',
      1000,
      refused.get(xprPoolKey('LOAN', 'loan.token')),
      XPR_USD
    );
    expect(usd).toBeNull();
    expect(reason).toMatch(/stableswap/);
  });
});
