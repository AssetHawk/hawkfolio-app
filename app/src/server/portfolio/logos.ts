/**
 * Brand marks for holdings — the little logo that sits next to a ticker.
 *
 * Kept out of `prices.ts` on purpose: a price is load-bearing (it moves net
 * worth) while a logo is decoration. Nothing in here may throw, slow the
 * dashboard down, or change a number. Every path degrades to `null`, and the
 * client falls back to the asset-class glyph.
 *
 * Sources, both keyless — verified live from this host before being chosen:
 *
 * - **Crypto → CoinGecko `/coins/markets`.** The image URL embeds an opaque
 *   numeric id (`…/coins/images/44/large/xrp-symbol-white-128.png`), so it
 *   cannot be built from a ticker; it has to be looked up. One batched request
 *   covers the whole portfolio (~800 bytes of JSON per coin).
 * - **Stocks/ETFs → Financial Modeling Prep's static image route.** No lookup
 *   at all: the URL is the ticker. Measured across the real portfolio — AAPL,
 *   SPY, VOO, `BRK.B` (dot and all), and obscure new ETFs like XRPC, GDLC,
 *   BITW, BITQ all return distinct real logos; a nonsense ticker 404s rather
 *   than serving a generic placeholder, so `<img onError>` is a reliable
 *   signal. Alternatives rejected: Clearbit (shut down, connection refused),
 *   parqet (404s on `BRK.B` and every crypto ETF), eodhd (404s outright).
 *
 * NFTs deliberately have no entry here: collection artwork is already resolved
 * by `nft.ts` into its own cache, and joining that onto the portfolio read path
 * would cost a Mongo round trip for a class the holdings table rarely carries.
 */

import { coinGeckoIsCoolingDown, getCoinGecko } from './coingecko';
import { sweepIsSettled, universeLogos, universeStamp } from './coinUniverse';
import { dbCoinLogos } from './db';
import { learnedLogos } from './prices';

/**
 * A brand mark essentially never changes, and a wrong-but-old logo is
 * harmless, so this is deliberately far longer than any price TTL. Backed by
 * `dbCoinLogos`, so a restart no longer costs a request.
 */
const LOGO_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * A failed lookup expires quickly. Caching "no logo" for thirty days would
 * turn a two-minute CoinGecko blip into a month of missing artwork.
 */
const LOGO_FAILURE_TTL_MS = 60 * 60 * 1000;

/** CoinGecko caps `/coins/markets` at 250 ids; stay well under it. */
const MAX_IDS_PER_CALL = 100;

/**
 * Shortest interval between two logo requests from this process.
 *
 * This is what keeps artwork from starving prices, and it replaces the old
 * "wait for the market-cap sweep" rule that deadlocked. Self-imposed rate
 * limiting is the honest version of the same intent: at most one request a
 * minute out of a keyless allowance of roughly five, whether or not any other
 * part of the app is healthy.
 */
const MIN_FETCH_GAP_MS = 60_000;

/**
 * At most one batch per call, so a portfolio of 300 coins cannot fire three
 * requests back to back the first time it is read. The remainder is picked up
 * by the next read, a minute later.
 */
const MAX_BATCHES_PER_CALL = 1;

let lastFetchAt = 0;

type Entry = { url: string | null; at: number };

/** coin id -> logo URL (or null when CoinGecko has none). */
const cryptoLogoCache = new Map<string, Entry>();

function readCached(coinId: string): Entry | undefined {
  const hit = cryptoLogoCache.get(coinId);
  if (!hit) return undefined;
  const ttl = hit.url === null ? LOGO_FAILURE_TTL_MS : LOGO_TTL_MS;
  return Date.now() - hit.at < ttl ? hit : undefined;
}

/** Which sweep has already been folded in, so it's only done once per sweep. */
let seededStamp = 0;

/**
 * Take the artwork the price layer already has, rather than asking for it.
 *
 * Both ways a ticker gets resolved to a coin id carry the logo in the same
 * payload, so the brand marks are paid for before anyone asks for one:
 *
 * - the market-cap sweep, whose thousand rows each include an `image`;
 * - `dbCoinIds`, which stored that image the first time the ticker was seen.
 *
 * The second is the one that matters. After a restart with a warm Mongo, every
 * id resolves from the collection and no sweep runs at all — without this, the
 * logo lookup would be the only CoinGecko request left on a cold read, spent
 * entirely on decoration.
 *
 * A previously fetched entry wins: it was fetched *because* neither source had
 * it, and overwriting it with nothing would undo that.
 */
function seedFromResolvedIds() {
  for (const [id, url] of learnedLogos()) {
    if (!cryptoLogoCache.has(id)) cryptoLogoCache.set(id, { url, at: Date.now() });
  }

  // The sweep is large and immutable between refreshes, so it is folded in once
  // per sweep rather than on every read.
  const stamp = universeStamp();
  if (stamp === 0 || stamp === seededStamp) return;
  seededStamp = stamp;
  for (const [id, url] of universeLogos()) {
    if (!cryptoLogoCache.has(id)) cryptoLogoCache.set(id, { url, at: Date.now() });
  }
}

