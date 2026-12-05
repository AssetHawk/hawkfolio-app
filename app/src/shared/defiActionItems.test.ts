import { describe, expect, it } from 'vitest';

import {
  deriveDefiActionItems,
  deriveUnreadChains,
  measuredStakingApyPct,
  sinceLabel,
  type DefiActionInput,
} from './defiActionItems';
import type {
  AaveWalletPosition,
  FlarePoolPosition,
  LoanLock,
  LoanStakingPosition,
  ProtonLoanPosition,
  SnipverseAccount,
  SnipverseOverview,
  XprStakingAccount,
  XprStakingOverview,
} from './portfolio';

/* Minimal, honest fixtures: every field the derivation reads is set explicitly,
   and the rest is filled with the zero the real readers would produce. */

function account(overrides: Partial<XprStakingAccount> = {}): XprStakingAccount {
  return {
    walletId: 'w1',
    label: 'Main',
    account: 'main.xpr',
    liquidXpr: 0,
    stakedXpr: 0,
    claimableXpr: 0,
    unstakingXpr: 0,
    unstakeReadyAt: null,
    qualified: true,
    producers: [],
    lastClaimAt: null,
    claimableFrom: null,
    measuredApyPct: null,
    measuredOverDays: null,
    totalXpr: 0,
    error: null,
    ...overrides,
  };
}

function staking(accounts: XprStakingAccount[]): XprStakingOverview {
  return { accounts, network: null, error: null };
}

function lending(overrides: Partial<ProtonLoanPosition> = {}): ProtonLoanPosition {
  return {
    walletId: 'w1',
    label: 'Main',
    account: 'main.xpr',
    markets: [],
    suppliedUsd: 1000,
    borrowedUsd: 300,
    netUsd: 700,
    borrowLimitUsd: 600,
    healthFactor: 2,
    borrowUsedPct: 50,
    collateralDrops: [],
    rewardsLoan: 0,
    error: null,
    ...overrides,
  };
}

function aave(overrides: Partial<AaveWalletPosition> = {}): AaveWalletPosition {
  return {
    walletId: 'w2',
    label: 'Ledger',
    address: '0xabc',
    reserves: [],
    collateralUsd: 1000,
    debtUsd: 400,
    availableBorrowsUsd: 200,
    ltvPct: 70,
    liquidationThresholdPct: 80,
    healthFactor: 2,
    unknownReserves: 0,
    error: null,
    ...overrides,
  };
}

function poolPosition(overrides: Partial<FlarePoolPosition> = {}): FlarePoolPosition {
  return {
    tokenId: '1',
    venue: 'SparkDEX',
    feePct: 0.3,
    token0: { symbol: 'WFLR', address: '0x0', amount: 1, fees: 0, valueUsd: null },
    token1: { symbol: 'USDT', address: '0x1', amount: 1, fees: 0, valueUsd: null },
    inRange: true,
    tickLower: -100,
    tickUpper: 100,
    currentTick: 0,
    valueUsd: 500,
    verified: true,
    ...overrides,
  };
}

function lock(overrides: Partial<LoanLock> = {}): LoanLock {
  return {
    index: 0,
    loan: 100,
    sloan: 200,
    multiplier: 2,
    lockedAt: '2025-01-01T00:00:00.000Z',
    unlocksAt: '2025-07-01T00:00:00.000Z',
    termDays: 181,
    daysRemaining: -30,
    unlockable: true,
    xprEquivalent: null,
    valueUsd: 25,
    ...overrides,
  };
}

function loanStaking(positions: Partial<LoanStakingPosition>[]) {
  return {
    positions: positions.map((position) => ({
      walletId: 'w1',
      label: 'Main',
      address: 'main.xpr',
      locks: [],
      totalLoan: 0,
      totalSloan: 0,
      unlockableLoan: 0,
      valueUsd: null,
      error: null,
      ...position,
    })),
    program: null,
    priced: true,
    error: null,
  };
}

function snipverse(accounts: Partial<SnipverseAccount>[]): SnipverseOverview {
  return {
    accounts: accounts.map((account) => ({
      walletId: 'w1',
      label: 'Main',
      account: 'main.xpr',
      liquid: 0,
      staked: 0,
      locked: 0,
      nextUnlockAt: null,
      unlockedSince: null,
      stakeCount: 0,
      rewards: 0,
      updatedAt: null,
      level: null,
      xprEquivalent: null,
      valueUsd: null,
      error: null,
      ...account,
    })),
    aprPct: null,
    minStakeDays: null,
    maxMultiplier: 4,
    suspended: false,
    price: { xprPerSnips: null, usdPerSnips: null, pool: 'SNIPS<>XPR', reason: null },
    priceHistory: [],
    countedInNetWorth: true,
    error: null,
  };
}

