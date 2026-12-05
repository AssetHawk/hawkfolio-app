/**
 * Showing the same money in a currency other than the one it is stored in.
 *
 * **USD remains the only storage currency.** Every quantity in every store,
 * every snapshot, every cost basis and every ledger row stays in dollars, and
 * nothing here writes. Conversion happens at the last possible moment, on the
 * way to a screen. Anything else would mean a portfolio whose recorded history
 * changes shape when the reader changes a dropdown, and a net-worth series that
 * cannot be compared with itself.
 *
 * The consequence to be honest about, and it is surfaced in the UI rather than
 * buried here: **a converted figure carries two uncertainties, not one.** A
 * euro total moves when crypto moves and when the euro moves, and a day where
 * nothing was bought or sold can still show a gain. This module converts; it
 * does not pretend the conversion is free of meaning.
 */

/**
 * The currencies on offer.
 *
 * A short list rather than everything CoinGecko quotes. Each one costs nothing
 * extra to fetch — they all arrive in one request — but each one is a claim
 * that the app's rounding, symbol placement and column widths have been looked
 * at in that currency. Five is a list that can be checked; fifty is a list that
 * has not been.
 */
export const DISPLAY_CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY'] as const;

export type DisplayCurrency = (typeof DISPLAY_CURRENCIES)[number];

export const DEFAULT_CURRENCY: DisplayCurrency = 'USD';

/** Long names for the picker. Codes alone are a quiz. */
export const CURRENCY_LABELS: Record<DisplayCurrency, string> = {
  USD: 'US dollar',
  EUR: 'Euro',
  GBP: 'Pound sterling',
  CAD: 'Canadian dollar',
  AUD: 'Australian dollar',
  JPY: 'Japanese yen',
};

export function isDisplayCurrency(value: unknown): value is DisplayCurrency {
  return typeof value === 'string' && (DISPLAY_CURRENCIES as readonly string[]).includes(value);
}

/**
 * One US dollar, expressed in the display currency.
 *
 * `rate` is null when the rate could not be read. That is not the same as 1:
 * treating an unknown rate as parity would silently relabel dollars as euros,
 * which is the single worst thing a currency feature can do. Callers must show
 * an em dash or fall back to USD explicitly — see `formatMoney`.
 */
export interface FxRate {
  currency: DisplayCurrency;
  /** USD → `currency`. Exactly 1 for USD, which needs no feed at all. */
  rate: number | null;
  /** When the rate was read upstream. Null for USD, and when unknown. */
  fetchedAt: string | null;
}

export const USD_RATE: FxRate = { currency: 'USD', rate: 1, fetchedAt: null };

/**
 * A dollar amount in the display currency, or null if it cannot be stated.
 *
 * Null propagates rather than being swallowed. A missing input and a missing
 * rate are different failures with the same correct output: say nothing.
 */
export function convertUsd(usd: number | null, fx: FxRate): number | null {
  if (usd === null || !Number.isFinite(usd)) return null;
  if (fx.rate === null || !Number.isFinite(fx.rate)) return null;
  return usd * fx.rate;
}

/**
 * Currencies whose smallest ordinary unit is the whole number.
 *
 * Yen has no subunit in practice, so `¥1,234.00` is two digits of noise on
 * every row. Everything else here has cents.
 */
const ZERO_DECIMAL: ReadonlySet<string> = new Set(['JPY']);

/** Below this, two decimals would round a real figure to nothing. */
const SUB_CENT = 0.01;

const formatters = new Map<string, Intl.NumberFormat>();

function formatter(currency: DisplayCurrency, options: Intl.NumberFormatOptions) {
  const key = `${currency}:${JSON.stringify(options)}`;
  let found = formatters.get(key);
  if (!found) {
    /* `en-US` for every currency, deliberately. It fixes the *grouping and
       decimal marks* to one convention across the whole app, so a column of
       numbers does not change punctuation when the currency changes. The
       currency symbol still follows the currency. Locale-correct formatting
       would be a separate decision about the reader's language, which this
       setting is not. */
    found = new Intl.NumberFormat('en-US', { style: 'currency', currency, ...options });
    formatters.set(key, found);
  }
  return found;
}

/**
 * A dollar figure, converted and formatted for display.
 *
 * Mirrors `client/lib/format.ts`'s `formatUsd` band for band — compact above a
 * thousand, four decimals under one, two significant figures under a cent —
 * because those bands exist for reasons that do not change with the currency: a
 * sub-cent token price rendered at two decimals is a measured number displayed
 * as nothing.
 *
 * Returns an em dash for anything it cannot state, including a missing rate.
 * There is no fallback to dollars: a figure silently labelled in the wrong
 * currency is worse than no figure.
 */
export function formatMoney(
  usd: number | null,
  fx: FxRate,
  opts: { compact?: boolean } = {}
): string {
  const value = convertUsd(usd, fx);
  if (value === null) return '—';

  const { currency } = fx;
  const abs = Math.abs(value);

  if (ZERO_DECIMAL.has(currency)) {
    /* Yen thresholds are not dollar thresholds. One yen is worth well under a
       cent, so the sub-cent band would catch ordinary amounts; scaling the
       bands by the rate would be a second set of magic numbers. Whole units
       above one, significant figures below, is the honest simplification. */
    if (abs > 0 && abs < 1) {
      return formatter(currency, { maximumSignificantDigits: 2 }).format(value);
    }
    return formatter(currency, { maximumFractionDigits: 0 }).format(value);
  }

  if (opts.compact && abs >= 1000) {
    return formatter(currency, { maximumFractionDigits: 0 }).format(value);
  }
  if (abs > 0 && abs < SUB_CENT) {
    return formatter(currency, { maximumSignificantDigits: 2 }).format(value);
  }
  if (abs > 0 && abs < 1) {
    return formatter(currency, { minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(value);
  }
  return formatter(currency, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
}

/**
 * USD → each display currency, from one coin quoted in all of them.
 *
 * CoinGecko has no FX endpoint, but `/simple/price` takes several
 * `vs_currencies` in one request, so quoting a single well-known coin in USD
 * and in each fiat gives every rate as a ratio: if bitcoin is $100,000 and
 * €92,000 then a dollar is €0.92. Accurate to whatever CoinGecko's own
 * conversion is, which is the same source the prices come from — so a total and
 * its converted twin cannot disagree about the exchange rate.
 *
 * Pure, so the arithmetic is testable without the network. A currency whose
 * quote is missing or non-positive is left out rather than defaulted; the
 * caller renders an em dash.
 */
export function deriveFxRates(
  quotes: Record<string, unknown> | null | undefined
): Partial<Record<DisplayCurrency, number>> {
  const usd = quotes?.['usd'];
  if (typeof usd !== 'number' || !Number.isFinite(usd) || usd <= 0) return {};

  const out: Partial<Record<DisplayCurrency, number>> = { USD: 1 };
  for (const currency of DISPLAY_CURRENCIES) {
    if (currency === 'USD') continue;
    const quoted = quotes?.[currency.toLowerCase()];
    if (typeof quoted !== 'number' || !Number.isFinite(quoted) || quoted <= 0) continue;
    out[currency] = quoted / usd;
  }
  return out;
}
