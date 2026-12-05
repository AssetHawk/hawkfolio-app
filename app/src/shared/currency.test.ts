import { describe, expect, it } from 'vitest';

import {
  DEFAULT_CURRENCY,
  DISPLAY_CURRENCIES,
  USD_RATE,
  convertUsd,
  deriveFxRates,
  formatMoney,
  isDisplayCurrency,
  type FxRate,
} from './currency';

const eur: FxRate = { currency: 'EUR', rate: 0.92, fetchedAt: '2026-01-01T00:00:00.000Z' };
const jpy: FxRate = { currency: 'JPY', rate: 150, fetchedAt: null };
const broken: FxRate = { currency: 'EUR', rate: null, fetchedAt: null };

describe('isDisplayCurrency', () => {
  it('accepts every currency on offer', () => {
    for (const currency of DISPLAY_CURRENCIES) {
      expect(isDisplayCurrency(currency)).toBe(true);
    }
  });

  it('rejects near misses and non-strings', () => {
    expect(isDisplayCurrency('usd')).toBe(false);
    expect(isDisplayCurrency('CHF')).toBe(false);
    expect(isDisplayCurrency('')).toBe(false);
    expect(isDisplayCurrency(null)).toBe(false);
    expect(isDisplayCurrency(undefined)).toBe(false);
    expect(isDisplayCurrency(1)).toBe(false);
  });

  it('defaults to a currency it would itself accept', () => {
    expect(isDisplayCurrency(DEFAULT_CURRENCY)).toBe(true);
  });
});

describe('convertUsd', () => {
  it('multiplies by the rate', () => {
    expect(convertUsd(100, eur)).toBeCloseTo(92, 10);
  });

  it('passes dollars through untouched at parity', () => {
    expect(convertUsd(1234.56, USD_RATE)).toBe(1234.56);
  });

  it('keeps the sign of a loss', () => {
    expect(convertUsd(-50, eur)).toBeCloseTo(-46, 10);
  });

  it('converts zero to zero rather than to nothing', () => {
    expect(convertUsd(0, eur)).toBe(0);
  });

  it('propagates a null input', () => {
    expect(convertUsd(null, eur)).toBeNull();
  });

  it('refuses a null rate rather than assuming parity', () => {
    expect(convertUsd(100, broken)).toBeNull();
  });

  it('refuses non-finite inputs and rates', () => {
    expect(convertUsd(Number.NaN, eur)).toBeNull();
    expect(convertUsd(Number.POSITIVE_INFINITY, eur)).toBeNull();
    expect(convertUsd(100, { currency: 'EUR', rate: Number.NaN, fetchedAt: null })).toBeNull();
  });
});

describe('formatMoney', () => {
  it('shows an em dash when there is no figure', () => {
    expect(formatMoney(null, eur)).toBe('—');
  });

  it('shows an em dash rather than dollars when the rate is missing', () => {
    const rendered = formatMoney(1000, broken);
    expect(rendered).toBe('—');
    expect(rendered).not.toContain('1,000');
  });

  it('labels the figure with the display currency, not the storage currency', () => {
    expect(formatMoney(100, eur)).toContain('€');
    expect(formatMoney(100, eur)).not.toContain('$');
  });

  it('renders ordinary amounts with two decimals', () => {
    expect(formatMoney(100, USD_RATE)).toBe('$100.00');
  });

  it('drops the decimals above a thousand when compact', () => {
    expect(formatMoney(12345.67, USD_RATE, { compact: true })).toBe('$12,346');
  });

  it('keeps the decimals under a thousand even when compact', () => {
    expect(formatMoney(999.5, USD_RATE, { compact: true })).toBe('$999.50');
  });

  it('gives four decimals to amounts under one unit', () => {
    expect(formatMoney(0.1234, USD_RATE)).toBe('$0.1234');
  });

  it('falls back to significant figures below a cent', () => {
    expect(formatMoney(0.000012, USD_RATE)).toBe('$0.000012');
  });

  it('renders zero plainly rather than as a sub-cent dust figure', () => {
    expect(formatMoney(0, USD_RATE)).toBe('$0.00');
  });

  it('uses one grouping convention regardless of currency', () => {
    expect(formatMoney(1234.5, USD_RATE)).toContain('1,234');
    expect(formatMoney(1234.5 / 0.92, eur)).toContain('1,234');
  });

  describe('zero-decimal currencies', () => {
    it('omits the subunit yen does not use', () => {
      expect(formatMoney(100, jpy)).toBe('¥15,000');
    });

    it('rounds a fractional yen amount to whole units', () => {
      expect(formatMoney(0.01, jpy)).toBe('¥2');
    });

    it('still says something for an amount under one yen', () => {
      const rendered = formatMoney(0.001, jpy);
      expect(rendered).toBe('¥0.15');
    });

    it('renders zero as zero yen', () => {
      expect(formatMoney(0, jpy)).toBe('¥0');
    });
  });
});

describe('deriveFxRates', () => {
  it('turns one coin quoted in many currencies into ratios', () => {
    const rates = deriveFxRates({ usd: 100000, eur: 92000, gbp: 79000, jpy: 15000000 });
    expect(rates.USD).toBe(1);
    expect(rates.EUR).toBeCloseTo(0.92, 10);
    expect(rates.GBP).toBeCloseTo(0.79, 10);
    expect(rates.JPY).toBeCloseTo(150, 10);
  });

  it('omits a currency that was not quoted rather than defaulting it', () => {
    const rates = deriveFxRates({ usd: 100, eur: 92 });
    expect(rates.EUR).toBeCloseTo(0.92, 10);
    expect(rates.CAD).toBeUndefined();
    expect('CAD' in rates).toBe(false);
  });

  it('omits quotes that are zero, negative, non-finite or the wrong type', () => {
    const rates = deriveFxRates({
      usd: 100,
      eur: 0,
      gbp: -92,
      cad: Number.NaN,
      aud: '130',
      jpy: null,
    });
    expect(rates).toEqual({ USD: 1 });
  });

  it('returns nothing at all when the reference quote is unusable', () => {
    expect(deriveFxRates({ eur: 92 })).toEqual({});
    expect(deriveFxRates({ usd: 0, eur: 92 })).toEqual({});
    expect(deriveFxRates({ usd: -1, eur: 92 })).toEqual({});
    expect(deriveFxRates({ usd: '100', eur: 92 })).toEqual({});
  });

  it('survives a missing response', () => {
    expect(deriveFxRates(null)).toEqual({});
    expect(deriveFxRates(undefined)).toEqual({});
    expect(deriveFxRates({})).toEqual({});
  });

  it('ignores currencies outside the offered list', () => {
    const rates = deriveFxRates({ usd: 100, chf: 88, eur: 92 });
    expect(Object.keys(rates).sort()).toEqual(['EUR', 'USD']);
  });
});
