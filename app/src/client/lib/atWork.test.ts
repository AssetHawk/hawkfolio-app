import { describe, expect, it } from 'vitest';

import { isAtWork, isClaimOpening } from './atWork';

describe('isAtWork', () => {
  it('pulses capital measured as earning', () => {
    expect(isAtWork(true)).toBe(true);
  });

  it('does not pulse capital measured as idle', () => {
    expect(isAtWork(false)).toBe(false);
  });

  it('does not pulse when the chain does not say', () => {
    // The `null` state exists precisely because the data is unavailable — Flare's
    // RNat is the live case. Pulsing it would assert something no reading
    // supports, and the earning ratio already excludes it rather than guessing.
    expect(isAtWork(null)).toBe(false);
  });

  it('does not pulse an absent flag', () => {
    // Segments that predate the flag keep the plain treatment rather than
    // opting themselves in.
    expect(isAtWork(undefined)).toBe(false);
  });
});

describe('isClaimOpening', () => {
  it('does not fire on the first reading', () => {
    // A claim that was already waiting when the page loaded is arrival, not an
    // opening; the card's entrance animation covers it.
    expect(isClaimOpening(undefined, true)).toBe(false);
    expect(isClaimOpening(undefined, false)).toBe(false);
  });

  it('fires when a claim becomes available', () => {
    expect(isClaimOpening(false, true)).toBe(true);
  });

  it('does not re-fire while the claim stays available', () => {
    // Refetches run on an interval and an unclaimed reward stays unclaimed, so
    // this is the common tick.
    expect(isClaimOpening(true, true)).toBe(false);
  });

  it('does not fire when the claim is taken', () => {
    expect(isClaimOpening(true, false)).toBe(false);
  });

  it('does not fire while there is still nothing to claim', () => {
    expect(isClaimOpening(false, false)).toBe(false);
  });
});
