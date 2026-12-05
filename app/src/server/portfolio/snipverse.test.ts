/**
 * Fixtures are made-up rows in the shape the `snipstke` staking contract returns
 * (invented amounts and times). An earlier version of this suite passed cleanly
 * against fixtures from `snipstake`, the retired v1, while the feature it covered
 * reported a staker's position as zero. Rows that parse are not rows from the
 * right contract.
 */

import { describe, expect, it } from 'vitest';

import { poolUsdPrice, type XprPoolPrice } from './metalXPrice';
import { configFromRows, parseSnips, snipsToXpr, stakeFromRows } from './snipverse';

/* Example pool: memo `SNIPS<>XPR`, amplifier 0, round reserves. */
const POOL: XprPoolPrice = {
  symbol: 'SNIPS',
  contract: 'snipcoins',
  xprPerToken: 60_000_000 / 6_000_000_000,
  tokenReserve: 6_000_000_000,
  xprReserve: 60_000_000,
  pool: 'SNIPS<>XPR',
  reason: null,
};

const REFUSED: XprPoolPrice = { ...POOL, xprPerToken: null, reason: 'Too little liquidity.' };

/** Fixed so "locked" is a claim about a clock the test controls. */
const NOW = Date.UTC(2026, 7, 11);
const DAY = 86_400_000;

describe('parseSnips', () => {
  it('reads a SNIPS quantity', () => {
    expect(parseSnips('12000.0000 SNIPS')).toBe(12000);
  });

  it('refuses another symbol rather than taking the number', () => {
    // An Antelope symbol is not an identity, and neither is a bare amount.
    expect(parseSnips('12000.0000 XPR')).toBeNull();
    expect(parseSnips('12000.0000')).toBeNull();
    expect(parseSnips(12000)).toBeNull();
  });
});

describe('configFromRows', () => {
  const lockingPeriods = [
    { duration: 86_400_000, multiplier: '0.00000000000000000' },
    { duration: 2_629_746_000, multiplier: '1.00000000000000000' },
    { duration: '7889238000', multiplier: '1.50000000000000000' },
    { duration: '31556952000', multiplier: '4.00000000000000000' },
  ];
  const rows = [
    { key: 0, config: { lockingPeriods, isPaused: 0 } },
    { key: 10, config: { lockingPeriods, isPaused: 0 } },
    { key: 4, config: { lockingPeriods, isPaused: 1 } },
  ];
  const apy = [
    { start: '1750000000000', end: '1785000000000', percent: '3.00000000000000000' },
    { start: '1785000000000', end: 0, percent: '1.50000000000000000' },
  ];

  it('takes the highest key as live, whatever order the rows arrive in', () => {
    // Key 4 is paused and comes last; taking "the first" or "the last" row would
    // report staking as paused when it is running.
    const config = configFromRows(rows, apy);
    expect(config?.suspended).toBe(false);
    expect(config?.aprPct).toBe(1.5);
  });

  it('reads lock terms, ignoring the zero-multiplier no-lock option', () => {
    // 86,400,000 ms is one day at 0×: an option, not a term that earns.
    const config = configFromRows(rows, apy);
    expect(config?.minStakeDays).toBeCloseTo(2_629_746_000 / DAY, 6);
    expect(config?.maxMultiplier).toBe(4);
  });

  it('refuses an expired rate schedule rather than quoting the last one', () => {
    expect(configFromRows(rows, [apy[0]])?.aprPct).toBeNull();
    expect(configFromRows(rows, [])?.aprPct).toBeNull();
  });

  it('returns null when there is no config at all', () => {
    expect(configFromRows([], apy)).toBeNull();
  });
});

