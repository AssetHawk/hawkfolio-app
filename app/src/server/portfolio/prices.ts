/**
 * Live prices for everything the dashboard values.
 *
 * The two halves have opposite shapes and it is worth knowing why before
 * changing either.
 *
 * **Crypto is one request.** CoinGecko prices the whole portfolio in a single
 * batched `/simple/price` call, so the cost is fixed no matter how many coins
 * are held. The expensive part was never the quote — it was working out which
 * coin id each ticker meant. That now happens in bulk (`coinUniverse.ts`) and is
 * written down (`dbCoinIds`), and every CoinGecko request in the app is
 * rate-gated through `coingecko.ts`.
 *
 * **Equities are also one request**, via Nasdaq's `watchlist` route, which
 * accepts every symbol at once and reports per-symbol failures without failing
 * the batch. The previous shape — one or two requests per ticker at ~2.5 s each,
 * two at a time — took roughly seventeen seconds for a nine-symbol portfolio.
 * Same data, same feed, 3 s.
 *
 * Everything degrades rather than throwing: a failed feed serves the last known
 * price with a note, and `snapshot.ts` refuses to write history from a read that
 * a feed outage spoiled.
 */

import { getConfig } from 'modelence/server';

import { getCoinGecko, getCoinGeckoWithRetry } from './coingecko';
import { getCoinUniverse, sweepIsQuiet, universeQuotes } from './coinUniverse';
import { dbCoinIds } from './db';
import { UpstreamError, getJson } from './http';

export interface Quote {
  price: number;
  change24hPct: number | null;
}

const QUOTE_TTL_MS = 60_000;

/** Coin ids never change, so a hit is trusted for a long time. */
const ID_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * A "no such coin" verdict expires far sooner than a hit. New listings appear
 * weekly, and a negative cached for a week would hide one for a week.
 */
const NEGATIVE_ID_TTL_MS = 6 * 60 * 60 * 1000;

/** Nasdaq's instrument-class memo. Instruments don't get reclassified often. */
const CLASS_TTL_MS = 24 * 60 * 60 * 1000;

type CacheEntry<T> = { value: T; at: number };

const quoteCache = new Map<string, CacheEntry<Quote>>();
/** symbol -> CoinGecko coin id (or null when unresolvable). */
const coinIdCache = new Map<string, CacheEntry<string | null>>();

function readCache<T>(cache: Map<string, CacheEntry<T>>, key: string, ttl: number): T | undefined {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  return undefined;
}

function writeCache<T>(cache: Map<string, CacheEntry<T>>, key: string, value: T) {
  cache.set(key, { value, at: Date.now() });
}

/** Age of a cached entry, or `Infinity` when there isn't one. */
function cacheAge<T>(cache: Map<string, CacheEntry<T>>, key: string): number {
  const hit = cache.get(key);
  return hit ? Date.now() - hit.at : Infinity;
}

/* ------------------------------------------------------------------ crypto */

/**
 * Majors are hardcoded because CoinGecko's /search ranks scam/wrapped clones
 * above the real asset for common tickers. Anything not listed falls back to
 * the search endpoint.
 */
const KNOWN_COIN_IDS: Record<string, string> = {
  BTC: 'bitcoin',
  ETH: 'ethereum',
  SOL: 'solana',
  USDC: 'usd-coin',
  USDT: 'tether',
  BNB: 'binancecoin',
  XRP: 'ripple',
  ADA: 'cardano',
  DOGE: 'dogecoin',
  AVAX: 'avalanche-2',
  DOT: 'polkadot',
  MATIC: 'matic-network',
  LINK: 'chainlink',
  LTC: 'litecoin',
  ATOM: 'cosmos',
  ARB: 'arbitrum',
  OP: 'optimism',
  SUI: 'sui',
  TIA: 'celestia',
  NEAR: 'near',
  APT: 'aptos',
  STETH: 'staked-ether',
  WBTC: 'wrapped-bitcoin',
  TON: 'the-open-network',
  TRX: 'tron',
  HBAR: 'hedera-hashgraph',
  FIL: 'filecoin',
  INJ: 'injective-protocol',
  RNDR: 'render-token',
  SEI: 'sei-network',
  // Every chain with a wallet reader belongs here too, so a hand-typed row
  // prices identically to a synced one.
  XLM: 'stellar',
  XDC: 'xdce-crowd-sale',
  // CoinGecko still files XPR Network under its old name, Proton. Ticker search
  // does not find it from "XPR", which is why it was showing up unpriced.
  XPR: 'proton',
  FLR: 'flare-networks',
  // Deliberately FLR's feed. WNat mints and burns 1:1 on demand, so a WFLR is a
  // claim on a FLR; CoinGecko's separate `wrapped-flare` listing is thin enough
  // to drift ~10% off (measured 2026-08-01). `chains.ts` already maps the wallet
  // token this way — this line keeps a hand-typed WFLR row priced identically
  // instead of quietly using the worse market.
  WFLR: 'flare-networks',
  // Exchange-specific spellings, which no amount of searching will resolve:
  // CoinGecko indexes the ticker CELO, Coinbase exports the same asset as CGLD,
  // and `/search?query=CGLD` returns no exact match at all — so it gets cached
  // as a genuine "no such coin" and the holding sits unpriced forever.
  CGLD: 'celo',
  // …and every token a reader can import, for the same reason.
  DAI: 'dai',
  WETH: 'weth',
  UNI: 'uniswap',
  AAVE: 'aave',
};