function input(overrides: Partial<DefiActionInput> = {}): DefiActionInput {
  return {
    xprStaking: null,
    loanStaking: null,
    snipverse: null,
    metalXLending: [],
    flarePools: null,
    aave: [],
    xprPriceUsd: null,
    ...overrides,
  };
}

describe('measuredStakingApyPct', () => {
  it('weights each measurement by the stake that produced it', () => {
    const rate = measuredStakingApyPct(
      staking([
        account({ stakedXpr: 1000, measuredApyPct: 10 }),
        account({ account: 'b.xpr', stakedXpr: 3000, measuredApyPct: 20 }),
      ])
    );
    expect(rate).toBeCloseTo(17.5, 9);
  });

  it('ignores unqualified accounts — they measured nothing, not a low rate', () => {
    const rate = measuredStakingApyPct(
      staking([
        account({ stakedXpr: 1000, measuredApyPct: 12 }),
        account({ account: 'b.xpr', stakedXpr: 9000, qualified: false, measuredApyPct: 0 }),
      ])
    );
    expect(rate).toBeCloseTo(12, 9);
  });

  it('is null with nothing measured yet, rather than zero', () => {
    expect(measuredStakingApyPct(staking([account({ stakedXpr: 1000 })]))).toBeNull();
    expect(measuredStakingApyPct(null)).toBeNull();
  });
});

describe('deriveDefiActionItems — not voting', () => {
  const idle = account({ account: 'idle.xpr', label: 'Cold', stakedXpr: 100_000, qualified: false });

  it('quantifies the lost reward from the owner’s own measured accounts', () => {
    const items = deriveDefiActionItems(
      input({
        xprStaking: staking([idle, account({ stakedXpr: 50_000, measuredApyPct: 12 })]),
        xprPriceUsd: 0.005,
      })
    );

    const item = items.find((entry) => entry.id === 'xpr:not_voting:idle.xpr');
    expect(item?.severity).toBe('warning');
    // 100,000 XPR at 12% is 12,000 a year, so 1,000 a month, $5.00 at half a cent.
    expect(item?.detail).toContain('1,000');
    expect(item?.detail).toContain('$5.00');
    expect(item?.href).toBe('/defi/xpr#xpr-staking');
  });

  it('stays qualitative when no qualified account has been measured', () => {
    const items = deriveDefiActionItems(input({ xprStaking: staking([idle]), xprPriceUsd: 0.005 }));
    expect(items).toHaveLength(1);
    expect(items[0].detail).toContain('earning nothing');
    expect(items[0].detail).not.toContain('a month');
  });

  it('names the position in XPR even with no price', () => {
    const items = deriveDefiActionItems(
      input({
        xprStaking: staking([idle, account({ stakedXpr: 50_000, measuredApyPct: 12 })]),
        xprPriceUsd: null,
      })
    );
    expect(items[0].detail).toContain('1,000 XPR a month');
    expect(items[0].detail).not.toContain('$');
  });

  it('says nothing about an account that votes, or one with no stake', () => {
    const items = deriveDefiActionItems(
      input({
        xprStaking: staking([
          account({ stakedXpr: 100_000 }),
          account({ account: 'empty.xpr', qualified: false }),
        ]),
      })
    );
    expect(items).toEqual([]);
  });
});