describe('stakeFromRows', () => {
  /* An example account with three stakes: two past their term, one still locked. */
  const account = {
    account: 'demouser1',
    lockedStake: '800000000',
    totalStaked: '800000000',
    level: 2,
    lastRestake: 0,
  };
  const stakes = [
    {
      start: '1750000000000',
      amount: 200_000_000,
      reward: 0,
      lastUpdate: '1780000000000',
      lockedTill: '1766000000000', // past
      multiplier: '1.5',
    },
    {
      start: '1750000000000',
      amount: '500000000',
      reward: 0,
      lastUpdate: '1780000000000',
      lockedTill: '1790000000000', // future
      multiplier: '4.0',
    },
    {
      start: '1760000000000',
      amount: 100_000_000,
      reward: 0,
      lastUpdate: '1780000000000',
      lockedTill: '1765000000000', // past
      multiplier: '1.0',
    },
  ];

  it('reads bare uint64 units as SNIPS, string or number alike', () => {
    const stake = stakeFromRows(account, stakes, NOW);
    // 800,000,000 smallest units at 4 decimals.
    expect(stake.staked).toBe(80_000);
    expect(stake.stakeCount).toBe(3);
    expect(stake.level).toBe(2);
    expect(stake.updatedAt).toBe(new Date(1_780_000_000_000).toISOString());
  });

  it('counts only stakes still inside their term as locked', () => {
    const stake = stakeFromRows(account, stakes, NOW);
    // One of three rows has a future `lockedTill`; the account row's own
    // `lockedStake` claims all of it, and is wrong.
    expect(stake.locked).toBe(50_000);
    expect(stake.nextUnlockAt).toBe(new Date(1_790_000_000_000).toISOString());
  });

  it('dates the free part from the earliest term that ended', () => {
    const stake = stakeFromRows(account, stakes, NOW);
    // The earlier of the two past `lockedTill` values, not the later.
    expect(stake.unlockedSince).toBe(new Date(1_765_000_000_000).toISOString());
  });

  it('gives a never-locked stake no onset rather than dating it from the epoch', () => {
    const free = [{ ...stakes[0], lockedTill: 0 }];
    expect(stakeFromRows(null, free, NOW).unlockedSince).toBeNull();
  });

  it('treats locked as a slice of staked, never an addition', () => {
    const stake = stakeFromRows(account, stakes, NOW);
    expect(stake.locked).toBeLessThan(stake.staked);
    // A lock larger than the stake it belongs to cannot be true.
    expect(stakeFromRows({ ...account, totalStaked: 1_000 }, stakes, NOW).locked).toBe(0.1);
  });

  it('sums settled rewards across stakes', () => {
    const rewarded = stakes.map((row, i) => ({ ...row, reward: i === 0 ? '10000000000' : 0 }));
    expect(stakeFromRows(account, rewarded, NOW).rewards).toBe(1_000_000);
  });

  it('falls back to the stake rows when no account row exists yet', () => {
    // A stake written before its account row must not read as no stake at all.
    const stake = stakeFromRows(null, stakes, NOW);
    expect(stake.staked).toBe(80_000);
  });

  it('reads a missing row as never having staked', () => {
    expect(stakeFromRows(null, [], NOW)).toEqual({
      staked: 0,
      locked: 0,
      nextUnlockAt: null,
      unlockedSince: null,
      stakeCount: 0,
      rewards: 0,
      updatedAt: null,
      level: null,
    });
  });
});

describe('snipsToXpr', () => {
  it('converts at the pool ratio', () => {
    const xpr = snipsToXpr(12_000, 0, POOL);
    expect(xpr).toBeCloseTo(12_000 * POOL.xprPerToken!, 6);
  });

  it('guards liquid and staked together, not one at a time', () => {
    // Each half is inside the 2% cap; the position is not. Splitting first would
    // let it through, which is exactly the bug this guard exists to prevent.
    const half = POOL.tokenReserve * 0.015;
    expect(snipsToXpr(half, 0, POOL)).not.toBeNull();
    expect(snipsToXpr(half, half, POOL)).toBeNull();
  });

  it('returns null, never zero, when the pool refused to quote', () => {
    expect(snipsToXpr(12_000, 0, REFUSED)).toBeNull();
    expect(snipsToXpr(12_000, 0, undefined)).toBeNull();
  });

  it('is zero for an account holding nothing', () => {
    expect(snipsToXpr(0, 0, undefined)).toBe(0);
  });
});

/**
 * The dollar price the holding rows now carry.
 *
 * `snipsToXpr` above is still the guard; this is the step that turns its answer
 * into the per-unit figure a SNIPS row is stored with. The two must agree about
 * what they refuse, because a position too large to convert is a position too
 * large to price.
 */
describe('pricing SNIPS in USD', () => {
  const XPR_USD = 0.0024;

  it('is the pool mid times the XPR quote', () => {
    const { usd, reason } = poolUsdPrice('SNIPS', 12_000, POOL, XPR_USD);
    expect(reason).toBeNull();
    expect(usd).toBeCloseTo(POOL.xprPerToken! * XPR_USD, 12);
  });

  it('gives one price for the whole position, whatever its size', () => {
    const small = poolUsdPrice('SNIPS', 1, POOL, XPR_USD).usd;
    const large = poolUsdPrice('SNIPS', 34_000_000, POOL, XPR_USD).usd;
    expect(small).not.toBeNull();
    expect(large).toBeCloseTo(small as number, 14);
  });

  it('refuses exactly what snipsToXpr refuses', () => {
    const half = POOL.tokenReserve * 0.015;
    expect(poolUsdPrice('SNIPS', half + half, POOL, XPR_USD).usd).toBeNull();
    expect(poolUsdPrice('SNIPS', 12_000, REFUSED, XPR_USD).usd).toBeNull();
    expect(poolUsdPrice('SNIPS', 12_000, undefined, XPR_USD).usd).toBeNull();
  });

  it('refuses without an XPR price rather than valuing at zero', () => {
    const { usd, reason } = poolUsdPrice('SNIPS', 12_000, POOL, null);
    expect(usd).toBeNull();
    expect(reason).toBe('no XPR price to convert against');
  });

  it('names the token in its refusals, so a log line says which one', () => {
    expect(poolUsdPrice('SNIPS', 1, undefined, XPR_USD).reason).toContain('SNIPS');
    expect(poolUsdPrice('METAL', 1, undefined, XPR_USD).reason).toContain('METAL');
  });
});