/**
 * The coin id we already know for a ticker, without going to the network.
 * Separate from `resolveCoinIds` because callers that only *decorate* a row
 * (logos) must never trigger a lookup of their own.
 */
export function knownCoinId(symbol: string): string | null {
  const upper = symbol.toUpperCase();
  return KNOWN_COIN_IDS[upper] ?? readCache(coinIdCache, upper, ID_TTL_MS) ?? null;
}

/**
 * How many `/search` calls one refresh may spend on tickers the market-cap
 * sweep didn't cover.
 *
 * Capped rather than unbounded because `/search` is the expensive shape — one
 * request per ticker — and an unbounded fan-out is exactly the bug this file was
 * rewritten to remove. Anything over the cap simply waits for the next refresh;
 * since every answer is persisted, a long tail converges in a couple of loads
 * and then costs nothing forever.
 */
const MAX_SEARCHES_PER_REFRESH = 4;

/**
 * Brand marks picked up while resolving ids, keyed by coin id.
 *
 * Both sources of a resolved id — the market-cap sweep and `dbCoinIds` — carry
 * the artwork alongside it, so `logos.ts` can be handed the answer instead of
 * making a request. It matters most after a restart: every ticker resolves
 * straight from Mongo, no sweep happens, and without this the logo lookup would
 * be the only CoinGecko call left on a cold read.
 */
const logoByCoinId = new Map<string, string>();

/** Artwork learned while resolving coin ids, as `[coinId, url]`. */
export function learnedLogos(): Array<[string, string]> {
  return [...logoByCoinId];
}

function rememberInMemory(symbol: string, coinId: string | null, logoUrl?: string | null) {
  writeCache(coinIdCache, symbol, coinId);
  if (coinId && logoUrl) logoByCoinId.set(coinId, logoUrl);
}

/**
 * Writes an answer down so the next cold process doesn't have to ask again.
 * Deliberately fire-and-forget: a price read must not fail because a cache
 * write did.
 */
function persist(symbol: string, coinId: string | null, source: string, logoUrl: string | null) {
  dbCoinIds
    .upsertOne(
      { symbol },
      { $set: { symbol, coinId, logoUrl, source, checkedAt: new Date() } }
    )
    .catch((error) => console.warn('[prices] could not persist coin id:', (error as Error).message));
}

/**
 * Ticker → coin id for a whole batch, cheapest source first.
 *
 * The order is the whole point. Each step answers for as many symbols as it can
 * and hands only the remainder down, so the expensive per-ticker request at the
 * bottom is reached by almost nothing:
 *
 * 1. **Hardcoded majors** — free, and the only place a deliberate override can
 *    live (see `KNOWN_COIN_IDS` for why some entries must be hardcoded).
 * 2. **Process memory** — free.
 * 3. **`dbCoinIds`** — one Mongo query for the entire remainder. This is what
 *    makes a restart free instead of catastrophic.
 * 4. **The market-cap sweep** — four CoinGecko requests, cached twelve hours,
 *    shared by every user, resolves most of a normal portfolio at once.
 * 5. **`/search`** — one request per ticker, serialized behind the gate, capped.
 */
