import { describe, expect, it } from 'vitest';

import type { DefiActionItem } from './defiActionItems';
import {
  buildDefiSnapshot,
  countAavePositions,
  countFlarePositions,
  countXprPositions,
  countXrpPositions,
  flareGrowthAsDefiGrowth,
  latestTotalUsd,
  type DefiChainFacts,
} from './defiSnapshot';
import type {
  AaveWalletPosition,
  DefiHistory,
  FlareGrowth,
  FlareStakingPosition,
  FlareStakingOverview,
  XprDefiOverview,
  XrpDefiOverview,
} from './portfolio';

function item(chain: DefiActionItem['chain'], id: string): DefiActionItem {
  return { id, chain, severity: 'warning', headline: 'x', href: '/defi' };
}

function facts(overrides: Partial<DefiChainFacts> & Pick<DefiChainFacts, 'chain'>) {
  return { totalUsd: 100, positionCount: 1, growth: null, ...overrides };
}

describe('latestTotalUsd', () => {
  it('takes the newest recorded day, not the largest', () => {
    const history = {
      points: [
        { day: '2026-01-01', takenAt: '', assets: [], totalUsd: 900 },
        { day: '2026-01-02', takenAt: '', assets: [], totalUsd: 400 },
      ],
      totalDays: 2,
      growth: null,
    } as unknown as DefiHistory;
    expect(latestTotalUsd(history)).toBe(400);
  });

  it('stays null when the newest day had no price, and with no history at all', () => {
    const history = {
      points: [
        { day: '2026-01-01', takenAt: '', assets: [], totalUsd: 900 },
        { day: '2026-01-02', takenAt: '', assets: [], totalUsd: null },
      ],
      totalDays: 2,
      growth: null,
    } as unknown as DefiHistory;
    expect(latestTotalUsd(history)).toBeNull();
    expect(latestTotalUsd(null)).toBeNull();
    expect(latestTotalUsd({ points: [], totalDays: 0, growth: null })).toBeNull();
  });
});

describe('flareGrowthAsDefiGrowth', () => {
  const growth: FlareGrowth = {
    spanDays: 7,
    from: '2026-01-01',
    to: '2026-01-08',
    flrDelta: 12,
    fxrpDelta: -40,
    quantityUsd: 3,
    priceUsd: -1,
    totalUsd: 2,
    totalPct: 0.5,
  };

  it('carries the combined dollar split through and leaves per-asset dollars null', () => {
    const mapped = flareGrowthAsDefiGrowth(growth);
    expect(mapped?.quantityUsd).toBe(3);
    expect(mapped?.priceUsd).toBe(-1);
    expect(mapped?.totalUsd).toBe(2);
    // Apportioning a combined figure between FLR and FXRP would be invented.
    expect(mapped?.assets.every((asset) => asset.quantityUsd === null)).toBe(true);
  });

  it('leads with the largest absolute token move and drops the unmoved', () => {
    const mapped = flareGrowthAsDefiGrowth(growth);
    expect(mapped?.assets.map((asset) => asset.symbol)).toEqual(['FXRP', 'FLR']);

    const onlyFlr = flareGrowthAsDefiGrowth({ ...growth, fxrpDelta: 0 });
    expect(onlyFlr?.assets.map((asset) => asset.symbol)).toEqual(['FLR']);
  });

  it('is null with no growth', () => {
    expect(flareGrowthAsDefiGrowth(null)).toBeNull();
  });
});

describe('position counts', () => {
  it('counts Flare positions as jobs capital is doing, not as balances', () => {
    const position = {
      delegates: [{}, {}],
      validatorStakes: [{}],
      fxrpVaults: [{}],
      fassetPools: [],
      sflr: 10,
      /* Wrapped and unwrapped FLR are wallet balances; counting them would give
         every Flare wallet a position it does not have. */
      flr: 5000,
      wflr: 5000,
    } as unknown as FlareStakingPosition;

    const overview = {
      positions: [position],
      pools: { wallets: [{ positions: [{}, {}] }] },
    } as unknown as FlareStakingOverview;

    expect(countFlarePositions(overview)).toBe(7);
    expect(countFlarePositions(null)).toBe(0);
  });

  it('counts Kinetic market rows, and survives lending being unread', () => {
    const base = {
      positions: [],
      pools: { wallets: [] },
    } as unknown as FlareStakingOverview;

    /* Null means the lending read failed, not that there is no lending — it
       must not throw, and must not invent a count either. */
    expect(countFlarePositions({ ...base, kinetic: null })).toBe(0);

    const withKinetic = {
      ...base,
      kinetic: {
        positions: [
          { groups: [{ rows: [{}, {}] }, { rows: [{}] }] },
          { groups: [{ rows: [{}] }] },
        ],
      },
    } as unknown as FlareStakingOverview;

    expect(countFlarePositions(withKinetic)).toBe(4);
  });

  it('counts XPR lending on quantities, so an unpriced deposit still counts', () => {
    const overview = {
      positions: [
        {
          markets: [
            { supplied: 100, borrowed: 0, suppliedUsd: null, borrowedUsd: null },
            { supplied: 0, borrowed: 50 },
            { supplied: 0, borrowed: 0 },
          ],
        },
      ],
      staking: { accounts: [{ stakedXpr: 1 }, { stakedXpr: 0 }] },
      farms: { positions: [{ stakes: [{ staked: 5 }, { staked: 0 }] }] },
      loanStaking: { positions: [{ locks: [{}, {}] }] },
      snipverse: { accounts: [] },
    } as unknown as XprDefiOverview;

    expect(countXprPositions(overview)).toBe(6);
    expect(countXprPositions(null)).toBe(0);
  });

  it('counts a staked SNIPS account, and not one that merely holds SNIPS', () => {
    const overview = {
      positions: [],
      staking: { accounts: [] },
      farms: { positions: [] },
      loanStaking: { positions: [] },
      snipverse: {
        accounts: [
          { liquid: 12_000, staked: 1_200_000 },
          { liquid: 500, staked: 0 },
        ],
      },
    } as unknown as XprDefiOverview;

    expect(countXprPositions(overview)).toBe(1);
  });

  it('counts XRPL pools and Aave accounts carrying something', () => {
    const xrp = {
      positions: [{ pools: [{}, {}] }, { pools: [] }],
    } as unknown as XrpDefiOverview;
    expect(countXrpPositions(xrp)).toBe(2);
    expect(countXrpPositions(null)).toBe(0);

    const aave = [
      { collateralUsd: 100, debtUsd: 0 },
      { collateralUsd: 0, debtUsd: 50 },
      { collateralUsd: 0, debtUsd: 0 },
    ] as unknown as AaveWalletPosition[];
    expect(countAavePositions(aave)).toBe(2);
  });
});

