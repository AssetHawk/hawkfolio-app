/**
 * Every CoinGecko request in the app goes through this file, one at a time.
 *
 * **Why a gate exists at all.** CoinGecko's keyless tier is far stricter than it
 * looks: measured from this host, seven requests spaced *thirteen seconds apart*
 * still earned a 429 on the eighth. The app used to resolve unknown tickers with
 * `Promise.all`, so a dashboard load fired ~19 `/search` calls simultaneously.
 * Every one of them 429'd, and — the real damage — the burst also took down the
 * single batched `/simple/price` call queued behind it and the logo lookup after
 * that. One unlucky page load lost *every* crypto price, then the next load did
 * it again. The server log was an unbroken wall of "rate limit reached".
 *
 * So the fix is not "retry harder", it is **never burst in the first place**:
 *
 * - **Serialized with a minimum gap between starts.** Nothing else in the app
 *   can out-race it, because every caller shares this queue.
 * - **Identical in-flight URLs are coalesced.** Two dashboards refreshing at the
 *   same instant make one request, not two.
 * - **A 429 sets a global cooldown** honouring `Retry-After`. Requests that
 *   would have to wait longer than a page load can tolerate fail *fast* instead,
 *   so the caller falls back to its last known price rather than hanging.
 *
 * The companion half of the fix lives in `coinUniverse.ts`: one market-cap sweep
 * replaces the per-ticker `/search` fan-out entirely, so the steady state is a
 * single request per refresh no matter how many coins are held.
 */

import { getConfig } from 'modelence/server';

import { UpstreamError, getJson, sleep } from './http';

/**
 * Keyless spacing. Deliberately generous: the read path needs roughly one
 * request per refresh now, so slow spacing costs nothing and buys immunity.
 */
const MIN_GAP_KEYLESS_MS = 1_500;

/** A demo key raises the ceiling to ~30 req/min, so the gap can shrink. */
const MIN_GAP_KEYED_MS = 300;

/**
 * How long a caller will sit in the queue before being told no. A dashboard
 * read that waits longer than this is worse than one that shows yesterday's
 * price with a note, so the stale-fallback path takes over past this point.
 */
const MAX_QUEUE_WAIT_MS = 5_000;

/** Fallback cooldown when a 429 arrives without a `Retry-After` header. */
const DEFAULT_COOLDOWN_MS = 60_000;

/** Keys CoinGecko has already rejected — retrying them just burns requests. */
const rejectedKeys = new Set<string>();

/** Malformed keys already warned about, so the log carries one line, not thousands. */
const warnedKeys = new Set<string>();

function apiKey(): string {
  const key = String(getConfig('portfolio.coinGeckoApiKey') ?? '').trim();
  if (!key || rejectedKeys.has(key)) return '';
  // CoinGecko keys are prefixed `CG-`. Anything else is a paste accident, and
  // sending it turns a perfectly good keyless request into a 401.
  if (!key.startsWith('CG-')) {
    /*
     * Say so, once. Ignoring a malformed key is the right behaviour, but doing
     * it in silence cost a debugging session: the operator had set the config,
     * the rate-limit errors kept coming, and nothing anywhere said the value was
     * being thrown away. Never log the key itself — length and prefix are enough
     * to tell "wrong field pasted" from "quote around it".
     */
    if (!warnedKeys.has(key)) {
      warnedKeys.add(key);
      console.warn(
        `[coingecko] ignoring portfolio.coinGeckoApiKey: ${key.length} chars starting "${key.slice(0, 3)}" — a demo key starts with "CG-". Staying keyless (1500ms between requests instead of 300ms).`,
      );
    }
    return '';
  }
  return key;
}

let queue: Promise<unknown> = Promise.resolve();
let lastStartedAt = 0;
let cooldownUntil = 0;

/** Same URL, same moment, one request. Cleared as soon as it settles. */
const inFlight = new Map<string, Promise<any>>();