async function resolveCoinIds(
  symbols: string[],
  onFailure: (reason: string) => void
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  let pending: string[] = [];

  for (const symbol of new Set(symbols.map((s) => s.toUpperCase()))) {
    const hardcoded = KNOWN_COIN_IDS[symbol];
    if (hardcoded) {
      out.set(symbol, hardcoded);
      continue;
    }
    const remembered = coinIdCache.get(symbol);
    if (remembered) {
      const ttl = remembered.value === null ? NEGATIVE_ID_TTL_MS : ID_TTL_MS;
      if (Date.now() - remembered.at < ttl) {
        out.set(symbol, remembered.value);
        continue;
      }
    }
    pending.push(symbol);
  }
  if (pending.length === 0) return out;

  // --- Step 3: one query for everything still unknown.
  try {
    const rows = await dbCoinIds.fetch({ symbol: { $in: pending } });
    const stillPending: string[] = [];
    const bySymbol = new Map(rows.map((row) => [row.symbol, row]));
    for (const symbol of pending) {
      const row = bySymbol.get(symbol);
      const age = row ? Date.now() - new Date(row.checkedAt).getTime() : Infinity;
      const ttl = row?.coinId ? ID_TTL_MS : NEGATIVE_ID_TTL_MS;
      if (row && age < ttl) {
        rememberInMemory(symbol, row.coinId, row.logoUrl);
        out.set(symbol, row.coinId);
      } else {
        stillPending.push(symbol);
      }
    }
    pending = stillPending;
  } catch (error) {
    // The persistent cache is an optimisation. Losing it costs requests, not
    // correctness, so carry on to the feeds.
    console.warn('[prices] coin id store unavailable:', (error as Error).message);
  }
  if (pending.length === 0) return out;

  // --- Step 4: the market-cap sweep, one bulk answer for the whole remainder.
  try {
    const universe = await getCoinUniverse();
    if (universe) {
      const stillPending: string[] = [];
      for (const symbol of pending) {
        const entry = universe.get(symbol);
        if (entry) {
          rememberInMemory(symbol, entry.id, entry.logoUrl);
          persist(symbol, entry.id, 'universe', entry.logoUrl);
          out.set(symbol, entry.id);
        } else {
          stillPending.push(symbol);
        }
      }
      pending = stillPending;
    }
  } catch (error) {
    onFailure((error as Error).message);
  }
  if (pending.length === 0) return out;

  /*
   * A sweep spends four of the roughly five requests a keyless minute allows,
   * so the tail stands down until that minute is over — see `sweepIsQuiet()`
   * for why this is a clock and not a "did a sweep just run in this call"
   * check. These tickers are unpriced for one refresh at worst.
   */
  if (!sweepIsQuiet()) {
    console.log(`[prices] deferring ${pending.length} tail lookup(s) behind a fresh sweep`);
    // Reported as an upstream failure, because from every consumer's point of
    // view that is what it is: the price exists, we chose not to spend the
    // request. This keeps the stale-quote fallback in play and — the reason it
    // matters — keeps `snapshot.ts` from writing a partial total into history as
    // though the read had been healthy.
    onFailure('rate limit budget spent on the coin list — retrying shortly');
    return out;
  }

  // --- Step 5: the long tail, one at a time and strictly rationed.
  // Same reasoning as the deferral above for anything over the cap: those rows
  // are unpriced because of the budget, not because the ticker is bad.
  if (pending.length > MAX_SEARCHES_PER_REFRESH) {
    onFailure('too many unknown tickers for one refresh — resolving a few per load');
  }
  for (const symbol of pending.slice(0, MAX_SEARCHES_PER_REFRESH)) {
    try {
      const data = await getCoinGecko(
        `https://api.coingecko.com/api/v3/search?query=${encodeURIComponent(symbol)}`
      );
      const coins: Array<{
        id: string;
        symbol: string;
        market_cap_rank: number | null;
        large?: string;
      }> = Array.isArray(data?.coins) ? data.coins : [];

      // Exact ticker matches only, biggest first. Falling back to `coins[0]`
      // would price a holding off whatever fuzzy name match happened to rank
      // first, which is worse than showing it unpriced.
      const exact = coins
        .filter((c) => c.symbol?.toUpperCase() === symbol)
        .sort((a, b) => (a.market_cap_rank ?? 1e9) - (b.market_cap_rank ?? 1e9));

      // `/search` rows carry the artwork too, so the tail resolves its logo in
      // the same request instead of costing a second one later.
      const resolved = exact[0]?.id ?? null;
      const logoUrl = exact[0]?.large ?? null;
      rememberInMemory(symbol, resolved, logoUrl);
      persist(symbol, resolved, 'search', logoUrl);
      out.set(symbol, resolved);
    } catch (error) {
      const message = (error as Error).message;
      console.warn(`[prices] coin id lookup failed for ${symbol}:`, message);
      onFailure(message);
      // Don't record a negative here — the feed failed, the ticker didn't.
      // Stop the loop too: if one call was rate limited the next three will be.
      break;
    }
  }

  return out;
}

export interface CryptoQuoteResult {
  quotes: Map<string, Quote>;
  /**
   * Every coin id this call worked out, keyed by `cryptoQuoteKey`. Resolving a
   * hand-typed ticker to a coin id costs a `/search` round trip, so throwing
   * the answer away would force anything else that needs an id (logos) to pay
   * for it again.
   */
  coinIds: Map<string, string>;
  /**
   * Set when CoinGecko itself failed (rate limit, outage, timeout) rather than
   * the ticker being unknown. The difference matters: one is the user's typo,
   * the other is ours to explain.
   */
  upstreamError: string | null;
}

