/**
 * What a dollar is worth, in the currencies this app will show.
 *
 * **One request, one coin, every rate.** CoinGecko has no FX endpoint, but
 * `/simple/price` accepts several `vs_currencies` at once, so quoting bitcoin
 * in USD and in each fiat yields every rate as a ratio. The important property
 * is not that it is cheap — it is that the rate comes from the *same source as
 * the prices*, so a total and its converted twin can never disagree about what
 * a euro is.
 *
 * Bitcoin is the reference for the dull reason that it is the one id CoinGecko
 * will never retire or rename, and its quote is never stale.
 *
 * Cached for an hour and served stale without limit on failure. FX moves in
 * tenths of a percent over an hour, which is well inside the noise of the
 * assets being converted — refreshing faster would spend a rate-limited request
 * to change the last digit. And an hour-old euro rate is a far better answer
 * than an em dash where someone's net worth should be.
 */

import { deriveFxRates, type DisplayCurrency } from '@/shared/currency';

import { getCoinGecko } from './coingecko';

const TTL_MS = 60 * 60 * 1000;

const REFERENCE_COIN = 'bitcoin';

type Rates = Partial<Record<DisplayCurrency, number>>;

let cache: { rates: Rates; at: number } | null = null;
/** Shared between concurrent callers, so a cold start makes one request. */
let inFlight: Promise<Rates> | null = null;

async function fetchRates(): Promise<Rates> {
  const vs = 'usd,eur,gbp,cad,aud,jpy';
  const data = await getCoinGecko(
    `https://api.coingecko.com/api/v3/simple/price?ids=${REFERENCE_COIN}&vs_currencies=${vs}`
  );
  const rates = deriveFxRates(data?.[REFERENCE_COIN]);
  /* An empty result means the reference coin came back without a USD quote,
     which is a broken response rather than a rate of zero. Don't cache it —
     the stale fallback below is the better answer. */
  if (Object.keys(rates).length > 1) cache = { rates, at: Date.now() };
  return rates;
}

/**
 * USD → every display currency. Missing entries mean "could not be read".
 *
 * Never throws. A dead feed returns the last known rates, or an empty map on a
 * cold process — and an empty map renders as em dashes, not as parity. USD is
 * always present because it needs no feed.
 */
export async function getFxRates(): Promise<Rates> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.rates;

  inFlight ??= fetchRates()
    .catch((error) => {
      console.error('[fx] rate fetch failed:', (error as Error).message);
      // Stale beats blank, at any age. See the module note.
      return cache?.rates ?? { USD: 1 };
    })
    .finally(() => {
      inFlight = null;
    });

  return inFlight;
}

/** When the cached rates were read, for the UI to be honest about age. */
export function fxRatesFetchedAt(): string | null {
  return cache ? new Date(cache.at).toISOString() : null;
}
