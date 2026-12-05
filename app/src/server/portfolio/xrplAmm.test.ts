import { describe, expect, it } from 'vitest';

import { ammSnapshotAssets, decodeXrplCurrency } from './xrplAmm';
import type { XrpAmmPool, XrpAmmPosition } from '@/shared/portfolio';

function pool(overrides: Partial<XrpAmmPool> = {}): XrpAmmPool {
  const side = { symbol: 'XRP', issuer: null, poolAmount: 1_000, yourAmount: 100 };
  return {
    ammAccount: 'rAMM',
    lpCurrency: '03abc',
    pair: 'XRP / SOLO',
    side1: side,
    side2: { symbol: 'SOLO', issuer: 'rSOLO', poolAmount: 5_000, yourAmount: 500 },
    lpBalance: 10,
    lpTotalSupply: 100,
    share: 0.1,
    tradingFeePct: 0.5,
    xrpEquivalent: 200,
    valueUsd: null,
    ...overrides,
  };
}

function position(overrides: Partial<XrpAmmPosition> = {}): XrpAmmPosition {
  return {
    walletId: 'w1',
    label: 'Main',
    address: 'rMain',
    pools: [pool()],
    unreadablePools: 0,
    error: null,
    ...overrides,
  };
}

describe('ammSnapshotAssets', () => {
  it('records the anchored pools as one XRP-equivalent row', () => {
    const assets = ammSnapshotAssets([position()], 0.5);
    expect(assets).toEqual([{ symbol: 'Pooled XRP', quantity: 200, priceUsd: 0.5 }]);
  });

  /*
   * The bug this series was lost to. An XPM/XMEME pool has no XRP leg and never
   * will, and it used to suppress every other pool's measurement with it.
   */
  it('skips a pool with no XRP side instead of refusing the whole day', () => {
    const assets = ammSnapshotAssets(
      [position({ pools: [pool(), pool({ pair: 'XPM / XMEME', xrpEquivalent: null })] })],
      0.5
    );
    expect(assets).toEqual([{ symbol: 'Pooled XRP', quantity: 200, priceUsd: 0.5 }]);
  });

  it('still records when every pool is unanchored, as a zero-pool position', () => {
    const assets = ammSnapshotAssets(
      [position({ pools: [pool({ xrpEquivalent: null })] })],
      0.5
    );
    expect(assets).toEqual([{ symbol: 'Pooled XRP', quantity: 0, priceUsd: 0.5 }]);
  });

  /*
   * The opposite case, and the reason skipping is not applied to everything: a
   * pool that failed to answer still exists, so recording the total without it
   * would log a fall today and an equal jump tomorrow.
   */
  it('refuses the day when a pool would not answer', () => {
    expect(ammSnapshotAssets([position({ unreadablePools: 1 })], 0.5)).toBeNull();
  });

  it('refuses the day when an account failed', () => {
    expect(ammSnapshotAssets([position({ error: 'timeout' })], 0.5)).toBeNull();
  });

  it('adds up across accounts', () => {
    const assets = ammSnapshotAssets(
      [position(), position({ walletId: 'w2', pools: [pool({ xrpEquivalent: 50 })] })],
      null
    );
    expect(assets).toEqual([{ symbol: 'Pooled XRP', quantity: 250, priceUsd: null }]);
  });

  it('records without a price rather than refusing', () => {
    expect(ammSnapshotAssets([position()], null)?.[0].priceUsd).toBeNull();
  });
});

describe('decodeXrplCurrency', () => {
  it('leaves a three-character code alone', () => {
    expect(decodeXrplCurrency('XRP')).toBe('XRP');
  });

  it('reads a padded ASCII code', () => {
    expect(decodeXrplCurrency('534F4C4F00000000000000000000000000000000')).toBe('SOLO');
  });

  it('leaves an LP token code as hex, since it is a hash and not a name', () => {
    const lp = '03' + 'a'.repeat(38);
    expect(decodeXrplCurrency(lp)).toBe(lp);
  });
});