export interface CryptoAssetRef {
  symbol: string;
  /**
   * A known CoinGecko coin id. Wallet-derived rows carry one because the mint
   * address identifies the asset exactly — far better than searching a ticker,
   * which happily returns a clone token.
   */
  feedId?: string | null;
}

/**
 * Cache/lookup key for a crypto asset. Two rows with the same ticker but
 * different coin ids are genuinely different assets, so the id wins when known.
 */
export function cryptoQuoteKey(asset: CryptoAssetRef): string {
  return asset.feedId ? `id:${asset.feedId}` : `sym:${asset.symbol.toUpperCase()}`;
}

/**
 * Resolves USD quotes for crypto assets via
 * `/simple/price?ids=…&vs_currencies=usd&include_24hr_change=true`.
 *
 * Assets with a known coin id are used directly; the rest map ticker -> id
 * (hardcoded majors, then `/search`). Everything is priced in one batched
 * request. Results are keyed by `cryptoQuoteKey`.
 */
export async function fetchCryptoQuotes(assets: CryptoAssetRef[]): Promise<CryptoQuoteResult> {
  const out = new Map<string, Quote>();
  const coinIds = new Map<string, string>();

  const wanted = new Map<string, CryptoAssetRef>();
  for (const asset of assets) {
    const normalized: CryptoAssetRef = {
      symbol: asset.symbol.toUpperCase(),
      feedId: asset.feedId || null,
    };
    wanted.set(cryptoQuoteKey(normalized), normalized);
  }
  if (wanted.size === 0) return { quotes: out, coinIds, upstreamError: null };

  // Seed from what's already known, because a row whose *quote* is cached
  // never reaches the resolve pass below and would otherwise report no id.
  for (const [key, asset] of wanted) {
    const id = asset.feedId ?? knownCoinId(asset.symbol);
    if (id) coinIds.set(key, id);
  }

  let upstreamError: string | null = null;
  const noteFailure = (reason: string) => {
    upstreamError ??= reason;
  };

  const uncached: Array<[string, CryptoAssetRef]> = [];
  for (const [key, asset] of wanted) {
    const cached = readCache(quoteCache, `crypto:${key}`, QUOTE_TTL_MS);
    if (cached) out.set(key, cached);
    else uncached.push([key, asset]);
  }

  // One bulk resolution for every ticker without an id, rather than a request
  // each. See `resolveCoinIds` — the fan-out this replaces was rate-limiting
  // the app into a permanent crypto outage.
  const idBySymbol = await resolveCoinIds(
    uncached.filter(([, asset]) => !asset.feedId).map(([, asset]) => asset.symbol),
    noteFailure
  );

  const resolved: Array<{ key: string; coinId: string }> = [];
  for (const [key, asset] of uncached) {
    const coinId = asset.feedId ?? idBySymbol.get(asset.symbol) ?? null;
    if (coinId) resolved.push({ key, coinId });
  }
  for (const { key, coinId } of resolved) coinIds.set(key, coinId);

  // If a sweep just ran it already priced the top thousand coins, and spending a
  // fifth request in the same keyless minute is exactly what got the batched
  // quote call rate limited. Take those prices instead.
  const swept = universeQuotes(QUOTE_TTL_MS);
  const needsFetch: Array<{ key: string; coinId: string }> = [];
  for (const entry of resolved) {
    const hit = swept.get(entry.coinId);
    if (hit) {
      const quote: Quote = { price: hit.price, change24hPct: hit.change24h };
      writeCache(quoteCache, `crypto:${entry.key}`, quote);
      out.set(entry.key, quote);
    } else {
      needsFetch.push(entry);
    }
  }

  if (needsFetch.length > 0) {
    try {
      const ids = [...new Set(needsFetch.map((n) => n.coinId))].join(',');
      // The one request the dashboard genuinely cannot do without, so this is
      // the only CoinGecko call that gets a retry.
      const data = await getCoinGeckoWithRetry(
        `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(ids)}&vs_currencies=usd&include_24hr_change=true`
      );

      for (const { key, coinId } of needsFetch) {
        const row = data?.[coinId];
        const price = typeof row?.usd === 'number' ? row.usd : null;
        if (price === null) continue;
        const quote: Quote = {
          price,
          change24hPct: typeof row?.usd_24h_change === 'number' ? row.usd_24h_change : null,
        };
        writeCache(quoteCache, `crypto:${key}`, quote);
        out.set(key, quote);
      }
    } catch (error) {
      const message = (error as Error).message;
      console.error('[prices] crypto quote fetch failed:', message);
      noteFailure(message);
    }
  }

  // A stale price beats a blank row: if upstream let us down, fall back to the
  // last known quote regardless of age rather than dropping the holding out of
  // the totals entirely.
  if (upstreamError) {
    for (const key of wanted.keys()) {
      if (out.has(key)) continue;
      const stale = readCache(quoteCache, `crypto:${key}`, Infinity);
      if (stale) out.set(key, stale);
    }
  }

  return { quotes: out, coinIds, upstreamError };
}

