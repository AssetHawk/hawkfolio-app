/** Money, quantity and percentage formatting. Every figure in the UI goes
 *  through here so columns stay aligned and rounding is consistent. */

const usd0 = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
});

const usd2 = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const usd4 = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});

/**
 * Sub-cent money, at two significant figures wherever they fall.
 *
 * A fixed number of decimals cannot cover the range this app now holds. SNIPS
 * trades around $0.0000255, and four decimals renders that as `$0.0000` — a
 * measured price displayed as nothing, which is the same lie as printing zero
 * for an unknown. Significant digits follow the magnitude instead: `$0.000026`.
 *
 * Two figures rather than more because this is a price to recognise, not one to
 * settle a trade against, and a long tail at this scale is noise that spoils the
 * column alignment everything else in this file exists to keep.
 */
const usdTiny = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumSignificantDigits: 2,
});

/** Below this, two decimals would round a real figure to nothing. */
const SUB_CENT = 0.01;

/** Large figures drop cents; small unit prices keep up to 4 decimals. */
export function formatUsd(value: number | null, opts: { compact?: boolean } = {}) {
  if (value === null || !Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (opts.compact && abs >= 1000) return usd0.format(value);
  if (abs > 0 && abs < SUB_CENT) return usdTiny.format(value);
  if (abs > 0 && abs < 1) return usd4.format(value);
  return usd2.format(value);
}

export function formatQuantity(value: number) {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const maximumFractionDigits = abs >= 1000 ? 2 : abs >= 1 ? 4 : 8;
  return new Intl.NumberFormat('en-US', { maximumFractionDigits }).format(value);
}

export function formatPct(value: number | null, opts: { signed?: boolean } = {}) {
  if (value === null || !Number.isFinite(value)) return '—';
  const sign = opts.signed && value > 0 ? '+' : '';
  return `${sign}${value.toFixed(2)}%`;
}

export function formatShare(share: number) {
  return `${(share * 100).toFixed(share >= 0.1 ? 0 : 1)}%`;
}

/**
 * Gain green / loss red / muted for flat or unknown.
 *
 * Deliberately NOT gold: gold is the brand accent and means "interactive or
 * active" everywhere else in the app. If gains were gold, every rising number
 * would look like a link.
 */
export function deltaClass(value: number | null) {
  if (value === null || value === 0) return 'text-mute';
  return value > 0 ? 'text-gain' : 'text-loss';
}

/** "just now" / "4m ago" / "3h ago" — for freshness, where exact time is noise. */
export function formatAgo(iso: string | null) {
  if (!iso) return 'never';
  const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 45) return 'just now';
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)}h ago`;
  return `${Math.round(seconds / 86400)}d ago`;
}

export function formatClock(iso: string) {
  return new Date(iso).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

/**
 * A calendar day, for hand-entered valuations: "12 Mar 2026".
 *
 * Long-form month rather than a numeric date, because 03/12 means two
 * different days either side of the Atlantic and this figure's whole job is to
 * be unambiguous about when it was true.
 */
export function formatDay(iso: string | null) {
  if (!iso) return null;
  return new Date(iso).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

/**
 * Today as `YYYY-MM-DD`, in the user's own timezone, for date inputs.
 *
 * Offset-shifted before slicing because a plain `toISOString()` is UTC, and
 * anyone west of it would open a "valued on" field already defaulted to
 * tomorrow — and then be blocked by its own `max`.
 */
export function today(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

/**
 * An ISO timestamp reduced to the `YYYY-MM-DD` a date input wants. Null in,
 * empty out, so a row with no recorded date opens with an empty field rather
 * than today's — the absence is the honest answer.
 */
export function toDateInput(iso: string | null): string {
  return iso ? iso.slice(0, 10) : '';
}

/**
 * Whole months since a date, for judging how stale a hand-entered value is.
 * Null when there is no date to judge — which is its own kind of stale, and
 * the caller says so in words rather than printing a number it invented.
 */
export function monthsSince(iso: string | null): number | null {
  if (!iso) return null;
  const then = new Date(iso);
  const now = new Date();
  const months =
    (now.getFullYear() - then.getFullYear()) * 12 + (now.getMonth() - then.getMonth());
  return Math.max(0, months);
}
