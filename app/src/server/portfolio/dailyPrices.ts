/**
 * Historical fair market value — what an asset closed at on a given day.
 *
 * Every other price in this app is a *quote*: what something is worth right
 * now, refreshed constantly, and wrong only briefly if a feed hiccups. This
 * file answers the opposite question — what was one FLR worth on 14 March 2023
 * — and that number behaves completely differently. It never changes, it is
 * needed for thousands of past dates at once, and once it lands in a cost
 * basis it stops being a display value and starts being an input to arithmetic
 * the user may rely on. So it gets its own store, its own source, and its own
 * honesty about precision.
 *
 * ## Why Yahoo and not CoinGecko
 *
 * CoinGecko is already wired up (`coingecko.ts`) and would be the obvious
 * choice, but its keyless tier caps historical range at the last 365 days —
 * a long reward history reaches back years, so most of the claims
 * would come back unpriced. Yahoo's chart endpoint returns the *entire* daily
 * series in one keyless request (`FLR-USD` reports `firstTradeDate` of
 * 2023-01-10, the day Flare launched, which is exactly where the ledger
 * begins). Binance is geo-blocked from this host and CryptoCompare now
 * requires a key, so this was the one free source that covers the range.
 *
 * ## Daily close is an approximation, and it says so
 *
 * A reward received at 14:32 UTC is valued here at that day's close, not at
 * 14:32. For a volatile asset those differ, sometimes by several percent. The
 * user chose this deliberately over a paid tick-level feed, and the trade is
 * only acceptable because it is *disclosed*: `FMV_METHOD_NOTE` travels with
 * the number to every surface that shows it, and every claim row carries the
 * date the price came from so it can be checked.
 *
 * ## What is deliberately left unpriced
 *
 * Only assets in the verified token registry with a known feed get a value.
 * An unverified token's symbol is attacker-chosen (see `sanitizeSymbol`), so
 * pricing one by ticker would let anyone airdrop themselves a fake valuation.
 * rFLR and the small Flare-native tokens are genuine but have no feed we trust
 * — they show an amount and an explicit "no price" flag rather than a guess. A
 * missing value is a fact the user can act on; an invented one is not.
 */

import { getJson } from './http';
import { dbDailyPrices } from './db';

/**
 * The note that must accompany any figure derived from this file. Exported so
 * the claims view, and later the exports, cannot show an FMV without it.
 */
export const FMV_METHOD_NOTE =
  'Values use the daily closing price in USD for the day the asset was ' +
  'received, not the price at the exact minute. Treat them as approximate.';

/**
 * Feed ids we can resolve to a daily series, keyed by the CoinGecko id the
 * token registry already stores. Anything absent is unpriced, on purpose —
 * this map is an allowlist, not a lookup table to be filled in by guessing.
 */
const YAHOO_SYMBOLS: Record<string, string> = {
  'flare-networks': 'FLR-USD',
  ripple: 'XRP-USD',
  tether: 'USDT-USD',
  'usd-coin': 'USDC-USD',
  bitcoin: 'BTC-USD',
  ethereum: 'ETH-USD',
  solana: 'SOL-USD',
  stellar: 'XLM-USD',
  'hedera-hashgraph': 'HBAR-USD',
  /*
   * Deliberately *not* here: `proton` (XPR) and `dogecoin`, despite both being
   * held and both having a good Yahoo series (`XPR-USD` from 2020-04-06,
   * `DOGE-USD` from 2017-11-08). Nothing can ask for them. The only route into
   * this map is `feedFor(chain, address)`, which resolves Ethereum, Flare and
   * XRPL assets — and XPR Network keeps no ledger in this app, so no event ever
   * carries a `proton` feed to look up. Adding them would be filling the
   * allowlist in by guessing, which is the one thing the note above forbids.
   *
   * If XPR ever gains a ledger (`ledgerEntries` currently holds only `xrp` and
   * `flare` rows), add `proton: 'XPR-USD'` here *and* a `chain === 'xpr'` branch
   * to `feedFor` — the entry alone is inert.
   */
};