/* ------------------------------------------------------------------ stocks */

export interface StockQuoteResult {
  quotes: Map<string, Quote>;
  /**
   * Why a requested symbol has no quote, keyed by symbol. A bad ticker and a
   * dead feed need different words in the UI: one is the user's to fix, the
   * other resolves itself. Never collapse them into "unpriced".
   */
  unresolved: Map<string, string>;
}

/**
 * Yahoo is the only stock feed still quoted one symbol at a time, and **it
 * throttles by IP without mercy** — roughly a dozen requests in a burst earned a
 * 429 that was still in force twenty minutes later, on any user-agent (measured
 * from this host, not assumed). It is now only reached for symbols Nasdaq's
 * batch didn't carry, which for a US portfolio is none, so this ceiling almost
 * never binds. It stays low anyway.
 */
const STOCK_CONCURRENCY = 2;

/**
 * Equity quotes are cached far longer than crypto's 60s. Every extra second of
 * TTL is a request not made, and that is the whole defence against the rate
 * limits above; a portfolio tracker does not need second-by-second equities.
 */
const STOCK_TTL_MS = 5 * 60_000;

/**
 * Past the TTL, a cached quote is still *served* — the refresh happens behind
 * the response instead of in front of it.
 *
 * This is what makes the dashboard feel instant. The stock leg costs ~3 s of
 * upstream time; with the dashboard refetching every 90 s, roughly one load in
 * three used to pay it in full. Now the first load pays and no later one does,
 * and an equity price a few minutes old is not a number anyone would act on
 * differently. Beyond this window the read blocks again rather than quietly
 * showing something genuinely out of date.
 */
const STOCK_SERVE_STALE_MS = 20 * 60_000;

/**
 * A ticker that no feed recognises is almost always a typo, and it costs three
 * upstream requests to find that out. Remember the verdict so the same dud
 * doesn't re-run the whole chain on every page load — but expire it, because
 * new listings do appear.
 */
const UNKNOWN_SYMBOL_TTL_MS = 6 * 60 * 60 * 1000;
const unknownSymbolCache = new Map<string, CacheEntry<true>>();

/**
 * Once Yahoo says 429 it stays angry for a long time, so hammering it makes
 * things worse and slows every page load with doomed requests. Back off
 * wholesale and lean on Nasdaq (and stale prices) meanwhile.
 */
const YAHOO_COOLDOWN_MS = 15 * 60_000;
let yahooCooldownUntil = 0;

/** Nasdaq's edge drops requests that arrive without a browser-ish UA. */
const NASDAQ_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

/**
 * Nasdaq's batch route insists on being told each symbol's instrument type, and
 * rejects the entry outright if told wrong. Rather than probe, the request asks
 * for *both* types of anything it hasn't seen before — measured: the correct one
 * returns a row and the other is reported as a soft per-symbol error, in the
 * same response. Which one won is then remembered, so a settled portfolio sends
 * one entry per symbol instead of two.
 */
type NasdaqClass = 'stocks' | 'etf';
const NASDAQ_CLASSES: NasdaqClass[] = ['stocks', 'etf'];
const nasdaqClassCache = new Map<string, CacheEntry<NasdaqClass>>();

/**
 * Cap on entries per batch request. A URL of ~400 characters carried 18 entries
 * comfortably; this leaves plenty of headroom under any edge's limit while
 * still covering a 25-symbol portfolio in one round trip.
 */
const NASDAQ_BATCH_SIZE = 50;

/**
 * Class shares are written `BRK.B` by Twelve Data and Nasdaq, but `BRK-B` by
 * Yahoo. Store whatever the user typed; translate at the boundary of each feed.
 */
function yahooSymbol(symbol: string) {
  return symbol.replace(/\./g, '-');
}

function twelveDataSymbol(symbol: string) {
  return symbol.replace(/-/g, '.');
}

/** Nasdaq speaks the same dotted form the user types, so this is identity. */
function nasdaqSymbol(symbol: string) {
  return symbol.replace(/-/g, '.');
}

/** `"$1,234.56"` -> 1234.56, `"-0.44%"` -> -0.44. Nasdaq formats for humans. */
function parseFormattedNumber(raw: unknown): number {
  if (typeof raw !== 'string') return Number(raw);
  return Number(raw.replace(/[$,%\s]/g, ''));
}

/**
 * What a feed concluded about one symbol. `unknown` means the feed answered
 * normally and the ticker simply isn't listed — very different from the feed
 * being unreachable, which throws instead.
 */
