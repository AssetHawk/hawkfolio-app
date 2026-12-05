/**
 * Ticker → CoinGecko coin id, resolved in bulk instead of one request at a time.
 *
 * **The problem this replaces.** Resolving an unknown ticker used to cost a
 * `/search` call each, and a real portfolio has a long tail of them — a
 * diversified portfolio can easily hold a dozen or more coins outside the
 * hardcoded majors. That many requests per dashboard load against a feed that
 * tolerates about five a minute is not a rate limit you occasionally brush
 * against; it is a permanent outage.
 *
 * **The replacement.** `/coins/markets?order=market_cap_desc&per_page=250`
 * returns 250 coins per request, each with `symbol`, `id`, `market_cap_rank`
 * *and* `image`. Four requests cover the top 1000 coins in ~800 KB and ~0.5 s
 * total. In practice that one sweep resolves most tickers in a typical
 * portfolio, and the same rows hand `logos.ts` its artwork for free.
 *
 * Two things fall out of using market cap as the ordering:
 *
 * - **The clone problem solves itself.** `/search` ranks scam and wrapped
 *   look-alikes above the real asset for common tickers, which is why majors had
 *   to be hardcoded. A market-cap sweep can't: of 1000 coins there were only 27
 *   duplicate tickers, and the genuine asset is by definition the bigger one.
 * - **Depth has sharp diminishing returns.** Extending to the top 1750
 *   rescued only a couple more tickers in practice. So the sweep stops at 1000
 *   and the remainder falls through to `/search` — serialized, one per refresh
 *   at worst, and remembered afterwards.
 *
 * The sweep is cached for half a day in memory. It is never fetched on the read
 * path when a cheaper answer exists: `prices.ts` checks the hardcoded majors and
 * the persisted store first, and only sweeps if something is still unidentified.
 */

import { getCoinGecko } from './coingecko';

/** CoinGecko caps `per_page` at 250. */
const PAGE_SIZE = 250;

/** Four pages. See the note above on diminishing returns past this. */
const PAGES = 4;

/**
 * Market caps reshuffle slowly and coin ids never change, so this can be long.
 * The cost of it being stale is that a coin which entered the top 1000 today
 * falls through to `/search` — which is exactly what would happen anyway.
 */
const UNIVERSE_TTL_MS = 12 * 60 * 60 * 1000;

/** A failed sweep must not lock out retries for half a day. */
const UNIVERSE_FAILURE_TTL_MS = 5 * 60_000;

export interface UniverseEntry {
  id: string;
  logoUrl: string | null;
  rank: number;
  /** Live at the moment of the sweep. See `universeQuotes()` for the caveat. */
  price: number | null;
  change24h: number | null;
}

let universe: Map<string, UniverseEntry> | null = null;
let universeAt = 0;
let inFlight: Promise<Map<string, UniverseEntry> | null> | null = null;

function fresh(): Map<string, UniverseEntry> | null {
  if (!universe) return null;
  const ttl = universe.size > 0 ? UNIVERSE_TTL_MS : UNIVERSE_FAILURE_TTL_MS;
  return Date.now() - universeAt < ttl ? universe : null;
}

async function sweep(): Promise<Map<string, UniverseEntry> | null> {
  const bySymbol = new Map<string, UniverseEntry>();
  let pagesLoaded = 0;

  for (let page = 1; page <= PAGES; page++) {
    try {
      const rows = await getCoinGecko(
        `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=${PAGE_SIZE}&page=${page}&sparkline=false`,
      );
      if (!Array.isArray(rows)) break;
      pagesLoaded++;

      for (const row of rows) {
        const symbol = String(row?.symbol ?? '').toUpperCase();
        const id = String(row?.id ?? '');
        if (!symbol || !id) continue;
        const rank = Number(row?.market_cap_rank);
        const price = Number(row?.current_price);
        const change = Number(row?.price_change_percentage_24h);
        const entry: UniverseEntry = {
          id,
          logoUrl: typeof row?.image === 'string' && row.image ? row.image : null,
          rank: Number.isFinite(rank) ? rank : page * PAGE_SIZE,
          price: Number.isFinite(price) && price > 0 ? price : null,
          change24h: Number.isFinite(change) ? change : null,
        };
        // Pages arrive in rank order, so the first sighting of a ticker is the
        // biggest coin using it. Later ones are the look-alikes.
        const existing = bySymbol.get(symbol);
        if (!existing || entry.rank < existing.rank) bySymbol.set(symbol, entry);
      }
    } catch (error) {
      // A partial sweep is still useful — the first page alone covers the
      // majors — so keep whatever arrived rather than throwing it away.
      console.warn(`[universe] page ${page} failed:`, (error as Error).message);
      break;
    }
  }

  if (pagesLoaded === 0) return null;
  console.log(`[universe] ${bySymbol.size} tickers from ${pagesLoaded} page(s)`);
  return bySymbol;
}