/**
 * Fold `dbCoinLogos` into the answer, returning the ids still unaccounted for.
 *
 * Also warms process memory, so a busy process asks Mongo once per coin rather
 * than once per dashboard load. A store failure is not fatal: everything it
 * would have answered simply stays in the missing list.
 */
async function readStored(missing: string[], out: Map<string, string>): Promise<string[]> {
  try {
    const rows = await dbCoinLogos.fetch({ coinId: { $in: missing } });
    const byId = new Map(rows.map((row) => [row.coinId, row]));
    const stillMissing: string[] = [];
    for (const id of missing) {
      const row = byId.get(id);
      if (!row) {
        stillMissing.push(id);
        continue;
      }
      const age = Date.now() - new Date(row.checkedAt).getTime();
      const ttl = row.logoUrl === null ? LOGO_FAILURE_TTL_MS : LOGO_TTL_MS;
      if (age >= ttl) {
        stillMissing.push(id);
        continue;
      }
      cryptoLogoCache.set(id, { url: row.logoUrl, at: Date.now() - age });
      if (row.logoUrl) out.set(id, row.logoUrl);
    }
    return stillMissing;
  } catch (error) {
    console.warn('[logos] logo store unavailable:', (error as Error).message);
    return missing;
  }
}

/**
 * Writes a verdict down so the next cold process doesn't spend a request on it.
 * Fire-and-forget on purpose — a dashboard read must not fail because a
 * decoration cache write did.
 */
function persist(coinId: string, logoUrl: string | null) {
  dbCoinLogos
    .upsertOne({ coinId }, { $set: { coinId, logoUrl, checkedAt: new Date() } })
    .catch((error) => console.warn('[logos] could not persist logo:', (error as Error).message));
}

/**
 * Logos for a set of CoinGecko coin ids. Never throws and never rejects —
 * on any failure the affected ids are simply absent from the returned map.
 */
export async function fetchCryptoLogos(coinIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  let missing: string[] = [];

  seedFromResolvedIds();

  for (const id of new Set(coinIds)) {
    const cached = readCached(id);
    if (cached === undefined) missing.push(id);
    else if (cached.url) out.set(id, cached.url);
  }

  // One Mongo query for everything process memory doesn't know. This is the
  // step that makes a restart free: the in-memory map above is empty on a cold
  // process, and the app restarts on every code change.
  if (missing.length > 0) {
    missing = await readStored(missing, out);
  }

  // A logo is decoration, and CoinGecko is shared with the price path, which
  // gets about five keyless requests a minute to work with. So artwork only
  // goes on the wire when it cannot take one away from a price:
  //
  // - not while the feed is cooling down after a 429;
  // - not while a market-cap sweep is in flight or inside its quiet minute,
  //   because the sweep's four pages already drain most of that allowance;
  // - and never more than once a minute regardless (`MIN_FETCH_GAP_MS`).
  //
  // The last rule is the load-bearing one now. The original code waited for the
  // sweep to *land* instead, which looked equivalent and was not: a sweep that
  // keeps failing never lands, so the wait never ended and no logo was ever
  // requested. See `sweepIsSettled`.
  if (missing.length === 0) return out;
  if (coinGeckoIsCoolingDown() || !sweepIsSettled()) return out;
  if (Date.now() - lastFetchAt < MIN_FETCH_GAP_MS) return out;
  lastFetchAt = Date.now();

  for (let b = 0; b < MAX_BATCHES_PER_CALL; b += 1) {
    const batch = missing.slice(b * MAX_IDS_PER_CALL, (b + 1) * MAX_IDS_PER_CALL);
    if (batch.length === 0) break;
    try {
      const data = await getCoinGecko(
        `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${encodeURIComponent(
          batch.join(','),
        )}&per_page=${MAX_IDS_PER_CALL}&page=1`,
      );
      const rows: Array<{ id?: string; image?: string }> = Array.isArray(data) ? data : [];
      const seen = new Map<string, string>();
      for (const row of rows) {
        if (typeof row?.id === 'string' && typeof row?.image === 'string' && row.image) {
          seen.set(row.id, row.image);
        }
      }
      // Record the misses too, so a coin CoinGecko has no art for isn't
      // re-requested on every single dashboard load for the next hour.
      for (const id of batch) {
        const url = seen.get(id) ?? null;
        cryptoLogoCache.set(id, { url, at: Date.now() });
        persist(id, url);
        if (url) out.set(id, url);
      }
    } catch (error) {
      // Decoration failing is not worth an error-level log or a thrown
      // request; the row still renders with its class glyph.
      console.warn('[logos] CoinGecko logo lookup failed:', (error as Error).message);
    }
  }

  return out;
}

/**
 * FMP serves these straight off a CDN with no key and no lookup, so this is
 * pure string work — which is why stock logos cost nothing on the read path.
 * The ticker is stored exactly as the user typed it (`BRK.B`, not `BRK-B`),
 * and that is the spelling FMP wants.
 */
export function stockLogoUrl(symbol: string): string {
  return `https://financialmodelingprep.com/image-stock/${encodeURIComponent(symbol.toUpperCase())}.png`;
}
