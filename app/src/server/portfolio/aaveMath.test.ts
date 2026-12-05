/**
 * Tests for the Aave decoding, written because none of these failures throw.
 *
 * The reserve bitmap is the sharpest edge. Two bits per reserve, and if the
 * borrowing and collateral bits are read the wrong way round, every deposit
 * becomes a loan and every loan a deposit — a net worth that is wrong by twice
 * the position size, with no error anywhere. An account that
 * supplies five reserves and borrows two is the shape that matters: the swapped
 * reading would have looked entirely plausible.
 *
 * The fixtures below are made-up `eth_call` returns, ABI-encoded the way Aave's
 * contracts encode them, so these assert the decoding rather than my
 * understanding of it.
 */

import { describe, expect, it } from 'vitest';

import {
  decodeAccountSummary,
  decodeAddressArray,
  decodeString,
  decodeUserConfiguration,
  decodeUserReserve,
  padAddress,
  scale,
  wordAsAddress,
  wordAsBigInt,
} from './aaveMath';

/** An example `getUserReserveData(WETH, <user>)` return: 40 WETH supplied, as collateral. */
const WETH_RESERVE =
  '0x0000000000000000000000000000000000000000000000022b1c8c1227a00000' +
  '0000000000000000000000000000000000000000000000000000000000000000'.repeat(5) +
  '0000000000000000000000000000000000000000033b2e3c9fd0803ce8000000' +
  '0000000000000000000000000000000000000000000000000000000000000000' +
  '0000000000000000000000000000000000000000000000000000000000000001';

/** An example `getUserAccountData(<user>)` return: $200,000.00 collateral, $50,000.00 debt. */
const ACCOUNT_DATA =
  '0x' +
  [
    20000000000000n, // collateral, 8 decimals — $200,000.00
    5000000000000n, // debt — $50,000.00
    8000000000000n, // available borrows
    8000n, // liquidation threshold, bps
    7000n, // ltv, bps
    3200000000000000000n, // health factor, 18 decimals
  ]
    .map((v) => v.toString(16).padStart(64, '0'))
    .join('');

describe('the reserve bitmap', () => {
  it('reads an example account: five reserves supplied, two borrowed', () => {
    // An example `getUserConfiguration` value: five collateral reserves and
    // two borrowed ones.
    let bitmap = 0n;
    for (const i of [0, 2, 3, 6, 8]) bitmap |= 1n << BigInt(i * 2 + 1); // collateral
    for (const i of [8, 20]) bitmap |= 1n << BigInt(i * 2); // borrowing

    const used = decodeUserConfiguration(bitmap, 67);

    expect(used.map((u) => u.index)).toEqual([0, 2, 3, 6, 8, 20]);
    expect(used.filter((u) => u.collateral).map((u) => u.index)).toEqual([0, 2, 3, 6, 8]);
    expect(used.filter((u) => u.borrowing).map((u) => u.index)).toEqual([8, 20]);
  });

  it('does not confuse the borrowing bit with the collateral bit', () => {
    // Reserve 3, borrowing only. If the two bits were swapped this would read as
    // collateral, and a loan would be counted as an asset.
    const [use] = decodeUserConfiguration(1n << 6n, 10);
    expect(use).toEqual({ index: 3, borrowing: true, collateral: false });

    const [other] = decodeUserConfiguration(1n << 7n, 10);
    expect(other).toEqual({ index: 3, borrowing: false, collateral: true });
  });

  it('is empty for an address that has never touched Aave', () => {
    // The common case, and the one that must cost a single RPC call.
    expect(decodeUserConfiguration(0n, 67)).toEqual([]);
  });

  it('ignores bits past the end of the reserve list', () => {
    // A reserve can be dropped from the list while a user's bit lingers; reading
    // past the array would index `undefined` and crash the whole sync.
    expect(decodeUserConfiguration(1n << 200n, 67)).toEqual([]);
  });

  it('handles a reserve at the top of the range', () => {
    // Bit 132 is 2*66, so borrowing from the last reserve; 133 is its
    // collateral bit. Nothing about the packing changes at the end of the range.
    expect(decodeUserConfiguration(1n << 132n, 67)).toEqual([
      { index: 66, borrowing: true, collateral: false },
    ]);
    expect(decodeUserConfiguration(1n << 133n, 67)).toEqual([
      { index: 66, borrowing: false, collateral: true },
    ]);
  });
});

describe('user reserve data', () => {
  it('decodes an example WETH position', () => {
    const { supplied, debt, usedAsCollateral } = decodeUserReserve(WETH_RESERVE, 18);
    expect(supplied).toBeCloseTo(40, 6);
    expect(debt).toBe(0);
    expect(usedAsCollateral).toBe(true);
  });

  it('adds stable and variable debt together', () => {
    // Stable-rate borrowing is retired, so reading only the variable word is
    // right today and silently short for anyone holding a legacy stable loan.
    const data =
      '0x' +
      [0n, 1_000_000n, 2_500_000n, 0n, 0n, 0n, 0n, 0n, 0n]
        .map((v) => v.toString(16).padStart(64, '0'))
        .join('');
    expect(decodeUserReserve(data, 6).debt).toBe(3.5);
  });

  it('respects the reserve\u2019s own decimals, not 18', () => {
    const raw = 350_000_000_000n; // 350,000 USDC at 6 decimals
    const data = '0x' + raw.toString(16).padStart(64, '0') + '0'.repeat(64 * 8);
    expect(decodeUserReserve(data, 6).supplied).toBeCloseTo(350000, 4);
    // The same bytes read as 18 decimals understate the position by a factor of
    // a trillion — 350k dollars becoming a third of a millionth of one.
    expect(decodeUserReserve(data, 18).supplied).toBeLessThan(1e-6);
  });
});