describe('buildDefiSnapshot', () => {
  it('drops chains with no positions rather than showing an empty card', () => {
    const snapshot = buildDefiSnapshot(
      [
        facts({ chain: 'xpr', totalUsd: 500 }),
        facts({ chain: 'flare', positionCount: 0, totalUsd: 0 }),
        facts({ chain: 'xrp', positionCount: 0 }),
        facts({ chain: 'ethereum', positionCount: 0 }),
      ],
      [item('xpr', 'a')],
      []
    );

    expect(snapshot.chains).toHaveLength(1);
    expect(snapshot.chains[0].chain).toBe('xpr');
    expect(snapshot.chains[0].label).toBe('XPR Network');
    expect(snapshot.chains[0].href).toBe('/defi/xpr');
    expect(snapshot.chains[0].actionItemCount).toBe(1);
  });

  it('is entirely empty for an owner with no DeFi positions', () => {
    const snapshot = buildDefiSnapshot([facts({ chain: 'flare', positionCount: 0 })], [], []);
    expect(snapshot.chains).toEqual([]);
    expect(snapshot.actionItems).toEqual([]);
    expect(snapshot.unread).toEqual([]);
  });

  it('orders by footprint, with unpriced chains last and ties stable', () => {
    const snapshot = buildDefiSnapshot(
      [
        facts({ chain: 'xrp', totalUsd: null }),
        facts({ chain: 'flare', totalUsd: 300 }),
        facts({ chain: 'ethereum', totalUsd: null }),
        facts({ chain: 'xpr', totalUsd: 900 }),
      ],
      [],
      []
    );
    expect(snapshot.chains.map((chain) => chain.chain)).toEqual([
      'xpr',
      'flare',
      'ethereum',
      'xrp',
    ]);
  });

  it('counts action items per chain and drops any with no card to land on', () => {
    const snapshot = buildDefiSnapshot(
      [facts({ chain: 'xpr' }), facts({ chain: 'flare', positionCount: 0 })],
      [item('xpr', 'a'), item('xpr', 'b'), item('flare', 'c')],
      []
    );

    expect(snapshot.chains[0].actionItemCount).toBe(2);
    expect(snapshot.actionItems.map((entry) => entry.id)).toEqual(['a', 'b']);
  });

  it('reports a dropped item as an unread chain instead of losing it', () => {
    const snapshot = buildDefiSnapshot(
      [facts({ chain: 'xpr' }), facts({ chain: 'flare', positionCount: 0 })],
      [item('xpr', 'a'), item('flare', 'c')],
      []
    );

    expect(snapshot.actionItems.map((entry) => entry.id)).toEqual(['a']);
    expect(snapshot.unread).toEqual([{ chain: 'flare', whole: false }]);
  });

  it('keeps a reported whole failure whole when an item is also dropped', () => {
    const snapshot = buildDefiSnapshot(
      [facts({ chain: 'xpr' })],
      [item('flare', 'c')],
      [{ chain: 'flare', whole: true }]
    );

    expect(snapshot.unread).toEqual([{ chain: 'flare', whole: true }]);
  });

  it('carries unread chains through even with no cards and no items', () => {
    const snapshot = buildDefiSnapshot([], [], [{ chain: 'flare', whole: true }]);
    expect(snapshot.chains).toEqual([]);
    expect(snapshot.actionItems).toEqual([]);
    expect(snapshot.unread).toEqual([{ chain: 'flare', whole: true }]);
  });
});
