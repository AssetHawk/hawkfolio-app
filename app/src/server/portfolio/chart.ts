/**
 * Intraday price history for a single asset — the chart behind a holding.
 *
 * Separate from `prices.ts` because the cost profile is the opposite way round.
 * A quote is batched across the whole portfolio and runs on every dashboard
 * load; a chart is **one asset, on demand, only when someone opens it**. Mixing
 * them would either put a 30 KB payload on the hot path or force the chart
 * through a batching layer it doesn't need.
 *
 * The honest bit: **"24h" means different things for the two feeds, and this
 * module refuses to pretend otherwise.**
 *
 * - **Crypto trades continuously**, so CoinGecko's `market_chart?days=1` really
 *   is a rolling 24 hours (measured: 288 points, one every 5 minutes).
 * - **Equities do not.** Yahoo's `range=1d` returns a single *trading session* —
 *   measured here as 13:30–20:00 UTC, i.e. 9:30–16:00 ET, 79 slots. Stretching
 *   that to a "24h chart" would draw a flat overnight line the market never
 *   traded through. So the window is labelled per asset and the UI says which
 *   one it's showing.
 *
 * Thin ETFs also don't print every 5 minutes (BITW came back 40/79 non-null),
 * so gaps are dropped rather than zero-filled and the x-axis is plotted on
 * **time, not index** — otherwise a quiet hour would render the same width as a
 * busy one.
 */

import type { AssetChart, AssetChartPoint, AssetClass } from '@/shared/portfolio';
import { getCoinGecko } from './coingecko';
import { knownCoinId } from './prices';

const FETCH_TIMEOUT_MS = 10_000;
/** Points arrive at 5-minute granularity, so a finer cache buys nothing. */
const CHART_TTL_MS = 5 * 60_000;
/** Bounded so a long session can't grow this without limit. */
const MAX_CACHED_CHARTS = 200;

interface CacheEntry {
  chart: AssetChart;
  at: number;
}

const chartCache = new Map<string, CacheEntry>();

function readCache(key: string): AssetChart | null {
  const hit = chartCache.get(key);
  if (!hit || Date.now() - hit.at >= CHART_TTL_MS) return null;
  return hit.chart;
}

function writeCache(key: string, chart: AssetChart) {
  if (chartCache.size >= MAX_CACHED_CHARTS) {
    // Oldest insertion first — Map preserves insertion order.
    const oldest = chartCache.keys().next().value;
    if (oldest !== undefined) chartCache.delete(oldest);
  }
  chartCache.set(key, { chart, at: Date.now() });
}

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`${new URL(url).host} responded ${res.status}`);
  return res.json();
}

/** `BRK.B` is `BRK-B` to Yahoo. Mirrors the same translation in `prices.ts`. */
function yahooSymbol(symbol: string) {
  return symbol.replace(/\./g, '-');
}

/**
 * Derives the headline move from the series itself rather than trusting a
 * separate field, so the number under the chart always matches the line drawn
 * above it. A chart whose percentage disagrees with its own shape is worse than
 * no chart.
 */
function summarize(points: AssetChartPoint[], baseline: number | null) {
  if (points.length === 0) return { changePct: null, low: null, high: null };
  const prices = points.map((p) => p.price);
  const first = baseline ?? prices[0];
  const last = prices[prices.length - 1];
  return {
    changePct: first > 0 ? ((last - first) / first) * 100 : null,
    low: Math.min(...prices),
    high: Math.max(...prices),
  };
}

async function fetchCryptoChart(coinId: string): Promise<AssetChart> {
  const data = await getCoinGecko(
    `https://api.coingecko.com/api/v3/coins/${encodeURIComponent(
      coinId
    )}/market_chart?vs_currency=usd&days=1`
  );

  const raw: Array<[number, number]> = Array.isArray(data?.prices) ? data.prices : [];
  const points: AssetChartPoint[] = raw
    .filter(([t, p]) => Number.isFinite(t) && Number.isFinite(p) && p > 0)
    .map(([t, price]) => ({ t, price }));

  // The rolling window has no "previous close" — the baseline is simply where
  // the asset stood 24 hours ago, which is the first point.
  const baseline = points.length > 0 ? points[0].price : null;

  return {
    window: 'rolling24h',
    windowLabel: 'Last 24 hours',
    points,
    baseline,
    ...summarize(points, baseline),
  };
}

async function fetchStockChart(symbol: string): Promise<AssetChart> {
  const data = await getJson(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      yahooSymbol(symbol)
    )}?range=1d&interval=5m`
  );

  const result = data?.chart?.result?.[0];
  const stamps: number[] = Array.isArray(result?.timestamp) ? result.timestamp : [];
  const closes: Array<number | null> = result?.indicators?.quote?.[0]?.close ?? [];

  const points: AssetChartPoint[] = [];
  for (let i = 0; i < stamps.length; i++) {
    const price = closes[i];
    // A null close is a five-minute slot with no trade, not a price of zero.
    if (typeof price === 'number' && Number.isFinite(price) && price > 0) {
      points.push({ t: stamps[i] * 1000, price });
    }
  }

  /**
   * For a session chart the baseline is the *previous* close, not the first
   * point: the overnight gap is part of the day's move, and measuring from the
   * opening print would silently hide it.
   */
  const previousClose = Number(result?.meta?.chartPreviousClose);
  const baseline = Number.isFinite(previousClose) && previousClose > 0 ? previousClose : null;

  return {
    window: 'session',
    windowLabel: 'Latest trading session',
    points,
    baseline,
    ...summarize(points, baseline),
  };
}

/**
 * Best-effort by design, exactly like `logos.ts`: a chart is an explanation, not
 * a number anyone acts on, so every failure returns a sentence instead of
 * throwing. The caller renders the sentence.
 */
export async function fetchAssetChart(input: {
  assetClass: AssetClass;
  symbol: string;
  feedId?: string | null;
  isManualPriced: boolean;
}): Promise<{ chart: AssetChart | null; note: string | null }> {
  const { assetClass, symbol, feedId, isManualPriced } = input;

  if (isManualPriced) {
    return { chart: null, note: 'This holding uses a price you set by hand, so there is no feed to chart.' };
  }
  if (assetClass !== 'crypto' && assetClass !== 'stock') {
    return { chart: null, note: 'Price history is only available for crypto and listed securities.' };
  }

  const coinId = assetClass === 'crypto' ? (feedId ?? knownCoinId(symbol)) : null;
  if (assetClass === 'crypto' && !coinId) {
    return { chart: null, note: `Couldn't work out which coin ${symbol} refers to.` };
  }

  const key = assetClass === 'crypto' ? `c:${coinId}` : `s:${symbol.toUpperCase()}`;
  const cached = readCache(key);
  if (cached) return { chart: cached, note: null };

  try {
    const chart =
      assetClass === 'crypto'
        ? await fetchCryptoChart(coinId as string)
        : await fetchStockChart(symbol);

    if (chart.points.length === 0) {
      return { chart: null, note: 'No recent trades to chart.' };
    }

    writeCache(key, chart);
    return { chart, note: null };
  } catch (error) {
    console.warn(`[chart] ${symbol} history failed:`, (error as Error).message);
    return { chart: null, note: 'The price feed did not return history just now. Try again shortly.' };
  }
}
