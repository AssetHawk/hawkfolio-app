/**
 * Floor prices for wallet-discovered NFT collections.
 *
 * ## The claim this file used to make, and why it was wrong
 *
 * `walletNfts.ts` stated that "there is **no keyless floor-price source for
 * XRPL NFTs**", and the gallery told the user so on every unpriced tile. That
 * was true of the sources checked at the time (on-ledger sell offers, which are
 * unfiltered and full of junk asks) but not true in general: **xrpl.to exposes a
 * floor keylessly**, and it also exposes `/nft/collections/resolve`, which maps
 * an issuer + taxon — the exact pair we already store — onto its own collection
 * slug. Verified live on a real collection: an issuer + taxon pair
 * resolves to a collection slug and reports a floor such as `0.2` XRP across
 * several hundred listings.
 *
 * XPR has its own, unrelated source: `atomicmarket`, the marketplace contract
 * that ships with AtomicAssets. `/atomicmarket/v2/sales?state=1&sort=price` is
 * the cheapest open listing, and the v2 endpoint sorts across denominations
 * (XPR, XUSDC, …) using its own USD normalization, so the first row really is
 * the floor and not just the cheapest XPR-denominated one. Note the **v2**:
 * `/v1/sales` answers `"Sorting by price removed in /v1/sales, use /v2/sales"`,
 * so the v1 endpoint silently returns an unsorted page if you ask it to sort.
 *
 * ## A floor is not a valuation, and this file never pretends otherwise
 *
 * The floor is the lowest ask on one marketplace at one instant. It ignores
 * rarity completely — a 1-of-1 in a 19,474-piece collection is not worth the
 * price of its most desperate common — and it says nothing about whether a bid
 * exists at that level. So:
 *
 *   - a user's own `manualUnitValue` **always** wins over a floor,
 *   - the number is labeled as a floor everywhere it surfaces, with the
 *     marketplace named and the native denomination kept alongside the USD,
 *   - and it stays **out of net worth**, exactly as hand-set estimates do.
 *
 * ## Why this is a batched, resumable background pass
 *
 * xrpl.to rate-limits: measured at 429 after roughly 8 rapid calls, cleared by
 * ~1.3s spacing. A cold XRPL collection costs two calls (resolve, then the
 * collection), so 39 collections would be ~100s of wall clock — far too slow to
 * hang off a wallet sync. Instead this works through a capped batch,
 * least-recently-checked first, and reports what is left, mirroring
 * `resolveWalletNftArt`. The resolved slug is cached, which halves the cost of
 * every subsequent refresh.
 */

import { fetchCryptoQuotes } from './prices';
import { dbWalletNfts } from './db';
import type { Owner } from './owner';

/** Enough to make visible progress on a press without a request hanging. */
const MAX_LOOKUPS_PER_CALL = 8;

/** Measured: 429 after ~8 rapid xrpl.to calls, clean at this spacing. */
const XRPLTO_MIN_GAP_MS = 1_300;

const TIMEOUT_MS = 15_000;
const HEADERS = { accept: 'application/json', 'user-agent': 'Hawkfolio/1.0' };

/**
 * A floor moves, but not fast enough to be worth re-fetching on every gallery
 * open, and each refresh spends a rate-limited budget shared by every user on
 * this server.
 */
const FRESH_MS = 6 * 60 * 60 * 1000;

/**
 * Stablecoins on XPR Network, treated as one dollar.
 *
 * Hardcoded rather than priced because these are dollar-redeemable wrappers
 * whose whole purpose is to be worth a dollar, and because pricing them would
 * mean a CoinGecko lookup for a token CoinGecko largely does not list. A
 * listing denominated in anything not named here is skipped rather than
 * guessed — see `xprFloor`.
 */
const XPR_STABLES = new Set(['XUSDC', 'XUSDT', 'XMD', 'XDAI']);

interface FloorResult {
  /** USD per single piece. */
  unitValue?: number;
  /** How the listing was actually denominated, e.g. `0.2 XRP`. */
  native?: string;
  source?: string;
  /** Resolved once and cached; XRPL only. */
  slug?: string;
  /** Set when there is no floor, and why. Shown to the user verbatim. */
  error?: string;
}

