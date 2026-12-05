/**
 * Money formatting, at the two ends where it can lie.
 *
 * The middle of the range is uninteresting. What matters is that a real figure
 * never renders as nothing — a sub-cent price shown as `$0.0000` is
 * indistinguishable from worthless — and that an *unknown* still renders as an
 * em dash rather than a zero, which is the rule the whole app is built on.
 */

import { describe, expect, it } from 'vitest';

import { formatUsd } from './format';

describe('formatUsd', () => {
  it('renders an unknown as an em dash, never a zero', () => {
    expect(formatUsd(null)).toBe('—');
    expect(formatUsd(Number.NaN)).toBe('—');
  });

  it('keeps a real sub-cent price visible', () => {
    // SNIPS, measured from its XPR pool. Four decimals would print $0.0000.
    expect(formatUsd(0.000025521746)).toBe('$0.000026');
    expect(formatUsd(0.0000004)).toBe('$0.0000004');
  });

  it('still prints an actual zero as zero', () => {
    expect(formatUsd(0)).toBe('$0.00');
  });

  it('keeps the sign on a small negative', () => {
    expect(formatUsd(-0.000025521746)).toBe('-$0.000026');
  });

  it('leaves ordinary figures alone', () => {
    expect(formatUsd(0.1042)).toBe('$0.1042');
    expect(formatUsd(1.5)).toBe('$1.50');
    expect(formatUsd(1234.56)).toBe('$1,234.56');
    expect(formatUsd(1234.56, { compact: true })).toBe('$1,235');
  });
});
