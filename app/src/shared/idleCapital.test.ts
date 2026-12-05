import { describe, expect, it } from 'vitest';
import {
  buildFlareIdleContacts,
  buildIdleSpotlight,
  measuredUsdPerFlrPerDay,
  MIN_IDLE_USD,
  type FlareIdleInput,
} from './idleCapital';

function input(overrides: Partial<FlareIdleInput> = {}): FlareIdleInput {
  return {
    wrappedIdle: 0,
    native: 0,
    delegated: 100_000,
    validator: 0,
    liquid: 0,
    flrPriceUsd: 0.02,
    accrualUsdPerDay: 10,
    asOf: '2026-08-06',
    ...overrides,
  };
}

describe('measuredUsdPerFlrPerDay', () => {
  it('divides measured accrual by the quantity that earned it', () => {
    // $10/day across 100,000 earning FLR.
    expect(measuredUsdPerFlrPerDay(input())).toBeCloseTo(0.0001, 12);
  });

  it('counts all three earning forms in the denominator', () => {
    const rate = measuredUsdPerFlrPerDay(
      input({ delegated: 50_000, validator: 30_000, liquid: 20_000 }),
    );
    expect(rate).toBeCloseTo(0.0001, 12);
  });

  it('refuses when no accrual has been measured', () => {
    expect(measuredUsdPerFlrPerDay(input({ accrualUsdPerDay: null }))).toBeNull();
  });

  it('refuses a non-positive measured rate rather than projecting a loss of yield', () => {
    expect(measuredUsdPerFlrPerDay(input({ accrualUsdPerDay: 0 }))).toBeNull();
  });

  it('refuses when nothing is earning, so there is no rate to borrow', () => {
    expect(
      measuredUsdPerFlrPerDay(input({ delegated: 0, validator: 0, liquid: 0 })),
    ).toBeNull();
  });
});

describe('buildFlareIdleContacts', () => {
  it('names wrapped-but-undelegated FLR with its projected difference', () => {
    // 500,000 idle FLR at $0.0001/FLR/day over 30 days = $1,500.
    const contacts = buildFlareIdleContacts(input({ wrappedIdle: 500_000 }));
    expect(contacts).toHaveLength(1);
    expect(contacts[0].id).toBe('flare-wrapped-idle');
    expect(contacts[0].form).toBe('wrapped, not delegated');
    expect(contacts[0].usdValue).toBeCloseTo(10_000, 6);
    expect(contacts[0].projectedUsd).toBeCloseTo(1500, 6);
  });

  it('keeps the two idle states apart, because the fixes differ', () => {
    const contacts = buildFlareIdleContacts(input({ wrappedIdle: 500_000, native: 400_000 }));
    expect(contacts.map((contact) => contact.id)).toEqual([
      'flare-wrapped-idle',
      'flare-native',
    ]);
    expect(contacts[1].action).toContain('Wrap');
  });

  it('puts the largest opportunity first', () => {
    const contacts = buildFlareIdleContacts(input({ wrappedIdle: 100_000, native: 900_000 }));
    expect(contacts[0].id).toBe('flare-native');
  });

  it('still names the position when no rate has been measured', () => {
    const contacts = buildFlareIdleContacts(
      input({ wrappedIdle: 500_000, accrualUsdPerDay: null }),
    );
    expect(contacts).toHaveLength(1);
    expect(contacts[0].projectedUsd).toBeNull();
  });

  it('publishes nothing without a price rather than valuing idle capital at zero', () => {
    expect(buildFlareIdleContacts(input({ wrappedIdle: 500_000, flrPriceUsd: null }))).toEqual([]);
  });

  it('drops idle capital too small to be worth a card', () => {
    const tiny = (MIN_IDLE_USD - 1) / 0.02;
    expect(buildFlareIdleContacts(input({ wrappedIdle: tiny }))).toEqual([]);
  });

  it('drops a position whose projected gain is under a dollar a month', () => {
    // Large enough in dollars, but the measured rate makes acting pointless.
    const contacts = buildFlareIdleContacts(
      input({ wrappedIdle: 100_000, accrualUsdPerDay: 0.0001 }),
    );
    expect(contacts).toEqual([]);
  });

  it('says nothing at all when no FLR is idle', () => {
    expect(buildFlareIdleContacts(input())).toEqual([]);
  });
});

describe('buildIdleSpotlight', () => {
  it('states the basis when any contact carries a projection', () => {
    const spotlight = buildIdleSpotlight(input({ wrappedIdle: 500_000 }));
    expect(spotlight.contacts).toHaveLength(1);
    expect(spotlight.basis).toContain('actually been earning');
    expect(spotlight.asOf).toBe('2026-08-06');
  });

  it('omits the basis when nothing is projected', () => {
    const spotlight = buildIdleSpotlight(
      input({ wrappedIdle: 500_000, accrualUsdPerDay: null }),
    );
    expect(spotlight.basis).toBeNull();
  });

  it('collapses to nothing when there is no Flare reading', () => {
    const spotlight = buildIdleSpotlight(null);
    expect(spotlight.contacts).toEqual([]);
    expect(spotlight.basis).toBeNull();
    expect(spotlight.asOf).toBeNull();
  });
});
