import { describe, expect, it } from 'vitest';

import { isRealValueChange } from './valueFlash';

describe('isRealValueChange', () => {
  it('does not fire on the first reading', () => {
    expect(isRealValueChange(undefined, 1000)).toBe(false);
  });

  it('fires when a real value moves', () => {
    expect(isRealValueChange(1000, 1001)).toBe(true);
    expect(isRealValueChange(1000, 999)).toBe(true);
  });

  it('does not fire when a refetch returns the same reading', () => {
    expect(isRealValueChange(1000, 1000)).toBe(false);
    expect(isRealValueChange(0, 0)).toBe(false);
  });

  it('treats a move to or from zero as a real change', () => {
    // Selling out is a change the user should see marked.
    expect(isRealValueChange(1000, 0)).toBe(true);
    expect(isRealValueChange(0, 1000)).toBe(true);
  });

  it('ignores arriving at or leaving "no value"', () => {
    expect(isRealValueChange(null, 1000)).toBe(false);
    expect(isRealValueChange(1000, null)).toBe(false);
    expect(isRealValueChange(null, null)).toBe(false);
  });

  it('ignores undefined on either side', () => {
    expect(isRealValueChange(undefined, undefined)).toBe(false);
    expect(isRealValueChange(1000, undefined)).toBe(false);
  });

  it('ignores non-finite readings from a failed quote', () => {
    expect(isRealValueChange(Number.NaN, 1000)).toBe(false);
    expect(isRealValueChange(1000, Number.NaN)).toBe(false);
    expect(isRealValueChange(1000, Number.POSITIVE_INFINITY)).toBe(false);
  });

  it('does not treat -0 and 0 as a change', () => {
    // `!==` says these are equal, which is the answer we want: a sign flip on
    // zero is not something that happened to the portfolio.
    expect(isRealValueChange(0, -0)).toBe(false);
  });
});