describe('the account summary', () => {
  it('decodes an example aggregate in its 8-decimal USD base', () => {
    const s = decodeAccountSummary(ACCOUNT_DATA);
    expect(s.collateralUsd).toBeCloseTo(200000, 2);
    expect(s.debtUsd).toBeCloseTo(50000, 2);
    expect(s.ltvPct).toBeCloseTo(70, 2);
    expect(s.liquidationThresholdPct).toBeCloseTo(80, 2);
    expect(s.healthFactor).toBeCloseTo(3.2, 4);
  });

  it('reports no health factor at all when there is no debt', () => {
    // The protocol returns uint256 max here. As a number that is 1.16e59, and
    // rendering it in a field a reader scans for reassurance is worse than
    // rendering nothing: it is unreadable, and it is not a health factor.
    const data =
      '0x' +
      '0'.repeat(64 * 5) +
      ((1n << 256n) - 1n).toString(16).padStart(64, '0');
    const s = decodeAccountSummary(data);
    expect(s.healthFactor).toBeNull();
    expect(s.debtUsd).toBe(0);
  });
});

describe('scaling', () => {
  it('keeps every digit of a debt too large for a double', () => {
    // 500,000.123456789012 GHO — the kind of borrowing that this whole file exists
    // because of. `Number(raw) / 1e18` loses the tail.
    const raw = 500_000_123_456_789_012_000_000n;
    expect(scale(raw, 18)).toBeCloseTo(500000.123457, 6);
  });

  it('is exact on whole units', () => {
    expect(scale(10n ** 18n, 18)).toBe(1);
    expect(scale(0n, 18)).toBe(0);
  });

  it('refuses an implausible decimals value rather than returning nonsense', () => {
    expect(scale(10n ** 18n, -1)).toBe(0);
    expect(scale(10n ** 18n, 99)).toBe(0);
  });
});

describe('string and array decoding', () => {
  it('decodes GHO\u2019s symbol from the real return', () => {
    const data =
      '0x0000000000000000000000000000000000000000000000000000000000000020' +
      '0000000000000000000000000000000000000000000000000000000000000003' +
      '47484f0000000000000000000000000000000000000000000000000000000000';
    expect(decodeString(data)).toBe('GHO');
  });

  it('returns nothing for a bytes32-style symbol rather than a garbled label', () => {
    // Some pre-ERC-20-final tokens return a padded bytes32 here. Decoded as a
    // dynamic string it is noise, and noise in a label is how a phishing name
    // reaches a page.
    const data = '0x' + Buffer.from('MKR').toString('hex').padEnd(64, '0');
    expect(decodeString(data)).toBe('');
  });

  it('rejects control characters in a symbol', () => {
    const data =
      '0x0000000000000000000000000000000000000000000000000000000000000020' +
      '0000000000000000000000000000000000000000000000000000000000000003' +
      '410041'.padEnd(64, '0');
    expect(decodeString(data)).toBe('');
  });

  it('decodes the reserve list and finds GHO at index 20', () => {
    const addresses = Array.from({ length: 21 }, (_, i) =>
      i === 20 ? '0x40d16fc0246ad3160ccc09b8d0d3a2cd28ae6c2f' : `0x${String(i).padStart(40, '0')}`
    );
    const data =
      '0x' +
      (32n).toString(16).padStart(64, '0') +
      BigInt(addresses.length).toString(16).padStart(64, '0') +
      addresses.map((a) => padAddress(a)).join('');

    const decoded = decodeAddressArray(data);
    expect(decoded).toHaveLength(21);
    expect(decoded[20]).toBe('0x40d16fc0246ad3160ccc09b8d0d3a2cd28ae6c2f');
  });

  it('survives a truncated array instead of inventing addresses', () => {
    const data =
      '0x' +
      (32n).toString(16).padStart(64, '0') +
      (5n).toString(16).padStart(64, '0') +
      padAddress('0x1111111111111111111111111111111111111111');
    expect(decodeAddressArray(data)).toEqual(['0x1111111111111111111111111111111111111111']);
  });
});

describe('word helpers', () => {
  it('reads an address out of its left-padded word', () => {
    const data = '0x' + padAddress('0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2');
    expect(wordAsAddress(data, 0)).toBe('0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2');
  });

  it('returns zero for a short or malformed word rather than throwing', () => {
    // An RPC that answers `0x` on a reverted call must not take the sync down.
    expect(wordAsBigInt('0x', 0)).toBe(0n);
    expect(wordAsBigInt('0xabc', 0)).toBe(0n);
    expect(wordAsBigInt('0x' + '0'.repeat(64), 5)).toBe(0n);
  });

  it('round-trips an address through padding', () => {
    expect(padAddress('0xAbC0000000000000000000000000000000000001')).toBe(
      '000000000000000000000000abc0000000000000000000000000000000000001'
    );
  });
});
