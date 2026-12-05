/**
 * The one place a price feed is actually spoken to.
 *
 * Extracted from `prices.ts` so that the CoinGecko gate (`coingecko.ts`), the
 * coin universe, logos and charts can all share the same error type without
 * importing each other in a circle.
 */

/** Long enough for a cold CDN, short enough that a dead feed doesn't hang a page load. */
export const FETCH_TIMEOUT_MS = 8_000;

/**
 * A feed answered, but not with a quote. Carries the status because the caller's
 * response differs wildly by code: 429 means back off, 404 means the ticker is
 * wrong, 5xx means try again shortly.
 */
export class UpstreamError extends Error {
  constructor(
    readonly status: number,
    readonly host: string,
    /** Seconds the server asked us to wait, when it said so. */
    readonly retryAfterMs: number | null = null
  ) {
    super(status === 429 ? `${host} rate limit reached` : `${host} responded ${status}`);
  }
}

function parseRetryAfter(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const when = Date.parse(header);
  return Number.isFinite(when) ? Math.max(0, when - Date.now()) : null;
}

export async function getJson(
  url: string,
  headers: Record<string, string> = {},
  timeoutMs: number = FETCH_TIMEOUT_MS
): Promise<any> {
  const res = await fetch(url, {
    headers: { accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new UpstreamError(
      res.status,
      new URL(url).host,
      parseRetryAfter(res.headers.get('retry-after'))
    );
  }
  return res.json();
}

export function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}