/** Is there a historical series for this asset at all? */
export function hasDailyFeed(coinId: string | null | undefined): boolean {
  return Boolean(coinId && YAHOO_SYMBOLS[coinId]);
}

/** `YYYY-MM-DD` in UTC. The calendar day a close belongs to. */
export function utcDay(when: Date | string | number): string {
  const date = when instanceof Date ? when : new Date(when);
  return date.toISOString().slice(0, 10);
}

/**
 * A series is considered current if it reaches yesterday. Today's close does
 * not exist yet, so demanding it would refetch on every single call.
 */
function yesterday(): string {
  return utcDay(Date.now() - 24 * 60 * 60 * 1000);
}

/** Coalesces concurrent refreshes of the same feed into one request. */
const refreshing = new Map<string, Promise<void>>();

/**
 * How long to trust "this feed is up to date" without re-asking the database.
 * The check itself is one indexed read, so this is only about avoiding a
 * pointless round trip per claims page load.
 */
const RECHECK_MS = 60 * 60 * 1000;
const checkedAt = new Map<string, number>();

/** Feeds that just failed, so one dead upstream doesn't get hammered. */
const COOLDOWN_MS = 10 * 60 * 1000;
const failedAt = new Map<string, number>();

interface YahooDay {
  date: string;
  close: number;
}

/**
 * The full daily series for one symbol.
 *
 * `period1=0` asks for everything Yahoo has; it clamps to the asset's first
 * trading day by itself. `includeAdjustedClose` is off because these are spot
 * crypto pairs with no splits or dividends to adjust for.
 */