type FeedOutcome = { kind: 'quote'; quote: Quote } | { kind: 'unknown' };

/**
 * **The whole equity portfolio in one request**, from Nasdaq's public watchlist
 * route — keyless, and covers ETFs as well as ordinary equities, which is what
 * makes stock pricing work out of the box with no API key at all.
 *
 * This replaced a per-symbol loop that was the single slowest thing in the app.
 * Measured on this host: Nasdaq's single-quote route takes ~2.5 s per call and
 * needs a second call whenever the instrument type guess is wrong, so nine
 * symbols at two-at-a-time came to roughly seventeen seconds. The batch route
 * returned the same nine quotes in 3.3 s.
 *
 * Three behaviours were verified before relying on it, because the failure modes
 * are what matter:
 *
 * - **Partial success is real.** A bogus ticker among good ones is listed in
 *   `status.bCodeMessage` and simply omitted from `data`; the rest still come
 *   back with `rCode: 200`. One typo cannot take down the portfolio.
 * - **A wrong instrument type is a soft error, not a hard one**, which is what
 *   makes asking for both types of an unknown symbol safe.
 * - **The payload is formatted for display** (`"$1,234.56"`, `"-0.44%"`), so the
 *   numbers need unpicking rather than casting.
 *
 * Throws `UpstreamError` on transport failure, so the caller can tell a dead
 * feed from a dud ticker. Symbols absent from the returned map were not
 * recognised; nothing here says whether another feed might know them.
 */
async function fetchNasdaqQuotes(symbols: string[]): Promise<Map<string, Quote>> {
  const out = new Map<string, Quote>();
  if (symbols.length === 0) return out;

  // Nasdaq echoes back its own dotted spelling, so keep a way home.
  const bySpelling = new Map(symbols.map((s) => [nasdaqSymbol(s), s]));

  const entries: string[] = [];
  for (const symbol of symbols) {
    const remembered = readCache(nasdaqClassCache, symbol, CLASS_TTL_MS);
    for (const assetClass of remembered ? [remembered] : NASDAQ_CLASSES) {
      entries.push(`${nasdaqSymbol(symbol)}|${assetClass}`);
    }
  }

  for (let i = 0; i < entries.length; i += NASDAQ_BATCH_SIZE) {
    const query = entries
      .slice(i, i + NASDAQ_BATCH_SIZE)
      .map((entry) => `symbol=${encodeURIComponent(entry)}`)
      .join('&');

    const data = await getJson(`https://api.nasdaq.com/api/quote/watchlist?${query}`, {
      'user-agent': NASDAQ_UA,
    });

    for (const row of Array.isArray(data?.data) ? data.data : []) {
      const symbol = bySpelling.get(String(row?.symbol ?? '').toUpperCase());
      if (!symbol) continue;

      const price = parseFormattedNumber(row?.lastSalePrice);
      if (!Number.isFinite(price) || price <= 0) continue;

      const assetClass = String(row?.assetClass ?? '').toLowerCase();
      if (assetClass === 'stocks' || assetClass === 'etf') {
        writeCache(nasdaqClassCache, symbol, assetClass);
      }

      const changePct = parseFormattedNumber(row?.percentageChange);
      out.set(symbol, {
        price,
        change24hPct: Number.isFinite(changePct) ? changePct : null,
      });
    }
  }

  // A remembered class can go stale if an instrument is reclassified or
  // delisted. Drop the memo for anything that didn't answer, so the next
  // attempt reconsiders both types instead of failing forever.
  for (const symbol of symbols) {
    if (!out.has(symbol)) nasdaqClassCache.delete(symbol);
  }

  return out;
}

/**
 * One quote from Yahoo's chart endpoint — also keyless and also ETF-capable,
 * kept as the fallback for anything Nasdaq doesn't carry (Nasdaq's route is
 * US-listed only, Yahoo's universe is far wider).
 *
 * `range=1d` matters: `chartPreviousClose` is the close of the session before
 * the chart window, so at 1d it is genuinely yesterday's close and the change
 * is a real day-over-day move. At any wider range it silently becomes the close
 * from N days ago and the percentage turns into nonsense.
 *
 * Throws `UpstreamError`; a 404 here means Yahoo has never heard of the ticker.
 */
