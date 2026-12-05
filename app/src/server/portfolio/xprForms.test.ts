import { describe, expect, it } from 'vitest';

import type {
  LoanStakingOverview,
  ProtonLoanPosition,
  SnipverseOverview,
  XprFarmReward,
  XprFarmsOverview,
  XprStakingOverview,
} from '../../shared/portfolio';

import { xprFormSplit, type XprFormInput } from './xprForms';

function stakingAccount(over: Partial<XprStakingOverview['accounts'][number]> = {}) {
  return {
    walletId: 'w1',
    label: 'Main',
    account: 'demouser1',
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
    ...over,
  };
}

function loanPosition(over: Partial<ProtonLoanPosition> = {}): ProtonLoanPosition {
  return {
    walletId: 'w1',
    label: 'Main',
    account: 'demouser1',
    markets: [],
    suppliedUsd: 0,
    borrowedUsd: 0,
    netUsd: 0,
    borrowLimitUsd: 0,
    healthFactor: null,
    borrowUsedPct: null,
    collateralDrops: [],
    rewardsLoan: 0,
    error: null,
    ...over,
  };
}

function marketRow(symbol: string, supplied: number, borrowed = 0) {
  return {
    symbol,
    shareSymbol: `L${symbol}`,
    supplied,
    borrowed,
    suppliedUsd: null,
    borrowedUsd: null,
    priceUsd: null,
    collateralFactor: 0.6,
    supplyApyPct: 0,
    borrowApyPct: 0,
  };
}

const emptyStaking: XprStakingOverview = { accounts: [], network: null, error: null };
const emptyFarms: XprFarmsOverview = {
  positions: [],
  unvaluedSymbols: [],
  rewardsXpr: 0,
  rewardsUsd: 0,
  rewardsCountedInNetWorth: false,
  error: null,
};
const emptyLocks: LoanStakingOverview = {
  positions: [],
  program: null,
  priced: true,
  error: null,
};

const emptySnipverse: SnipverseOverview = {
  accounts: [],
  aprPct: null,
  minStakeDays: null,
  maxMultiplier: null,
  suspended: false,
  price: { xprPerSnips: null, usdPerSnips: null, pool: 'SNIPS<>XPR', reason: null },
  priceHistory: [],
  countedInNetWorth: true,
  error: null,
};

function input(over: Partial<XprFormInput> = {}): XprFormInput {
  return {
    staking: emptyStaking,
    loanPositions: [],
    farms: emptyFarms,
    loanStaking: emptyLocks,
    snipverse: emptySnipverse,
    pendingRewardLoan: 0,
    pendingRewardXpr: 0,
    xprPriceUsd: 0.001,
    ...over,
  };
}