describe('deriveDefiActionItems — range and locks', () => {
  it('flags a verified out-of-range position and ignores an unverified one', () => {
    const items = deriveDefiActionItems(
      input({
        flarePools: {
          wallets: [
            {
              walletId: 'w1',
              label: 'Flare',
              address: '0xf',
              positions: [
                poolPosition({ tokenId: '7', inRange: false }),
                poolPosition({ tokenId: '8', inRange: false, verified: false }),
                poolPosition({ tokenId: '9' }),
              ],
              closedCount: 0,
              valueUsd: 1500,
              error: null,
            },
          ],
          unvaluedSymbols: [],
          unverifiedCount: 1,
          error: null,
        },
      })
    );

    expect(items.map((item) => item.id)).toEqual(['flare:pool_out_of_range:7']);
    expect(items[0].detail).toContain('$500.00 of liquidity');
    expect(items[0].href).toBe('/defi/flare#flare-pools');
  });

  it('dates an unlocked LOAN tranche from the term the contract recorded', () => {
    const items = deriveDefiActionItems(
      input({
        loanStaking: loanStaking([
          {
            unlockableLoan: 300,
            locks: [
              lock({ index: 0, unlocksAt: '2025-07-01T00:00:00.000Z' }),
              lock({ index: 1, unlocksAt: '2025-03-01T00:00:00.000Z' }),
              lock({ index: 2, unlockable: false, unlocksAt: '2026-01-01T00:00:00.000Z' }),
            ],
          },
        ]),
      })
    );

    expect(items).toHaveLength(1);
    expect(items[0].sinceIso).toBe('2025-03-01T00:00:00.000Z');
    expect(items[0].headline).toContain('300 LOAN');
    expect(items[0].detail).toContain('2 tranches');
    expect(items[0].detail).toContain('$50.00');
  });

  it('withholds the tranche value when one tranche could not be priced', () => {
    const items = deriveDefiActionItems(
      input({
        loanStaking: loanStaking([
          { unlockableLoan: 200, locks: [lock(), lock({ index: 1, valueUsd: null })] },
        ]),
      })
    );
    expect(items[0].detail).not.toContain('$');
  });
});

describe('deriveDefiActionItems — SNIPS locks', () => {

  it('flags SNIPS out of its term, dated from when the term ended', () => {
    const items = deriveDefiActionItems(
      input({
        snipverse: snipverse([
          {
            staked: 1_200_000,
            locked: 900_000,
            unlockedSince: '2026-01-15T00:00:00.000Z',
            nextUnlockAt: '2027-06-01T00:00:00.000Z',
          },
        ]),
      })
    );

    expect(items).toHaveLength(1);
    expect(items[0].id).toBe('xpr:snips_unlocked:main.xpr');
    expect(items[0].severity).toBe('info');
    expect(items[0].headline).toContain('300,000');
    expect(items[0].sinceIso).toBe('2026-01-15T00:00:00.000Z');
    expect(items[0].detail).toContain('4×');
  });

  it('says nothing about a stake that is still locked, or one about to free up', () => {
    // A future unlock is not an action: there is nothing to do about it today.
    const items = deriveDefiActionItems(
      input({
        snipverse: snipverse([
          { staked: 500_000, locked: 500_000, nextUnlockAt: '2027-01-01T00:00:00.000Z' },
          // Float dust from summing two figures separately, not a position.
          { account: 'dust.xpr', staked: 1_000, locked: 999.9999999 },
        ]),
      })
    );
    expect(items).toEqual([]);
  });

  it('claims nothing about an account it could not read', () => {
    const items = deriveDefiActionItems(
      input({ snipverse: snipverse([{ staked: 0, locked: 0, error: 'timeout' }]) })
    );
    expect(items).toEqual([]);
  });
});

describe('deriveDefiActionItems — lending risk', () => {
  it('warns from loanRisk’s own drop, and only under the threshold', () => {
    const tight = lending({
      account: 'tight.xpr',
      collateralDrops: [
        { symbol: 'XPR', collateralFactor: 0.6, limitContributionUsd: 600, dropPct: 9 },
        { symbol: 'XBTC', collateralFactor: 0.7, limitContributionUsd: 100, dropPct: null },
      ],
    });
    const safe = lending({
      account: 'safe.xpr',
      collateralDrops: [
        { symbol: 'XPR', collateralFactor: 0.6, limitContributionUsd: 600, dropPct: 40 },
      ],
    });

    const items = deriveDefiActionItems(input({ metalXLending: [tight, safe] }));
    expect(items.map((item) => item.id)).toEqual(['xpr:lending_risk:tight.xpr']);
    expect(items[0].detail).toContain('9% fall in XPR');
  });

  it('calls an already-liquidatable position critical', () => {
    const items = deriveDefiActionItems(
      input({ metalXLending: [lending({ healthFactor: 0.94, collateralDrops: [] })] })
    );
    expect(items[0].severity).toBe('critical');
    expect(items[0].id).toBe('xpr:lending_liquidatable:main.xpr');
  });

  it('says nothing about a position with no debt', () => {
    const items = deriveDefiActionItems(
      input({
        metalXLending: [lending({ borrowedUsd: 0, healthFactor: null })],
        aave: [aave({ debtUsd: 0, healthFactor: null })],
      })
    );
    expect(items).toEqual([]);
  });

  it('derives Aave’s uniform drop from the health factor', () => {
    // 1 − 1/1.1 is 9.09%, inside the threshold; 1 − 1/2 is 50%, outside it.
    const items = deriveDefiActionItems(
      input({ aave: [aave({ healthFactor: 1.1 }), aave({ address: '0xdef', healthFactor: 2 })] })
    );
    expect(items.map((item) => item.id)).toEqual(['ethereum:lending_risk:0xabc']);
    expect(items[0].detail).toContain('9% fall');
    expect(items[0].href).toBe('/defi/ethereum#aave-lending');
  });
});

