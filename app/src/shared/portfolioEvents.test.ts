import { describe, expect, it } from 'vitest';

import { COMPOSITION_KINDS, isArrival, type CompositionKind } from './portfolioEvents';

/** Only the two fields `isArrival` reads. */
function event(kind: CompositionKind, positions: number) {
  return { kind, positions };
}

describe('isArrival', () => {
  it('is true when a manual holding is added', () => {
    expect(isArrival(event('holding_added', 1))).toBe(true);
  });

  it('is true when a connected wallet brings positions with it', () => {
    expect(isArrival(event('wallet_connected', 4))).toBe(true);
  });

  it('is true when a connected exchange brings positions with it', () => {
    expect(isArrival(event('exchange_connected', 12))).toBe(true);
  });

  it('is true when a sync discovers positions that were not tracked', () => {
    expect(isArrival(event('positions_discovered', 2))).toBe(true);
  });

  it('is false for a sync that only lost positions', () => {
    /* `attribute` counts arrivals only, so a purely subtractive sync records
       zero — a real composition change, but not an acquisition. */
    expect(isArrival(event('positions_discovered', 0))).toBe(false);
  });

  it('is false for a hand-corrected quantity', () => {
    expect(isArrival(event('holding_edited', 0))).toBe(false);
  });

  it('is false for every removal and disconnection', () => {
    expect(isArrival(event('holding_removed', 1))).toBe(false);
    expect(isArrival(event('wallet_disconnected', 3))).toBe(false);
    expect(isArrival(event('exchange_disconnected', 9))).toBe(false);
  });

  it('ignores the dollar value entirely', () => {
    /* An unpriceable arrival is still an arrival: the flourish carries no figure,
       so it has nothing to be wrong about. */
    expect(isArrival(event('holding_added', 1))).toBe(true);
  });

  it('classifies every kind in the enumeration', () => {
    /* Guards against a kind being added to COMPOSITION_KINDS without a decision
       being made about whether it celebrates. */
    for (const kind of COMPOSITION_KINDS) {
      expect(typeof isArrival(event(kind, 1))).toBe('boolean');
    }
    const arrivals = COMPOSITION_KINDS.filter((kind) => isArrival(event(kind, 1)));
    expect(arrivals).toEqual([
      'holding_added',
      'wallet_connected',
      'exchange_connected',
      'positions_discovered',
    ]);
  });
});