describe('xprFormSplit', () => {
  it('splits the four native states into four disjoint forms', () => {
    const split = xprFormSplit(
      input({
        staking: {
          ...emptyStaking,
          accounts: [
            stakingAccount({
              liquidXpr: 1000,
              stakedXpr: 5000,
              unstakingXpr: 200,
              claimableXpr: 30,
            }),
          ],
        },
      })
    );

    expect(split.forms.map((form) => form.key)).toEqual([
      'staked',
      'liquid',
      'unstaking',
      'claimable',
    ]);
    expect(split.totalXpr).toBeCloseTo(6230);
    expect(split.complete).toBe(true);
  });

  it('sums the same form across several accounts', () => {
    const split = xprFormSplit(
      input({
        staking: {
          ...emptyStaking,
          accounts: [
            stakingAccount({ liquidXpr: 100 }),
            stakingAccount({ account: 'second', liquidXpr: 250 }),
          ],
        },
      })
    );

    expect(split.forms).toHaveLength(1);
    expect(split.forms[0].xpr).toBeCloseTo(350);
  });

  it('takes only the XPR market from a lending position', () => {
    const split = xprFormSplit(
      input({
        loanPositions: [
          loanPosition({ markets: [marketRow('XPR', 4000), marketRow('XXLM', 9999)] }),
        ],
      })
    );

    expect(split.forms).toHaveLength(1);
    expect(split.forms[0].key).toBe('supplied');
    expect(split.forms[0].xpr).toBeCloseTo(4000);
  });

  it('reports borrowed XPR beside the split and never inside it', () => {
    const split = xprFormSplit(
      input({
        loanPositions: [loanPosition({ markets: [marketRow('XPR', 1000, 400)] })],
      })
    );

    expect(split.borrowedXpr).toBeCloseTo(400);
    // The debt does not inflate, deflate or appear in the asset forms.
    expect(split.forms.map((form) => form.key)).toEqual(['supplied']);
    expect(split.totalXpr).toBeCloseTo(1000);
  });

  it('values every form at the XPR quote', () => {
    const split = xprFormSplit(
      input({
        staking: { ...emptyStaking, accounts: [stakingAccount({ liquidXpr: 2000 })] },
        xprPriceUsd: 0.0025,
      })
    );

    expect(split.forms[0].valueUsd).toBeCloseTo(5);
    expect(split.totalUsd).toBeCloseTo(5);
  });

  it('leaves value null rather than zero when there is no XPR quote', () => {
    const split = xprFormSplit(
      input({
        staking: { ...emptyStaking, accounts: [stakingAccount({ liquidXpr: 2000 })] },
        xprPriceUsd: null,
      })
    );

    expect(split.forms[0].xpr).toBeCloseTo(2000);
    expect(split.forms[0].valueUsd).toBeNull();
    expect(split.totalUsd).toBeNull();
    // The quantity split is still whole — only the dollars are unavailable.
    expect(split.totalXpr).toBeCloseTo(2000);
    expect(split.complete).toBe(true);
  });

  it('drops forms that carry nothing', () => {
    const split = xprFormSplit(
      input({ staking: { ...emptyStaking, accounts: [stakingAccount({ liquidXpr: 5 })] } })
    );

    expect(split.forms).toHaveLength(1);
  });

  it('marks converted forms as derived and native ones as not', () => {
    const split = xprFormSplit(
      input({
        staking: { ...emptyStaking, accounts: [stakingAccount({ liquidXpr: 100 })] },
        pendingRewardLoan: 500,
        pendingRewardXpr: 900,
      })
    );

    const byKey = new Map(split.forms.map((form) => [form.key, form]));
    expect(byKey.get('liquid')?.derived).toBe(false);
    expect(byKey.get('rewards')?.derived).toBe(true);
  });

  it('counts farm liquidity in XPR and ignores non-pool stakes silently', () => {
    const split = xprFormSplit(
      input({
        farms: {
          ...emptyFarms,
          positions: [
            {
              walletId: 'w1',
              label: 'Main',
              address: 'demouser1',
              valueUsd: 0,
              error: null,
              stakes: [
                {
                  symbol: 'METAXPR',
                  contract: 'proton.swaps',
                  staked: 10,
                  unstaked: 0,
                  farmShare: 0.01,
                  pending: [],
                  pool: null,
                  xprEquivalent: 7000,
                  valueUsd: null,
                },
                // SLOAN: staked, not a pool, knowingly unvalued — the locked LOAN
                // it stands for is its own form. This must not raise an omission.
                {
                  symbol: 'SLOAN',
                  contract: 'locked.token',
                  staked: 1_000_000,
                  unstaked: 0,
                  farmShare: 0.02,
                  pending: [],
                  pool: null,
                  xprEquivalent: null,
                  valueUsd: null,
                },
              ],
            },
          ],
        },
      })
    );

    expect(split.forms.map((form) => form.key)).toEqual(['farms']);
    expect(split.forms[0].xpr).toBeCloseTo(7000);
    expect(split.omissions).toEqual([]);
    expect(split.complete).toBe(true);
  });

  it('refuses the total when a pool has no XPR side', () => {
    const split = xprFormSplit(
      input({
        staking: { ...emptyStaking, accounts: [stakingAccount({ liquidXpr: 1000 })] },
        farms: {
          ...emptyFarms,
          positions: [
            {
              walletId: 'w1',
              label: 'Main',
              address: 'demouser1',
              valueUsd: 0,
              error: null,
              stakes: [
                {
                  symbol: 'XMDMETAL',
                  contract: 'proton.swaps',
                  staked: 5,
                  unstaked: 0,
                  farmShare: 0.01,
                  pending: [],
                  pool: {
                    pair: 'XMD<>METAL',
                    side1: { symbol: 'XMD', contract: 'xmd.token', poolAmount: 1, yourAmount: 0 },
                    side2: { symbol: 'METAL', contract: 'xtokens', poolAmount: 1, yourAmount: 0 },
                    poolShare: 0.01,
                    feePct: 0.3,
                  },
                  xprEquivalent: null,
                  valueUsd: null,
                },
              ],
            },
          ],
        },
      })
    );

    // The measurable form is still shown in full; only the sum refuses.
    expect(split.forms.map((form) => form.key)).toEqual(['liquid']);
    expect(split.forms[0].xpr).toBeCloseTo(1000);
    expect(split.totalXpr).toBeNull();
    expect(split.totalUsd).toBeNull();
    expect(split.complete).toBe(false);
    expect(split.omissions).toEqual(['XMD<>METAL liquidity has no XPR side']);
  });

  it('names unpriceable locked LOAN and withholds the total', () => {
    const split = xprFormSplit(
      input({
        loanStaking: {
          ...emptyLocks,
          priced: false,
          positions: [
            {
              walletId: 'w1',
              label: 'Main',
              address: 'demouser1',
              totalLoan: 1000,
              totalSloan: 4000,
              unlockableLoan: 0,
              valueUsd: null,
              error: null,
              locks: [
                {
                  index: 1,
                  loan: 1000,
                  sloan: 4000,
                  multiplier: 4,
                  lockedAt: '2025-06-01T00:00:00.000Z',
                  unlocksAt: '2029-03-05T00:00:00.000Z',
                  termDays: 1461,
                  daysRemaining: 900,
                  unlockable: false,
                  xprEquivalent: null,
                  valueUsd: null,
                },
              ],
            },
          ],
        },
      })
    );

    expect(split.forms).toEqual([]);
    expect(split.totalXpr).toBeNull();
    expect(split.omissions).toEqual(['1,000 locked LOAN could not be priced']);
  });

  it('names unpriceable pending LOAN and withholds the total', () => {
    const split = xprFormSplit(
      input({
        staking: { ...emptyStaking, accounts: [stakingAccount({ stakedXpr: 100 })] },
        pendingRewardLoan: 12.5,
        pendingRewardXpr: null,
      })
    );

    expect(split.totalXpr).toBeNull();
    expect(split.omissions).toEqual(['12.5 pending LOAN could not be priced']);
  });

  it('does not complain about pending LOAN that is only dust', () => {
    const split = xprFormSplit(
      input({
        staking: { ...emptyStaking, accounts: [stakingAccount({ stakedXpr: 100 })] },
        pendingRewardLoan: 1e-9,
        pendingRewardXpr: null,
      })
    );

    expect(split.omissions).toEqual([]);
    expect(split.totalXpr).toBeCloseTo(100);
  });

  it('names an account that failed to read rather than counting it as zero', () => {
    const split = xprFormSplit(
      input({
        staking: {
          ...emptyStaking,
          accounts: [
            stakingAccount({ liquidXpr: 100 }),
            stakingAccount({ account: 'broken', error: 'timeout' }),
          ],
        },
        loanPositions: [loanPosition({ account: 'broken', error: 'timeout' })],
      })
    );

    expect(split.omissions).toEqual([
      "broken's native stake could not be read",
      "broken's lending position could not be read",
    ]);
    expect(split.totalXpr).toBeNull();
    // The account that did read is still reported.
    expect(split.forms[0].xpr).toBeCloseTo(100);
  });

  it('surfaces a protocol-level read failure', () => {
    const split = xprFormSplit(
      input({ farms: { ...emptyFarms, error: 'yield.farms unreachable' } })
    );

    expect(split.omissions).toEqual(['Metal X farms could not be read']);
    expect(split.complete).toBe(false);
  });

  it('returns an empty, complete split for an owner with no XPR at all', () => {
    const split = xprFormSplit(input());

    expect(split.forms).toEqual([]);
    expect(split.totalXpr).toBe(0);
    expect(split.totalUsd).toBe(0);
    expect(split.borrowedXpr).toBe(0);
    expect(split.complete).toBe(true);
  });

  it('adds every form together across all four contracts', () => {
    const split = xprFormSplit(
      input({
        staking: {
          ...emptyStaking,
          accounts: [stakingAccount({ liquidXpr: 100, stakedXpr: 200 })],
        },
        loanPositions: [loanPosition({ markets: [marketRow('XPR', 300)], rewardsLoan: 10 })],
        farms: {
          ...emptyFarms,
          positions: [
            {
              walletId: 'w1',
              label: 'Main',
              address: 'demouser1',
              valueUsd: 0,
              error: null,
              stakes: [
                {
                  symbol: 'METAXPR',
                  contract: 'proton.swaps',
                  staked: 1,
                  unstaked: 0,
                  farmShare: 0.01,
                  pending: [],
                  pool: null,
                  xprEquivalent: 400,
                  valueUsd: null,
                },
              ],
            },
          ],
        },
        loanStaking: {
          ...emptyLocks,
          positions: [
            {
              walletId: 'w1',
              label: 'Main',
              address: 'demouser1',
              totalLoan: 10,
              totalSloan: 40,
              unlockableLoan: 0,
              valueUsd: null,
              error: null,
              locks: [
                {
                  index: 1,
                  loan: 10,
                  sloan: 40,
                  multiplier: 4,
                  lockedAt: '2025-06-01T00:00:00.000Z',
                  unlocksAt: '2029-03-05T00:00:00.000Z',
                  termDays: 1461,
                  daysRemaining: 900,
                  unlockable: false,
                  xprEquivalent: 500,
                  valueUsd: null,
                },
              ],
            },
          ],
        },
        pendingRewardLoan: 10,
        pendingRewardXpr: 600,
      })
    );

    expect(split.totalXpr).toBeCloseTo(2100);
    expect(split.forms.map((form) => form.key)).toEqual([
      'rewards',
      'locked',
      'farms',
      'supplied',
      'staked',
      'liquid',
    ]);
  });
});