describe('deriveDefiActionItems — ordering', () => {
  it('puts critical first, then the longest-standing condition', () => {
    const items = deriveDefiActionItems(
      input({
        xprStaking: staking([
          account({ account: 'idle.xpr', stakedXpr: 1000, qualified: false }),
        ]),
        loanStaking: loanStaking([
          {
            address: 'old.xpr',
            unlockableLoan: 100,
            locks: [lock({ unlocksAt: '2024-01-01T00:00:00.000Z' })],
          },
          {
            address: 'new.xpr',
            unlockableLoan: 100,
            locks: [lock({ unlocksAt: '2025-12-01T00:00:00.000Z' })],
          },
        ]),
        aave: [aave({ healthFactor: 0.8 })],
      })
    );

    expect(items.map((item) => item.id)).toEqual([
      'ethereum:lending_liquidatable:0xabc',
      'xpr:loan_unlocked:old.xpr',
      'xpr:loan_unlocked:new.xpr',
      'xpr:not_voting:idle.xpr',
    ]);
  });

  it('is empty for an owner with no DeFi positions', () => {
    expect(deriveDefiActionItems(input())).toEqual([]);
  });
});

describe('deriveDefiActionItems — display currency', () => {
  const idle = account({ account: 'idle.xpr', label: 'Cold', stakedXpr: 100_000, qualified: false });
  const staked = staking([idle, account({ stakedXpr: 50_000, measuredApyPct: 12 })]);

  it('renders money in the currency it was handed', () => {
    const items = deriveDefiActionItems(
      input({
        xprStaking: staked,
        xprPriceUsd: 0.005,
        fx: { currency: 'EUR', rate: 0.5, fetchedAt: null },
      })
    );
    // $5.00 a month at half a euro to the dollar.
    expect(items[0].detail).toContain('€2.50');
    expect(items[0].detail).not.toContain('$');
  });

  it('is byte-for-byte unchanged when no rate is supplied', () => {
    const withoutFx = deriveDefiActionItems(input({ xprStaking: staked, xprPriceUsd: 0.005 }));
    const withUsd = deriveDefiActionItems(
      input({
        xprStaking: staked,
        xprPriceUsd: 0.005,
        fx: { currency: 'USD', rate: 1, fetchedAt: null },
      })
    );
    expect(withoutFx).toEqual(withUsd);
    expect(withoutFx[0].detail).toContain('$5.00');
  });

  it('shows a dash rather than dollars when the rate could not be read', () => {
    const items = deriveDefiActionItems(
      input({
        xprStaking: staked,
        xprPriceUsd: 0.005,
        fx: { currency: 'GBP', rate: null, fetchedAt: null },
      })
    );
    expect(items[0].detail).toContain('—');
    expect(items[0].detail).not.toContain('5.00');
  });

  it('converts lending risk figures too, not just staking', () => {
    const items = deriveDefiActionItems(
      input({
        aave: [aave({ healthFactor: 0.98, debtUsd: 1000, collateralUsd: 2000 })],
        fx: { currency: 'EUR', rate: 0.5, fetchedAt: null },
      })
    );
    expect(items[0].detail).toContain('€500.00');
    expect(items[0].detail).toContain('€1,000.00');
  });
});

/* ------------------------------------------------------------------------- */