async function fetchYahooQuote(symbol: string): Promise<FeedOutcome> {
  const data = await getJson(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol(symbol))}?interval=1d&range=1d`
  );

  const meta = data?.chart?.result?.[0]?.meta;
  const price = Number(meta?.regularMarketPrice);
  if (!Number.isFinite(price) || price <= 0) return { kind: 'unknown' };

  const previousClose = Number(meta?.chartPreviousClose);
  const change24hPct =
    Number.isFinite(previousClose) && previousClose > 0
      ? ((price - previousClose) / previousClose) * 100
      : null;

  return { kind: 'quote', quote: { price, change24hPct } };
}

/** Runs `task` over `items` with a fixed ceiling on in-flight requests. */
async function mapPool<T>(items: T[], limit: number, task: (item: T) => Promise<void>) {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      await task(items[cursor++]);
    }
  });
  await Promise.all(workers);
}

/**
 * Equities and ETFs.
 *
 * **Pricing is keyless by default**, so stocks and ETFs work out of the box
 * exactly like crypto does. Three feeds, tried in order, each one covering the
 * previous one's known weakness:
 *
 * 1. **Twelve Data** — only when a key is configured, but then it goes first:
 *    it's the one feed under a contract, and it answers for the whole portfolio
 *    in a single request.
 * 2. **Nasdaq** — the keyless workhorse, and also a single request for the whole
 *    portfolio (see `fetchNasdaqQuotes`). US-listed only, but it took a burst
 *    that got this host banned from Yahoo without so much as slowing down.
 * 3. **Yahoo** — widest universe, so it catches anything Nasdaq doesn't list,
 *    but it is undocumented, quotes one symbol per request, and throttles hard
 *    enough by IP that it can only be trusted as a last resort behind a cooldown.
 *
 * Anything still unpriced after all three gets a *reason*, not a shrug: the
 * wording distinguishes a ticker the user should fix from a feed that will come
 * back on its own.
 *
 * This is only the triage half. Deciding what to fetch is separate from
 * fetching it (`loadStockQuotes`) so that a stale-but-serviceable quote can go
 * out with the response while its refresh runs behind it.
 */
export async function fetchStockQuotes(symbols: string[]): Promise<StockQuoteResult> {
  const quotes = new Map<string, Quote>();
  const unresolved = new Map<string, string>();
  const wanted = [...new Set(symbols.map((s) => s.toUpperCase()))];
  if (wanted.length === 0) return { quotes, unresolved };

  const pending: string[] = [];
  /** Served from cache now, refreshed behind the response. */
  const revalidate: string[] = [];

  for (const symbol of wanted) {
    const key = `stock:${symbol}`;
    const age = cacheAge(quoteCache, key);
    if (age < STOCK_SERVE_STALE_MS) {
      quotes.set(symbol, quoteCache.get(key)!.value);
      if (age >= STOCK_TTL_MS) revalidate.push(symbol);
    } else if (readCache(unknownSymbolCache, symbol, UNKNOWN_SYMBOL_TTL_MS)) {
      unresolved.set(symbol, unknownSymbolNote(symbol));
    } else {
      pending.push(symbol);
    }
  }

  if (pending.length > 0) {
    // Something has to be fetched anyway, so fold the stale ones into the same
    // batch — Nasdaq prices them in the request already being made, for free.
    const result = await loadStockQuotes([...pending, ...revalidate]);
    for (const [symbol, quote] of result.quotes) quotes.set(symbol, quote);
    for (const [symbol, note] of result.unresolved) {
      if (!quotes.has(symbol)) unresolved.set(symbol, note);
    }
  } else if (revalidate.length > 0) {
    // Nothing is blocking, so the refresh owed happens off the response.
    startBackgroundRefresh(revalidate);
  }

  return { quotes, unresolved };
}

/**
 * Actually goes to the feeds, for symbols triage decided are worth fetching.
 * Never consults the fresh-quote cache — being called at all means the caller
 * already decided a cached answer won't do.
 */
async function loadStockQuotes(pending: string[]): Promise<StockQuoteResult> {
  const quotes = new Map<string, Quote>();
  const unresolved = new Map<string, string>();
  if (pending.length === 0) return { quotes, unresolved };

  const apiKey = String(getConfig('portfolio.twelveDataApiKey') ?? '').trim();
  if (apiKey) {
    try {
      const query = pending.map(twelveDataSymbol).join(',');
      const data = await getJson(
        `https://api.twelvedata.com/quote?symbol=${encodeURIComponent(query)}&apikey=${encodeURIComponent(apiKey)}`
      );

      // Single symbol -> flat object; multiple -> keyed by symbol.
      const rows: Record<string, any> =
        pending.length === 1 ? { [twelveDataSymbol(pending[0])]: data } : (data ?? {});

      for (const symbol of pending) {
        const row = rows[twelveDataSymbol(symbol)];
        const price = Number(row?.close ?? row?.price);
        if (!Number.isFinite(price) || price <= 0) continue;
        const changePct = Number(row?.percent_change);
        const quote: Quote = {
          price,
          change24hPct: Number.isFinite(changePct) ? changePct : null,
        };
        writeCache(quoteCache, `stock:${symbol}`, quote);
        quotes.set(symbol, quote);
      }
    } catch (error) {
      // Not fatal, and deliberately not surfaced: the keyless feeds are about to
      // cover these anyway, so a Twelve Data hiccup should be invisible.
      console.error('[prices] Twelve Data quote fetch failed:', (error as Error).message);
    }
  }

  // Symbols whose *feeds* failed, as opposed to symbols that don't exist. Only
  // these earn a stale price at the end.
  const staleCandidates: string[] = [];

  // --- Nasdaq: the keyless workhorse, and now a single request for all of them.
  let nasdaqFailed = false;
  const stillMissing = pending.filter((symbol) => !quotes.has(symbol));
  try {
    for (const [symbol, quote] of await fetchNasdaqQuotes(stillMissing)) {
      writeCache(quoteCache, `stock:${symbol}`, quote);
      quotes.set(symbol, quote);
    }
  } catch (error) {
    nasdaqFailed = true;
    console.error('[prices] nasdaq batch quote failed:', (error as Error).message);
  }

  // --- Yahoo: per symbol, and only for what Nasdaq didn't carry. Nasdaq is
  // US-listed only, so this is the path a foreign listing takes; for an ordinary
  // portfolio the list below is empty and Yahoo is never touched at all.
  await mapPool(
    pending.filter((symbol) => !quotes.has(symbol)),
    STOCK_CONCURRENCY,
    async (symbol) => {
      let feedFailed = nasdaqFailed;
      let outcome: FeedOutcome | null = null;

      // The cooldown is re-checked per symbol rather than once up front, because
      // the first request of a batch can be the one that trips the limit and the
      // rest must not pile on behind it.
      let yahooAnswered = false;
      if (Date.now() >= yahooCooldownUntil) {
        try {
          const fallback = await fetchYahooQuote(symbol);
          yahooAnswered = true;
          if (fallback.kind === 'quote') outcome = fallback;
        } catch (error) {
          const status = error instanceof UpstreamError ? error.status : 0;
          if (status === 429) {
            yahooCooldownUntil = Date.now() + YAHOO_COOLDOWN_MS;
            feedFailed = true;
          } else if (status === 404) {
            // A 404 is Yahoo agreeing the ticker doesn't exist, which confirms
            // Nasdaq rather than contradicting it — an answer, not a failure.
            yahooAnswered = true;
          } else {
            feedFailed = true;
          }
          console.error(`[prices] yahoo quote failed for ${symbol}:`, (error as Error).message);
        }
      }

      if (outcome?.kind === 'quote') {
        writeCache(quoteCache, `stock:${symbol}`, outcome.quote);
        quotes.set(symbol, outcome.quote);
        return;
      }

      // "Not found" is only trustworthy once *every* feed has had its say.
      // Nasdaq lists US instruments only, so a Nasdaq miss while Yahoo is in
      // cooldown says nothing about a foreign listing — defer rather than
      // accuse the user of a typo on the strength of half the evidence.
      if (feedFailed || !yahooAnswered) {
        unresolved.set(symbol, 'Price feed unavailable — this usually clears on its own');
        staleCandidates.push(symbol);
        return;
      }

      // Every feed answered, and none of them has this listing. That's the
      // user's to fix, so say so plainly instead of blaming the weather.
      writeCache(unknownSymbolCache, symbol, true);
      unresolved.set(symbol, unknownSymbolNote(symbol));
    }
  );

  // A stale price beats a blank row, same as crypto — but only after a feed
  // *failure*. A ticker nothing recognises is wrong, and quietly serving its
  // last known price would hide that.
  for (const symbol of staleCandidates) {
    const stale = readCache(quoteCache, `stock:${symbol}`, Infinity);
    if (stale) {
      quotes.set(symbol, stale);
      unresolved.delete(symbol);
    }
  }

  return { quotes, unresolved };
}

/** Symbols currently being refreshed off the response path. */
const refreshing = new Set<string>();

/**
 * Warms the cache for symbols that were served stale, without anyone waiting.
 *
 * Goes straight to `loadStockQuotes` rather than back through triage — triage
 * would look at the same stale entry, decide it is servable, and schedule
 * another background refresh, forever. The `refreshing` guard is what stops a
 * dashboard polling every 90 seconds from stacking up refreshes of one ticker.
 */
function startBackgroundRefresh(symbols: string[]) {
  const todo = symbols.filter((symbol) => !refreshing.has(symbol));
  if (todo.length === 0) return;
  for (const symbol of todo) refreshing.add(symbol);

  void loadStockQuotes(todo)
    .catch((error) => console.warn('[prices] background refresh failed:', (error as Error).message))
    .finally(() => {
      for (const symbol of todo) refreshing.delete(symbol);
    });
}

function unknownSymbolNote(symbol: string) {
  return `No listing found for ${symbol} — check the ticker`;
}
