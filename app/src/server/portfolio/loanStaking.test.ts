/**
 * Tests for the `lock.token` lock reader.
 *
 * Fixtures are two made-up lock rows (invented indexes, amounts and times) in the
 * shape the contract returns — one whose term has expired, which is the case worth
 * having a test for. `nowSeconds` is injected so "unlockable" can be tested at a
 * fixed instant; a boundary is not testable against a moving clock.
 */

import { describe, expect, it } from 'vitest';
import { locksFromRows, programFromRows } from './loanStaking';
import { priceFromPoolRows } from './metalXPrice';

/** An example `XPR<>LOAN` pool row with round numbers. Mid = 0.15 XPR per LOAN. */
const POOL = [
  {
    lt_symbol: '8,XPRLOAN',
    creator: 'metalx',
    memo: 'XPR<>LOAN',
    pool1: { quantity: '600000000.0000 XPR', contract: 'eosio.token' },
    pool2: { quantity: '4000000000.0000 LOAN', contract: 'loan.token' },
    amplifier: 0,
    fee: { exchange_fee: 30, protocol_fee: 0 },
  },
];

const PRICE = priceFromPoolRows(POOL);

/** An example program row, in the shape `lock.token` returns. */
const PROGRAM_ROWS = [
  {
    index: 0,
    stakedToken: { sym: '4,LOAN', contract: 'loan.token' },
    programToken: { sym: '4,SLOAN', contract: 'locked.token' },
    minDuration: 604800,
    maxDuration: 126227808,
    minMultiplier: 1,
    maxMultiplier: 4,
    stakingEnabled: 1,
    unstakingEnabled: 1,
  },
];

/** Two example tranches. 101 runs to ~Jan 2029; 102 expired in Apr 2025. */
const STAKE_ROWS = [
  {
    index: 101,
    programsIndex: 0,
    account: 'demouser1',
    stakedQuantity: { quantity: '400000.0000 LOAN', contract: 'loan.token' },
    programQuantity: { quantity: '1600000.0000 SLOAN', contract: 'locked.token' },
    stakedFrom: 1735689600,
    stakedTo: 1861917408,
  },
  {
    index: 102,
    programsIndex: 0,
    account: 'demouser1',
    stakedQuantity: { quantity: '250000.0000 LOAN', contract: 'loan.token' },
    programQuantity: { quantity: '275000.0000 SLOAN', contract: 'locked.token' },
    stakedFrom: 1735689600,
    stakedTo: 1743638400,
  },
];

/** A clock after 102's term, well before 101's. */
const NOW = 1786000000;

describe('reading the lock program', () => {
  it('reads the term bounds in days and the multiplier range', () => {
    const program = programFromRows(PROGRAM_ROWS);
    expect(program).not.toBeNull();
    expect(program!.minTermDays).toBe(7);
    expect(program!.maxTermDays).toBeCloseTo(1461.0, 1);
    expect(program!.minMultiplier).toBe(1);
    expect(program!.maxMultiplier).toBe(4);
    expect(program!.stakingEnabled).toBe(true);
    expect(program!.unstakingEnabled).toBe(true);
  });

  it('returns null rather than a fabricated program when the table is empty', () => {
    expect(programFromRows([])).toBeNull();
  });

  it('reports staking closed when the contract says so', () => {
    const program = programFromRows([{ ...PROGRAM_ROWS[0], stakingEnabled: 0 }]);
    expect(program!.stakingEnabled).toBe(false);
    // Existing locks still unwind, which is exactly why these are separate flags.
    expect(program!.unstakingEnabled).toBe(true);
  });
});