/**
 * A refusal this file invented, because the queue was too backed up to wait —
 * as opposed to a 429 CoinGecko actually sent.
 *
 * The distinction is not cosmetic; conflating the two caused a permanent
 * outage. Both used to be plain `UpstreamError(429)`, and `noteRateLimit`
 * therefore treated a local refusal as fresh evidence of upstream rate limiting
 * and pushed the cooldown another minute *from now*. Since a long cooldown is
 * itself what makes callers get refused, one real 429 became self-sustaining:
 * every refused caller renewed the cooldown that refused it. Measured
 * consequence — the server log carried an unbroken run of "rate limit reached"
 * for hours while the same endpoint answered 200 to `curl` from the same host,
 * and no crypto logo was ever fetched.
 *
 * It still subclasses `UpstreamError` with status 429 so callers that only care
 * "was this rate limiting" keep working unchanged.
 */
class QueueFullError extends UpstreamError {
  constructor() {
    super(429, 'api.coingecko.com');
  }
}

/**
 * Takes a turn in the queue and returns once it is this caller's slot. Throws
 * rather than waiting when the queue is backed up behind a rate-limit cooldown.
 */
function takeTurn(): Promise<void> {
  const slot = queue.then(async () => {
    const gap = apiKey() ? MIN_GAP_KEYED_MS : MIN_GAP_KEYLESS_MS;
    const wait = Math.max(lastStartedAt + gap - Date.now(), cooldownUntil - Date.now(), 0);
    if (wait > MAX_QUEUE_WAIT_MS) {
      // Don't reserve the slot we're refusing — let the next caller have it
      // immediately so a long cooldown fails the whole batch quickly.
      throw new QueueFullError();
    }
    if (wait > 0) await sleep(wait);
    lastStartedAt = Date.now();
  });
  // The chain must never reject, or one refusal would poison every later turn.
  queue = slot.catch(() => {});
  return slot;
}

function noteRateLimit(error: unknown) {
  // Our own refusal is not news from CoinGecko, and must never extend the
  // cooldown — see `QueueFullError`.
  if (error instanceof QueueFullError) return;
  if (!(error instanceof UpstreamError) || error.status !== 429) return;
  cooldownUntil = Math.max(cooldownUntil, Date.now() + (error.retryAfterMs ?? DEFAULT_COOLDOWN_MS));
}

async function send(url: string): Promise<any> {
  const key = apiKey();
  if (!key) return getJson(url);

  try {
    return await getJson(url, { 'x-cg-demo-api-key': key });
  } catch (error) {
    if (error instanceof UpstreamError && (error.status === 401 || error.status === 403)) {
      rejectedKeys.add(key);
      console.warn('[coingecko] key rejected — continuing keyless');
      return getJson(url);
    }
    throw error;
  }
}

/**
 * A CoinGecko GET, rate-gated and coalesced.
 *
 * `/simple/price`, `/search` and `/coins/markets` all work without a key, so the
 * key is only ever a rate-limit upgrade — never a requirement. Callers still
 * have to handle failure: this makes 429s rare, not impossible.
 */
export async function getCoinGecko(url: string): Promise<any> {
  const existing = inFlight.get(url);
  if (existing) return existing;

  const request = (async () => {
    try {
      await takeTurn();
      return await send(url);
    } catch (error) {
      noteRateLimit(error);
      throw error;
    }
  })();

  inFlight.set(url, request);
  // Only clear our own entry — a retry may already have registered a newer one.
  // The trailing catch keeps an un-awaited rejection from crashing the process.
  request
    .finally(() => {
      if (inFlight.get(url) === request) inFlight.delete(url);
    })
    .catch(() => {});
  return request;
}

/**
 * As above, but retries once on a transient failure. Reserved for the request
 * the dashboard genuinely cannot do without — the batched quote — because a
 * retry costs a queue slot that everything else is sharing.
 */
export async function getCoinGeckoWithRetry(url: string): Promise<any> {
  try {
    return await getCoinGecko(url);
  } catch (error) {
    const status = error instanceof UpstreamError ? error.status : 0;
    const transient = status === 429 || status >= 500 || status === 0;
    if (!transient) throw error;

    const wait = Math.min(
      error instanceof UpstreamError ? (error.retryAfterMs ?? 1_200) : 1_200,
      3_000,
    );
    await sleep(wait);
    return getCoinGecko(url);
  }
}

/** True while CoinGecko is being given a rest, so callers can skip optional work. */
export function coinGeckoIsCoolingDown(): boolean {
  return Date.now() < cooldownUntil;
}