async function fetchYahooHistory(yahooSymbol: string): Promise<YahooDay[]> {
  const data = await getJson(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      yahooSymbol
    )}?interval=1d&period1=0&period2=${Math.floor(Date.now() / 1000)}`,
    // Yahoo answers a bare programmatic request inconsistently; a browser-ish
    // agent is the difference between a series and an empty body.
    { 'user-agent': 'Mozilla/5.0 (compatible; Hawkfolio/1.0)' },
    20_000
  );

  const result = data?.chart?.result?.[0];
  const stamps: number[] = Array.isArray(result?.timestamp) ? result.timestamp : [];
  const closes: Array<number | null> = result?.indicators?.quote?.[0]?.close ?? [];

  const out: YahooDay[] = [];
  for (let i = 0; i < stamps.length; i++) {
    const close = closes[i];
    // A null close is a day the feed has no print for. Skipped rather than
    // carried forward: a gap the caller can see beats a fabricated flat line.
    if (typeof close === 'number' && Number.isFinite(close) && close > 0) {
      out.push({ date: utcDay(stamps[i] * 1000), close });
    }
  }
  return out;
}

/**
 * Make sure the stored series for `coinId` reaches yesterday.
 *
 * Writes only the days we are missing. The first run for FLR inserts ~1,100
 * rows; every run after that inserts one. Past closes are never rewritten —
 * they cannot have changed, and leaving them alone means a later feed change
 * can't silently restate a cost basis the user has already seen.
 */
async function refreshFeed(coinId: string): Promise<void> {
  const symbol = YAHOO_SYMBOLS[coinId];
  if (!symbol) return;

  const lastFail = failedAt.get(coinId) ?? 0;
  if (Date.now() - lastFail < COOLDOWN_MS) return;
  if (Date.now() - (checkedAt.get(coinId) ?? 0) < RECHECK_MS) return;

  const newest = await dbDailyPrices.fetch({ feed: coinId }, { sort: { date: -1 }, limit: 1 });
  checkedAt.set(coinId, Date.now());
  if (newest[0] && newest[0].date >= yesterday()) return;

  try {
    const series = await fetchYahooHistory(symbol);
    if (series.length === 0) throw new Error('empty series');

    const known = new Set(
      (await dbDailyPrices.fetch({ feed: coinId }, { limit: 20_000 })).map((row) => row.date)
    );
    const missing = series.filter((day) => !known.has(day.date));
    if (missing.length === 0) return;

    const fetchedAt = new Date();
    await dbDailyPrices.insertMany(
      missing.map((day) => ({
        feed: coinId,
        date: day.date,
        close: day.close,
        source: `yahoo:${symbol}`,
        fetchedAt,
      }))
    );
    console.log(`[dailyPrices] ${coinId}: +${missing.length} days (through ${series[series.length - 1].date})`);
  } catch (error) {
    failedAt.set(coinId, Date.now());
    // Never thrown onward. A claims page that renders with amounts and a
    // "price unavailable" flag is useful; one that 500s because Yahoo blinked
    // is not. The gap is visible in the UI either way.
    console.warn(`[dailyPrices] ${coinId} history failed:`, (error as Error).message);
  }
}

async function refreshOnce(coinId: string): Promise<void> {
  const existing = refreshing.get(coinId);
  if (existing) return existing;
  const run = refreshFeed(coinId).finally(() => refreshing.delete(coinId));
  refreshing.set(coinId, run);
  return run;
}

/**
 * Closing prices for a set of assets, as `feed -> day -> close`.
 *
 * One database read per feed and at most one upstream request per feed per
 * hour, no matter how many rows are being valued — the caller looks every
 * timestamp up against the returned map in memory.
 */
export async function loadDailyCloses(
  coinIds: Iterable<string>
): Promise<Map<string, Map<string, number>>> {
  const feeds = [...new Set([...coinIds].filter((id) => YAHOO_SYMBOLS[id]))];
  const out = new Map<string, Map<string, number>>();
  if (feeds.length === 0) return out;

  await Promise.all(feeds.map(refreshOnce));

  await Promise.all(
    feeds.map(async (feed) => {
      const rows = await dbDailyPrices.fetch({ feed }, { limit: 20_000 });
      const byDay = new Map<string, number>();
      for (const row of rows) byDay.set(row.date, row.close);
      out.set(feed, byDay);
    })
  );

  return out;
}

/**
 * The most recent close in a series, or `null`.
 *
 * Used where a *current* value is wanted but consistency with the historical
 * figures matters more than being minute-fresh — unrealized gain, for one,
 * where marking today's value with a live quote while the basis came from a
 * daily close would make the difference between the two partly an artefact of
 * mixing two price sources.
 */
export function latestClose(
  closes: Map<string, Map<string, number>>,
  coinId: string | null | undefined
): { price: number; date: string } | null {
  if (!coinId) return null;
  const series = closes.get(coinId);
  if (!series) return null;

  let best: { price: number; date: string } | null = null;
  for (const [date, price] of series) {
    if (!best || date > best.date) best = { price, date };
  }
  return best;
}

/**
 * The close for one asset on one day, or `null`.
 *
 * Falls back to the **previous** day, up to three days back, and never to a
 * later one. Feeds occasionally miss a day; borrowing the last known close is
 * a defensible stand-in, while borrowing a *future* close would value a
 * receipt using information that did not exist yet — which is exactly the
 * error that makes a basis figure indefensible.
 */
export function closeOn(
  closes: Map<string, Map<string, number>>,
  coinId: string | null | undefined,
  day: string
): { price: number; date: string } | null {
  if (!coinId) return null;
  const series = closes.get(coinId);
  if (!series) return null;

  const at = new Date(`${day}T00:00:00Z`).getTime();
  for (let back = 0; back <= 3; back++) {
    const date = utcDay(at - back * 24 * 60 * 60 * 1000);
    const price = series.get(date);
    if (typeof price === 'number') return { price, date };
  }
  return null;
}