/** One farm stake carrying pending rewards and nothing else of interest. */
function rewardStake(pending: XprFarmReward[], xprEquivalent: number | null = 400) {
  return {
    symbol: 'METAXPR',
    contract: 'proton.swaps',
    staked: 1,
    unstaked: 0,
    farmShare: 0.01,
    pending,
    pool: null,
    xprEquivalent,
    valueUsd: null,
  };
}

function reward(over: Partial<XprFarmReward> = {}): XprFarmReward {
  return {
    symbol: 'METAL',
    contract: 'xtokens',
    quantity: 190,
    xprEquivalent: 7000,
    valueUsd: null,
    reason: null,
    ...over,
  };
}

function farmsWith(pending: XprFarmReward[], xprEquivalent: number | null = 400): XprFarmsOverview {
  return {
    ...emptyFarms,
    positions: [
      {
        walletId: 'w1',
        label: 'Main',
        address: 'demouser1',
        valueUsd: 0,
        error: null,
        stakes: [rewardStake(pending, xprEquivalent)],
      },
    ],
  };
}

describe('pending farm rewards as their own form (slice 79)', () => {
  it('separates farm rewards from the liquidity they accrued on', () => {
    const split = xprFormSplit(input({ farms: farmsWith([reward()]) }));

    expect(split.forms.map((form) => form.key)).toEqual(['farmRewards', 'farms']);
    expect(split.forms[0].xpr).toBeCloseTo(7000, 3);
    expect(split.forms[1].xpr).toBeCloseTo(400);
    expect(split.complete).toBe(true);
    expect(split.totalXpr).toBeCloseTo(7400, 3);
  });

  it('keeps farm rewards apart from lending rewards, which are a different contract', () => {
    const split = xprFormSplit(
      input({
        farms: farmsWith([reward({ xprEquivalent: 1000 })]),
        pendingRewardLoan: 5000,
        pendingRewardXpr: 1000,
      })
    );

    const byKey = new Map(split.forms.map((form) => [form.key, form.xpr]));
    expect(byKey.get('farmRewards')).toBeCloseTo(1000);
    expect(byKey.get('rewards')).toBeCloseTo(1000);
    expect(split.totalXpr).toBeCloseTo(2400);
  });

  it('sums several reward tokens on the same stake', () => {
    const split = xprFormSplit(
      input({
        farms: farmsWith([
          reward({ xprEquivalent: 7000 }),
          reward({ symbol: 'LOAN', contract: 'loan.token', xprEquivalent: 3500 }),
        ]),
      })
    );

    const farmRewards = split.forms.find((form) => form.key === 'farmRewards');
    expect(farmRewards?.xpr).toBeCloseTo(10_500, 2);
    expect(split.complete).toBe(true);
  });

  it('names a refused reward by its quantity and withholds the total', () => {
    const split = xprFormSplit(
      input({
        farms: farmsWith([
          reward({ xprEquivalent: 7000 }),
          reward({
            symbol: 'STRX',
            contract: 'storex',
            quantity: 12.5,
            xprEquivalent: null,
            reason: 'Too little liquidity in the pool to read a price from it.',
          }),
        ]),
      })
    );

    // The reward that measured is still shown; only the sum refuses.
    const farmRewards = split.forms.find((form) => form.key === 'farmRewards');
    expect(farmRewards?.xpr).toBeCloseTo(7000, 3);
    expect(split.omissions).toEqual(['12.5 pending STRX could not be priced']);
    expect(split.totalXpr).toBeNull();
    expect(split.complete).toBe(false);
  });

  it('marks farm rewards as derived, because they move with a second price', () => {
    const split = xprFormSplit(input({ farms: farmsWith([reward()]) }));

    expect(split.forms.find((form) => form.key === 'farmRewards')?.derived).toBe(true);
  });

  it('drops the form entirely when nothing is pending', () => {
    const split = xprFormSplit(input({ farms: farmsWith([]) }));

    expect(split.forms.map((form) => form.key)).toEqual(['farms']);
    expect(split.complete).toBe(true);
  });
});