describe('reading lock tranches', () => {
  it('keeps tranches separate and sorts the withdrawable one first', () => {
    const locks = locksFromRows(STAKE_ROWS, PRICE, 0.005, NOW);
    expect(locks).toHaveLength(2);
    expect(locks[0].index).toBe(102);
    expect(locks[1].index).toBe(101);
  });

  it('measures the multiplier from the two quantities, not from the term', () => {
    const locks = locksFromRows(STAKE_ROWS, PRICE, null, NOW);
    const long = locks.find((l) => l.index === 101)!;
    const short = locks.find((l) => l.index === 102)!;
    // 1,600,000 SLOAN against 400,000 LOAN — the program's ceiling.
    expect(long.multiplier).toBeCloseTo(4, 6);
    expect(short.multiplier).toBeCloseTo(1.1, 4);
  });

  it('flags the tranche whose term has already passed', () => {
    const locks = locksFromRows(STAKE_ROWS, PRICE, null, NOW);
    const expired = locks.find((l) => l.index === 102)!;
    expect(expired.unlockable).toBe(true);
    expect(expired.daysRemaining).toBeLessThan(0);

    const live = locks.find((l) => l.index === 101)!;
    expect(live.unlockable).toBe(false);
    expect(live.daysRemaining).toBeGreaterThan(0);
  });

  it('treats the unlock instant itself as unlockable', () => {
    const [lock] = locksFromRows([STAKE_ROWS[1]], PRICE, null, 1743638400);
    expect(lock.unlockable).toBe(true);
    expect(lock.daysRemaining).toBe(0);
  });

  it('reports the term the holder actually chose', () => {
    const locks = locksFromRows(STAKE_ROWS, PRICE, null, NOW);
    // 1735689600 → 1861917408 is the program's 4-year maximum.
    expect(locks.find((l) => l.index === 101)!.termDays).toBeCloseTo(1461.0, 1);
    expect(locks.find((l) => l.index === 102)!.termDays).toBeCloseTo(92.0, 1);
  });

  it('values locked LOAN through the pool ratio', () => {
    const locks = locksFromRows([STAKE_ROWS[0]], PRICE, null, NOW);
    // 400,000 LOAN × 0.15 XPR per LOAN.
    expect(locks[0].xprEquivalent).toBeCloseTo(60_000, 2);
  });

  it('leaves value null, not zero, when there is no XPR quote', () => {
    const locks = locksFromRows([STAKE_ROWS[0]], PRICE, null, NOW);
    expect(locks[0].xprEquivalent).not.toBeNull();
    expect(locks[0].valueUsd).toBeNull();
  });

  it('leaves value null when the pool refuses to price LOAN', () => {
    const noPrice = priceFromPoolRows([]);
    const locks = locksFromRows([STAKE_ROWS[0]], noPrice, 0.005, NOW);
    // The tranche still exists, with its quantity — it is just unvalued.
    expect(locks[0].loan).toBe(400_000);
    expect(locks[0].xprEquivalent).toBeNull();
    expect(locks[0].valueUsd).toBeNull();
  });

  it('ignores a LOAN from any other contract', () => {
    const impostor = [
      {
        ...STAKE_ROWS[0],
        stakedQuantity: { quantity: '400000.0000 LOAN', contract: 'scam.token' },
      },
    ];
    expect(locksFromRows(impostor, PRICE, 0.005, NOW)).toHaveLength(0);
  });

  it('skips a fully withdrawn tranche rather than showing a zero row', () => {
    const drained = [
      {
        ...STAKE_ROWS[0],
        stakedQuantity: { quantity: '0.0000 LOAN', contract: 'loan.token' },
      },
    ];
    expect(locksFromRows(drained, PRICE, 0.005, NOW)).toHaveLength(0);
  });

  it('survives a row with no SLOAN rather than dividing by nothing', () => {
    const odd = [{ ...STAKE_ROWS[0], programQuantity: { quantity: '', contract: '' } }];
    const [lock] = locksFromRows(odd, PRICE, null, NOW);
    expect(lock.sloan).toBe(0);
    expect(lock.multiplier).toBe(0);
    // The LOAN is real and still valued — only the weight is unknown.
    expect(lock.xprEquivalent).toBeCloseTo(60_000, 2);
  });

  it('returns nothing for an account with no locks', () => {
    expect(locksFromRows([], PRICE, 0.005, NOW)).toEqual([]);
  });
});