/**
 * The market-cap sweep, fetched at most once per TTL and shared by every
 * concurrent caller. Returns `null` when CoinGecko gave nothing at all, which
 * the caller should read as "no worse than before", not as "no such coin".
 */
export async function getCoinUniverse(): Promise<Map<string, UniverseEntry> | null> {
  const cached = fresh();
  if (cached) return cached;
  if (inFlight) return inFlight;

  inFlight = (async () => {
    try {
      const result = await sweep();
      if (result) {
        universe = result;
        universeAt = Date.now();
      } else {
        // Remember the failure briefly so a rate-limited minute doesn't have
        // every request re-attempt four pages.
        universe = universe ?? new Map();
        universeAt = Date.now();
      }
      return result;
    } finally {
      inFlight = null;
    }
  })();

  return inFlight;
}

/** The sweep's answer for a ticker, without triggering one. */
export function universeEntry(symbol: string): UniverseEntry | undefined {
  return fresh()?.get(symbol.toUpperCase());
}

/**
 * When the current sweep was taken, or 0 if there isn't one. Lets a consumer
 * tell "same sweep I already read" from "a new one landed" without diffing a
 * thousand rows on every dashboard load.
 */
export function universeStamp(): number {
  return fresh() ? universeAt : 0;
}

/**
 * How long after a sweep everything non-essential on CoinGecko stands down.
 *
 * A minute, because the sweep's four pages and the keyless allowance (~5
 * requests) are both measured per minute — the sweep drains four fifths of a
 * minute's budget in about half a second.
 */
const QUIET_MS = 60_000;

/**
 * True when a *non-essential* CoinGecko request may go out: a sweep has landed
 * and its minute has passed.
 *
 * The tail `/search` in `prices.ts` and the logo lookup in `logos.ts` both ask
 * this, and both originally got it wrong the same way — they checked whether a
 * sweep had happened rather than *how long ago*. The dashboard refreshes far
 * more often than once a minute, so the read right after a sweep found it
 * cached, concluded the budget was free, spent the fifth request, and earned a
 * 429 that cooled the shared gate for a minute and took the batched quote call
 * down with it. Exactly the outage the sweep exists to prevent, delayed by ten
 * seconds.
 *
 * A clock also covers a sweep kicked off by a *different* concurrent read,
 * which a caller comparing stamps across its own call could not see at all.
 */
export function sweepIsQuiet(): boolean {
  const at = universeStamp();
  return at > 0 && Date.now() - at >= QUIET_MS;
}

/**
 * True when the sweep is not currently spending the budget: none in flight, and
 * either none has landed or its minute has passed.
 *
 * The difference from `sweepIsQuiet` is the case where a sweep has *never*
 * succeeded, and it is not academic — it was a live outage. `sweepIsQuiet`
 * requires `at > 0`, so a sweep that keeps failing (which is exactly what
 * happens when CoinGecko rate-limits a keyless caller) pins it to `false`
 * forever. `logos.ts` waited on that and consequently never once asked for a
 * brand mark: every crypto row on the dashboard drew a class glyph, permanently.
 *
 * "Has a sweep landed" is the wrong question for a non-essential request. The
 * right one is "is something more important using the budget right now", and a
 * sweep that never lands is not using it. Callers must still rate-limit
 * themselves — this only says the sweep is out of the way.
 */
export function sweepIsSettled(): boolean {
  if (inFlight) return false;
  return universeAt === 0 || Date.now() - universeAt >= QUIET_MS;
}

/**
 * Prices from the sweep, but only while they are actually current.
 *
 * `/coins/markets` returns `current_price` and `price_change_percentage_24h` in
 * the same rows as the ids, so a sweep has already priced the top thousand coins
 * by the time anyone asks. That matters because the sweep costs four of the
 * roughly five requests a keyless minute allows: without this, the `/simple/price`
 * call queued behind a cold sweep gets rate limited and the dashboard shows no
 * crypto prices at all on first load — which is what the logs showed.
 *
 * The sweep itself is cached for half a day, so `maxAgeMs` is the guard: after
 * that window the ids and artwork are still perfectly good but the prices are
 * stale, and the caller must go to `/simple/price` instead.
 */
export function universeQuotes(
  maxAgeMs: number,
): Map<string, { price: number; change24h: number | null }> {
  const out = new Map<string, { price: number; change24h: number | null }>();
  const current = fresh();
  if (!current || Date.now() - universeAt >= maxAgeMs) return out;
  for (const entry of current.values()) {
    if (entry.price !== null) out.set(entry.id, { price: entry.price, change24h: entry.change24h });
  }
  return out;
}

/**
 * Every logo the sweep happened to collect, as `[coinId, url]`. Artwork arrives
 * in the same rows as the ids, so `logos.ts` gets a thousand brand marks without
 * spending a request of its own.
 */
export function universeLogos(): Array<[string, string]> {
  const current = fresh();
  if (!current) return [];
  const out: Array<[string, string]> = [];
  for (const entry of current.values()) {
    if (entry.logoUrl) out.push([entry.id, entry.logoUrl]);
  }
  return out;
}