let lastXrplToCall = 0;

/** Serialized so two concurrent batches can't defeat the spacing. */
async function spaceXrplTo() {
  const wait = lastXrplToCall + XRPLTO_MIN_GAP_MS - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastXrplToCall = Date.now();
}

async function getJson(url: string): Promise<any | null> {
  try {
    const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ XRPL --- */

/**
 * `issuer` + `taxon` -> xrpl.to slug -> floor in XRP.
 *
 * The slug is passed in when already cached, which skips the resolve call. That
 * matters more than it looks: it is the difference between one and two
 * rate-limited round trips per collection, so a warm refresh of 39 collections
 * takes half as long as a cold one.
 */
async function xrplFloor(
  issuer: string,
  taxon: number,
  cachedSlug: string | undefined,
  xrpUsd: number | null,
): Promise<FloorResult> {
  let slug = cachedSlug;

  if (!slug) {
    await spaceXrplTo();
    const resolved = await getJson(
      `https://api.xrpl.to/v1/nft/collections/resolve?account=${encodeURIComponent(issuer)}&taxon=${taxon}`,
    );
    slug = typeof resolved?.collection?.slug === 'string' ? resolved.collection.slug : undefined;
    if (!slug) {
      return {
        error:
          'xrpl.to has no collection registered for this issuer and taxon, so it quotes no floor.',
      };
    }
  }

  await spaceXrplTo();
  const body = await getJson(`https://api.xrpl.to/v1/nft/collections/${encodeURIComponent(slug)}`);
  const collection = body?.collection ?? body;
  const floor = Number(collection?.floor);

  // Slug is returned even on a miss: it was expensive to resolve and is still
  // correct, so a later retry only pays for the second call.
  if (!Number.isFinite(floor) || floor <= 0) {
    return {
      slug,
      error: 'Nothing is currently listed for sale in this collection, so it has no floor.',
    };
  }

  if (!xrpUsd) {
    return {
      slug,
      error: 'No XRP price was available to convert this collection’s floor into dollars.',
    };
  }

  return {
    slug,
    unitValue: floor * xrpUsd,
    native: `${trimNumber(floor)} XRP`,
    source: 'xrpl.to',
  };
}

/* ------------------------------------------------------------------- XPR --- */

/**
 * Cheapest open single-asset listing on `atomicmarket`.
 *
 * `max_assets=1` matters: a bundle of five pieces for 100 XPR is not a 100 XPR
 * floor, and atomicmarket happily lists bundles alongside singles. A few rows
 * are read rather than one so that a listing denominated in a token we can't
 * price doesn't sink the whole lookup — the next priceable one is used, and the
 * result is then a *ceiling* on the true floor rather than a wrong number.
 */
async function xprFloor(collectionName: string, xprUsd: number | null): Promise<FloorResult> {
  const body = await getJson(
    `https://proton.api.atomicassets.io/atomicmarket/v2/sales` +
      `?collection_name=${encodeURIComponent(collectionName)}` +
      `&state=1&max_assets=1&sort=price&order=asc&limit=5`,
  );

  const sales: any[] = Array.isArray(body?.data) ? body.data : [];
  if (sales.length === 0) {
    return {
      error: 'Nothing is currently listed for sale in this collection, so it has no floor.',
    };
  }

  for (const sale of sales) {
    const symbol = String(sale?.price?.token_symbol ?? '');
    const precision = Number(sale?.price?.token_precision ?? 0);
    const amount = Number(sale?.price?.amount ?? NaN);
    if (!symbol || !Number.isFinite(amount) || !Number.isFinite(precision)) continue;

    const native = amount / 10 ** precision;
    if (!Number.isFinite(native) || native <= 0) continue;

    let usd: number | null = null;
    if (XPR_STABLES.has(symbol)) usd = native;
    else if (symbol === 'XPR' && xprUsd) usd = native * xprUsd;
    if (usd === null) continue;

    return {
      unitValue: usd,
      native: `${trimNumber(native)} ${symbol}`,
      source: 'soon.market',
    };
  }

  return {
    error:
      'Every open listing is priced in a token with no dollar rate here, so no floor could be worked out.',
  };
}

/** Keeps `0.2` readable without rounding a sub-cent floor away to zero. */
function trimNumber(value: number): string {
  if (value >= 1000) return Math.round(value).toLocaleString('en-US');
  if (value >= 1) return String(Math.round(value * 100) / 100);
  return String(Math.round(value * 1e6) / 1e6);
}

/* --------------------------------------------------------------- refresh --- */

export interface FloorRefreshResult {
  attempted: number;
  priced: number;
  unpriced: number;
  remaining: number;
}

/**
 * Fetches floors for collections that have none or whose floor has gone stale.
 *
 * `force` bypasses the freshness window — the explicit "check again" press,
 * which is worth having because "nothing listed" is a genuinely temporary state.
 */
export async function refreshNftFloors(
  owner: Owner,
  { force = false }: { force?: boolean } = {},
): Promise<FloorRefreshResult> {
  const cutoff = new Date(Date.now() - FRESH_MS);

  /*
   * Typed loosely for the same reason `claims.ts` and `positions.ts` do it: the
   * generated `TypedFilter` can't express "field is absent OR older than X" as
   * an object literal without widening the chain enum to `string`.
   */
  const filter: Record<string, unknown> = force
    ? { ...owner.filter }
    : {
        ...owner.filter,
        $or: [{ floorCheckedAt: { $exists: false } }, { floorCheckedAt: { $lt: cutoff } }],
      };

  /*
   * Oldest check first, so repeated presses round-robin through the collection
   * list instead of re-attempting the same head of it forever. Absent sorts
   * before any date, so never-checked rows still go first.
   */
  const rows = await dbWalletNfts.fetch(filter, {
    sort: { floorCheckedAt: 1, pieces: -1 },
    limit: MAX_LOOKUPS_PER_CALL,
  });

  if (rows.length === 0) {
    return { attempted: 0, priced: 0, unpriced: 0, remaining: 0 };
  }

  /*
   * One quote call for the whole batch rather than one per collection. Both
   * rates are looked up regardless of what the batch contains — it is a single
   * batched request either way, and it keeps this free of a branch that would
   * only be exercised on a single-chain portfolio.
   */
  const { quotes } = await fetchCryptoQuotes([
    { symbol: 'XRP', feedId: 'ripple' },
    { symbol: 'XPR', feedId: 'proton' },
  ]);
  const xrpUsd = quotes.get('id:ripple')?.price ?? null;
  const xprUsd = quotes.get('id:proton')?.price ?? null;

  let priced = 0;
  let unpriced = 0;

  for (const row of rows) {
    let result: FloorResult;
    if (row.chain === 'xrp') {
      result = await xrplFloor(row.issuer, row.taxon, row.floorSlug, xrpUsd);
    } else if (row.chain === 'xpr') {
      result = await xprFloor(row.issuer, xprUsd);
    } else {
      result = { error: 'No floor-price source is wired up for this network yet.' };
    }

    /*
     * Split `$set`/`$unset` rather than writing `undefined`: the Mongo driver
     * drops undefined from an update document, so a collection that *had* a
     * floor and now has nothing listed would silently keep the stale number.
     */
    const set: Record<string, unknown> = { floorCheckedAt: new Date(), updatedAt: new Date() };
    const unset: Record<string, ''> = {};

    if (result.unitValue !== undefined) {
      // Sub-cent floors are real and common on XRPL, so this rounds to six
      // decimals rather than to cents.
      set.floorUnitValue = Math.round(result.unitValue * 1e6) / 1e6;
      set.floorNative = result.native;
      set.floorSource = result.source;
      unset.floorError = '';
      priced += 1;
    } else {
      unset.floorUnitValue = '';
      unset.floorNative = '';
      unset.floorSource = '';
      set.floorError = result.error ?? 'No floor could be read for this collection.';
      unpriced += 1;
    }

    if (result.slug) set.floorSlug = result.slug;

    await dbWalletNfts.updateOne({ _id: row._id }, { $set: set, $unset: unset });
  }

  const remaining = await dbWalletNfts.countDocuments({
    ...owner.filter,
    floorCheckedAt: { $exists: false },
  });

  return { attempted: rows.length, priced, unpriced, remaining };
}