describe('deriveUnreadChains — an empty list is not the same as a clear board', () => {
  it('says nothing when everything read cleanly', () => {
    expect(deriveUnreadChains(input())).toEqual([]);
  });

  it('reports a whole chain whose reader rejected', () => {
    expect(deriveUnreadChains(input({ failedChains: ['flare'] }))).toEqual([
      { chain: 'flare', whole: true },
    ]);
  });

  it('reports one failed account as a partial read, not a whole one', () => {
    const unread = deriveUnreadChains(
      input({ xprStaking: staking([account({ error: 'timeout' })]) })
    );
    expect(unread).toEqual([{ chain: 'xpr', whole: false }]);
  });

  it('catches a protocol-wide error even when every account answered', () => {
    const overview = staking([account()]);
    const unread = deriveUnreadChains(
      input({ xprStaking: { ...overview, error: 'chain api down' } })
    );
    expect(unread).toEqual([{ chain: 'xpr', whole: false }]);
  });

  it('catches an errored Flare pool wallet', () => {
    const unread = deriveUnreadChains(
      input({
        flarePools: {
          wallets: [
            {
              walletId: 'w1',
              label: 'Flare',
              address: '0xf',
              positions: [],
              closedCount: 0,
              valueUsd: 0,
              error: 'rpc 429',
            },
          ],
          unvaluedSymbols: [],
          unverifiedCount: 0,
          error: null,
        },
      })
    );
    expect(unread).toEqual([{ chain: 'flare', whole: false }]);
  });

  it('catches an errored Aave position', () => {
    expect(deriveUnreadChains(input({ aave: [aave({ error: 'node error' })] }))).toEqual([
      { chain: 'ethereum', whole: false },
    ]);
  });

  it('catches an errored LOAN staking position and an errored Snipverse account', () => {
    expect(
      deriveUnreadChains(input({ loanStaking: loanStaking([{ error: 'x' }]) }))
    ).toEqual([{ chain: 'xpr', whole: false }]);
    expect(
      deriveUnreadChains(input({ snipverse: snipverse([{ error: 'x' }]) }))
    ).toEqual([{ chain: 'xpr', whole: false }]);
  });

  it('catches an errored Metal X lending account', () => {
    expect(
      deriveUnreadChains(input({ metalXLending: [lending({ error: 'x' })] }))
    ).toEqual([{ chain: 'xpr', whole: false }]);
  });

  it('never reports the XRP Ledger, which has no conditions to miss', () => {
    /* A failure it cannot describe must not become an alarm it cannot justify.
       If an XRPL condition is ever added this test is the one that should fail
       first. */
    expect(deriveUnreadChains(input({ failedChains: ['xrp'] }))).toEqual([]);
  });

  it('prefers a whole failure over a partial one for the same chain', () => {
    const unread = deriveUnreadChains(
      input({ failedChains: ['ethereum'], aave: [aave({ error: 'x' })] })
    );
    expect(unread).toEqual([{ chain: 'ethereum', whole: true }]);
  });

  it('reports several chains at once, in a stable order', () => {
    const unread = deriveUnreadChains(
      input({ failedChains: ['ethereum', 'flare'], xprStaking: staking([account({ error: 'x' })]) })
    );
    expect(unread).toEqual([
      { chain: 'flare', whole: true },
      { chain: 'xpr', whole: false },
      { chain: 'ethereum', whole: true },
    ]);
  });

  it('does not change what the item list itself contains', () => {
    /* The warning is additive. A chain being unread must never suppress a
       condition that *was* read on another chain. */
    const args = input({
      failedChains: ['flare'],
      aave: [aave({ healthFactor: 0.9, debtUsd: 100, collateralUsd: 200 })],
    });
    expect(deriveDefiActionItems(args)).toHaveLength(1);
    expect(deriveUnreadChains(args)).toEqual([{ chain: 'flare', whole: true }]);
  });
});

describe('sinceLabel — an age the app can actually prove', () => {
  const now = new Date('2026-03-10T12:00:00.000Z');

  it('says nothing when the chain recorded no onset', () => {
    expect(sinceLabel(undefined, now)).toBeNull();
  });

  it('says nothing for an unparseable date rather than NaN', () => {
    expect(sinceLabel('not a date', now)).toBeNull();
  });

  it('says nothing under an hour instead of "0 hours"', () => {
    expect(sinceLabel('2026-03-10T11:01:00.000Z', now)).toBeNull();
  });

  it('says nothing for a future onset from clock skew', () => {
    expect(sinceLabel('2026-03-11T12:00:00.000Z', now)).toBeNull();
  });

  it('counts whole hours below two days, singular at one', () => {
    expect(sinceLabel('2026-03-10T11:00:00.000Z', now)).toBe('True for 1 hour');
    expect(sinceLabel('2026-03-09T13:00:00.000Z', now)).toBe('True for 23 hours');
  });

  it('switches to whole days at 48 hours', () => {
    expect(sinceLabel('2026-03-08T12:00:00.000Z', now)).toBe('True for 2 days');
    expect(sinceLabel('2026-03-01T12:00:00.000Z', now)).toBe('True for 9 days');
  });
});
