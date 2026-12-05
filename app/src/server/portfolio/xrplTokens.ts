/**
 * XRPL issued tokens — inventory, and a liquidity screen over it.
 *
 * An XRPL account holds issued tokens on trust lines, and this account holds
 * **173 of them**. Almost none were bought: unsolicited airdrops are the normal
 * state of a visible XRPL address, and the tokens have names like `SUPERMARIO`
 * and `ELONMUSK` to prove it. Any feature that put a dollar figure next to a
 * trust line would therefore be, in practice, a feature that inflates a
 * portfolio with money that does not exist.
 *
 * So this module is built the other way round. Its job is to *refuse*, and to
 * show the measurement that produced each refusal.
 *
 * ## The one valuation that needs no price feed
 *
 * `xrplAmm.ts` already relies on the constant-product identity to value a pool
 * share from its XRP leg alone. The same identity gives a *token* price: an
 * XRP/token pool's ratio is what the market currently pays, no feed and no
 * ticker search involved. That is the only valuation used here.
 *
 * ## Two guards, because a ratio is not a price
 *
 * A ratio only becomes a price when someone could trade at it.
 *
 *  - **Depth.** The pool's XRP side must hold at least `MIN_POOL_XRP`. Typical
 *    airdrop tokens sit in a pool of a few dozen XRP — around $100 of
 *    real liquidity backing a nominal balance of hundreds of thousands of
 *    tokens. A ratio computed there is arithmetic, not a market.
 *  - **Size.** The holding must be no more than `MAX_POOL_FRACTION` of the
 *    token side. Selling into a constant-product pool moves it, so a position
 *    that *is* the pool cannot be realised at the pool's own ratio. One holding
 *    here is 87% of its pool.
 *
 * Fail either and the token keeps its quantity and loses its dollars. That is
 * the same rule the rest of the app follows: counted, named, not valued.
 *
 * ## Why the reads are budgeted
 *
 * There is no bulk source for this. Pool composition lives in one `amm_info`
 * call per token pair, so a full screen of a busy account is hundreds of calls against
 * public rippled nodes — which, measured rather than assumed, returns rate
 * limits and 503s on all three endpoints. Firing that on every page load would
 * be abusing infrastructure we are given for free.
 *
 * Hence a process-wide cache and a per-read budget. Verdicts are shared across
 * owners (a pool is a property of the ledger, not of a user) and refusals are
 * cached far longer than quotes, because a pool that is too shallow to price
 * today is overwhelmingly likely to be too shallow in an hour. Anything the
 * budget did not reach is reported as `unmeasured` — not as zero, and not as an
 * error.
 *
 * ## Boundary
 *
 * One owner of each dollar. Three readers see three disjoint sets of tokens on
 * the same ledger, and none of them can reach into another's:
 *
 *  - `fetchXrpBalances` — the account's own XRP, and nothing else.
 *  - `readXrplAmmWalletRows` — LP trust lines, whose underlying tokens are held
 *    by the *AMM's* account. `readTokenLines` skips those lines by their `03`
 *    currency prefix, so a pool share is never also screened as a token.
 *  - `readXrpTokenWalletRows` (slice 80) — the ordinary trust lines this module
 *    screens, emitted as one `xrpl:tokens` row per account.
 *
 * Slice 77 shipped the screen display-only, on the stated grounds that the next
 * slice should decide with real numbers in hand whether a few hundred dollars of long-tail
 * tokens was worth counting. It was: see `readXrpTokenWalletRows` for what the
 * row does and does not claim.
 */

import { xrplRpc, type WalletAsset } from './chains';
import { decodeXrplCurrency, isLpCurrencyCode, xrplAssetId } from './ledgerAssets';
import type { XrpTokenHolding, XrpTokenScreen, XrpTokenStatus } from '@/shared/portfolio';

const DROPS_PER_XRP = 1_000_000;

/** Below this an XRP pool is a rounding error pretending to be a market. */
export const MIN_POOL_XRP = 5_000;

/** A holding larger than this share of the token side cannot exit at the ratio. */
export const MAX_POOL_FRACTION = 0.02;

/** `account_lines` caps a page at 400. Five pages is 2,000 trust lines. */
const LINE_PAGE_LIMIT = 400;
const MAX_LINE_PAGES = 5;

/**
 * Fresh `amm_info` calls one screen may make while a page is waiting.
 *
 * Measured, not guessed: 60 calls took 19.5 seconds against the public nodes,
 * with rate limits and 503s on all three. That is not a page load. 24 keeps the
 * blocking part to a few seconds and hands the rest to the sweep below.
 */
const FRESH_BUDGET = 24;
const SCREEN_CONCURRENCY = 3;
const SPACING_MS = 100;

/**
 * The rest of the account, measured after the page has its answer.
 *
 * Without this, an account with 173 trust lines would need seven page loads
 * before the screen was complete, and until then it would withhold its total —
 * technically honest and practically useless. The sweep runs one call at a time
 * with a deliberate pause, so it finishes in about a minute and costs the public
 * nodes less per second than a single page load does.
 */
const SWEEP_SPACING_MS = 250;
const SWEEP_LIMIT = 500;

/** A quote goes stale with every swap against the pool. */
const POOL_TTL_MS = 10 * 60 * 1000;

/** A refusal is far more durable than a quote — see `cacheVerdict`. */
const REFUSAL_TTL_MS = 6 * 60 * 60 * 1000;

/* ------------------------------------------------------------------ types --- */

/** One trust line worth screening. */
export interface XrpTokenLine {
  currency: string;
  issuer: string;
  balance: number;
  /** True when the *issuer* has frozen the line, i.e. we cannot send it. */
  frozen: boolean;
}

/** What an AMM holds of each side of an XRP/token pair. */
export interface XrpTokenPool {
  xrp: number;
  token: number;
}

/** A pool, a definite absence of one, or "not looked at". */
export type XrpTokenMeasurement = XrpTokenPool | null | 'unmeasured';

/* ------------------------------------------------------------- pure logic --- */

/**
 * The XRP and token sides of an `amm_info` result, or null if it is not an
 * XRP pair.
 *
 * rippled hands back drops as a bare string and issued amounts as an object,
 * which is exactly the discrimination needed: the string side *is* the XRP side.
 */
export function poolFromAmmInfo(amm: unknown): XrpTokenPool | null {
  const pool = (amm ?? {}) as { amount?: unknown; amount2?: unknown };
  const first = pool.amount;
  const second = pool.amount2;

  const xrpRaw = typeof first === 'string' ? first : typeof second === 'string' ? second : null;
  if (xrpRaw === null) return null;

  const tokenSide = (typeof first === 'string' ? second : first) as { value?: string } | undefined;
  const xrp = Number(xrpRaw) / DROPS_PER_XRP;
  const token = Number(tokenSide?.value ?? 0);
  if (!Number.isFinite(xrp) || !Number.isFinite(token) || !(token > 0) || !(xrp > 0)) return null;

  return { xrp, token };
}

/** Rounds a figure for prose without pretending to more precision than shown. */
function say(value: number, digits = 0): string {
  return value.toLocaleString('en-US', { maximumFractionDigits: digits });
}

/**
 * The verdict for one trust line.
 *
 * Every refusal names the number that caused it. "Too illiquid to value" is an
 * opinion; "its pool holds 41 XRP" is a fact the user can check, and it is the
 * difference between a screen they can trust and one they have to take on faith.
 */
export function screenLine(
  line: XrpTokenLine,
  measurement: XrpTokenMeasurement,
  xrpPriceUsd: number | null
): XrpTokenHolding {
  const base = {
    symbol: decodeXrplCurrency(line.currency) ?? `${line.currency.slice(0, 6)}…`,
    currency: line.currency,
    issuer: line.issuer,
    balance: line.balance,
    poolXrp: null as number | null,
    poolToken: null as number | null,
    xrpPerToken: null as number | null,
    xrpEquivalent: null as number | null,
    valueUsd: null as number | null,
  };

  const refuse = (status: XrpTokenStatus, reason: string, pool?: XrpTokenPool) => ({
    ...base,
    status,
    reason,
    poolXrp: pool ? pool.xrp : null,
    poolToken: pool ? pool.token : null,
    xrpPerToken: pool ? pool.xrp / pool.token : null,
  });

  // Checked before the pool, because a frozen line cannot be sold at any price
  // and reading its pool would only produce a number that misleads.
  if (line.frozen) {
    return refuse('frozen', 'The issuer has frozen this line, so the balance cannot be moved.');
  }
  if (measurement === 'unmeasured') {
    return refuse('unmeasured', 'Not measured on this read — its pool has not been looked at yet.');
  }
  if (measurement === null) {
    return refuse('no-pool', 'No AMM pairs this token with XRP, so there is nothing to price it against.');
  }

  const pool = measurement;
  if (pool.xrp < MIN_POOL_XRP) {
    return refuse(
      'thin',
      `Its XRP pool holds ${say(pool.xrp)} XRP — below the ${say(MIN_POOL_XRP)} XRP floor, so the ratio is not a market price.`,
      pool
    );
  }

  const fraction = line.balance / pool.token;
  if (fraction > MAX_POOL_FRACTION) {
    return refuse(
      'oversized',
      `This holding is ${say(fraction * 100, 1)}% of the pool, so selling it would move the price it is being valued at.`,
      pool
    );
  }

  const xrpPerToken = pool.xrp / pool.token;
  const xrpEquivalent = line.balance * xrpPerToken;
  return {
    ...base,
    status: 'valued',
    reason: null,
    poolXrp: pool.xrp,
    poolToken: pool.token,
    xrpPerToken,
    xrpEquivalent,
    valueUsd: xrpPriceUsd === null ? null : xrpEquivalent * xrpPriceUsd,
  };
}

/** Valued first and largest first; then refusals, deepest pool first. */
const STATUS_RANK: Record<XrpTokenStatus, number> = {
  valued: 0,
  oversized: 1,
  thin: 2,
  'no-pool': 3,
  frozen: 4,
  unmeasured: 5,
};

/**
 * The screen as a whole.
 *
 * The total is withheld while anything is unmeasured. A sum of the tokens we
 * happened to reach reads as "what your tokens are worth" while being a subset
 * of it — the same refusal the XPR form split makes, for the same reason.
 */
export function summarizeScreen(
  holdings: XrpTokenHolding[],
  xrpPriceUsd: number | null,
  error: string | null = null
): XrpTokenScreen {
  const sorted = [...holdings].sort((a, b) => {
    const rank = STATUS_RANK[a.status] - STATUS_RANK[b.status];
    if (rank !== 0) return rank;
    if (a.status === 'valued') return (b.xrpEquivalent ?? 0) - (a.xrpEquivalent ?? 0);
    return (b.poolXrp ?? 0) - (a.poolXrp ?? 0) || b.balance - a.balance;
  });

  const valued = sorted.filter((holding) => holding.status === 'valued');
  const unmeasuredCount = sorted.filter((holding) => holding.status === 'unmeasured').length;
  const complete = unmeasuredCount === 0;
  const totalXrp = valued.reduce((sum, holding) => sum + (holding.xrpEquivalent ?? 0), 0);

  return {
    holdings: sorted,
    tokenCount: sorted.length,
    valuedCount: valued.length,
    unmeasuredCount,
    totalXrpEquivalent: complete ? totalXrp : null,
    totalUsd: complete && xrpPriceUsd !== null ? totalXrp * xrpPriceUsd : null,
    minPoolXrp: MIN_POOL_XRP,
    maxPoolFractionPct: MAX_POOL_FRACTION * 100,
    /*
     * True as of slice 80, and it means one specific thing: a token that cleared
     * both guards is in net worth as of the last wallet sync. A refused token is
     * not, and neither is one the budget has not measured yet — the row carries
     * what was measured rather than a guess at the rest. `totalXrpEquivalent`
     * above is a stricter claim and still withholds while anything is
     * unmeasured; the page states both rather than conflating them.
     */
    countedInNetWorth: true,
    error,
  };
}

/**
 * Merges the same token held by several connected accounts into one row.
 *
 * The guards are portfolio-level questions — one address holding 1% of a pool
 * and another holding 1.5% is a single 2.5% position when it comes time to sell.
 * Frozen is contagious in the honest direction: if any line is frozen, part of
 * the balance cannot move, so the row cannot claim a clean price.
 */
export function mergeTokenLines(lines: XrpTokenLine[]): XrpTokenLine[] {
  const byToken = new Map<string, XrpTokenLine>();
  for (const line of lines) {
    const key = xrplAssetId(line.currency, line.issuer);
    const existing = byToken.get(key);
    if (existing) {
      existing.balance += line.balance;
      existing.frozen = existing.frozen || line.frozen;
    } else {
      byToken.set(key, { ...line });
    }
  }
  return [...byToken.values()];
}

/* ----------------------------------------------------------------- reads --- */

/** Pool verdicts shared across owners, since a pool belongs to the ledger. */
const poolCache = new Map<string, { expiresAt: number; pool: XrpTokenPool | null }>();

function cachedPool(key: string): XrpTokenPool | null | undefined {
  const hit = poolCache.get(key);
  if (!hit) return undefined;
  if (Date.now() > hit.expiresAt) return undefined;
  return hit.pool;
}

/**
 * A verdict is durable when it is a refusal — no pool at all, or one too
 * shallow to price against. Those do not change in ten minutes, and re-proving
 * them every read is what made this feature expensive in the first place. A
 * pool we *are* quoting from expires quickly, because every swap moves it.
 *
 * Read failures are never cached: an unreachable node has told us nothing.
 */
function cacheVerdict(key: string, pool: XrpTokenPool | null): void {
  const durable = pool === null || pool.xrp < MIN_POOL_XRP;
  poolCache.set(key, { expiresAt: Date.now() + (durable ? REFUSAL_TTL_MS : POOL_TTL_MS), pool });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** One sweep at a time, process-wide. Two would just race for the same nodes. */
let sweeping = false;

/**
 * Fills in the tokens the blocking budget did not reach, after the answer has
 * been sent.
 *
 * Fire-and-forget on purpose, and single-file on purpose. It only ever writes to
 * the cache, so a restart mid-sweep loses nothing but the work; the next read
 * starts it again from wherever the cache left off.
 */
function warmInBackground(lines: XrpTokenLine[]): void {
  if (sweeping || lines.length === 0) return;
  sweeping = true;

  void (async () => {
    try {
      for (const line of lines.slice(0, SWEEP_LIMIT)) {
        const key = xrplAssetId(line.currency, line.issuer);
        if (cachedPool(key) !== undefined) continue;
        try {
          cacheVerdict(key, await readTokenPool(line));
        } catch {
          // Silent here, unlike the blocking path: nobody is waiting on this
          // read, and a log line per unreachable node would drown the others.
        }
        await sleep(SWEEP_SPACING_MS);
      }
    } finally {
      sweeping = false;
    }
  })();
}

/** Every non-LP trust line with a positive balance on one account. */
export async function readTokenLines(address: string): Promise<XrpTokenLine[]> {
  const lines: XrpTokenLine[] = [];
  let marker: unknown = undefined;

  for (let page = 0; page < MAX_LINE_PAGES; page++) {
    const params: Record<string, unknown> = {
      account: address,
      ledger_index: 'validated',
      limit: LINE_PAGE_LIMIT,
    };
    if (marker !== undefined) params.marker = marker;

    const result = await xrplRpc('account_lines', params);
    for (const raw of (result.lines ?? []) as Array<Record<string, any>>) {
      const currency = String(raw.currency ?? '');
      const balance = Number(raw.balance ?? 0);
      // LP tokens belong to `xrplAmm.ts`; a negative balance means this account
      // is the issuer, which is a liability, not a holding.
      if (!currency || isLpCurrencyCode(currency) || !(balance > 0)) continue;
      lines.push({
        currency,
        issuer: String(raw.account ?? ''),
        balance,
        frozen: Boolean(raw.freeze_peer),
      });
    }

    marker = result.marker;
    if (marker === undefined) break;
  }

  return lines;
}

/**
 * rippled codes that mean "there is no such AMM", as opposed to "ask again".
 *
 * Found against a sample account rather than by reading the
 * docs: a token with no XRP pool comes back as `actNotFound` — the AMM account
 * that would hold the pool does not exist — and `xrplRpc` classifies that as
 * terminal and throws. Letting it propagate would have turned the commonest
 * answer on this ledger into a read failure.
 */
const NO_SUCH_AMM = new Set(['actNotFound', 'entryNotFound', 'issueMalformed']);

/** One `amm_info` for a token against XRP. Absence and failure differ. */
async function readTokenPool(line: XrpTokenLine): Promise<XrpTokenPool | null> {
  try {
    const result = await xrplRpc('amm_info', {
      asset: { currency: line.currency, issuer: line.issuer },
      asset2: { currency: 'XRP' },
      ledger_index: 'validated',
    });
    return poolFromAmmInfo(result.amm);
  } catch (error) {
    const code = (error as { xrplError?: string }).xrplError;
    if (code && NO_SUCH_AMM.has(code)) return null;
    throw error;
  }
}

/**
 * The screen for one owner's XRPL accounts.
 *
 * Addresses arrive as an argument rather than being read from the store, which
 * keeps this file free of a database import and therefore unit-testable — the
 * same reason `xprForms.ts` takes readers' output instead of doing its own.
 */
export async function readXrpTokenScreen(
  addresses: string[],
  xrpPriceUsd: number | null
): Promise<XrpTokenScreen> {
  let lines: XrpTokenLine[];
  try {
    const perAccount = await Promise.all(addresses.map((address) => readTokenLines(address)));
    lines = mergeTokenLines(perAccount.flat());
  } catch (error) {
    return summarizeScreen([], xrpPriceUsd, (error as Error).message);
  }

  /*
   * A stable order, so successive reads walk the same list and the budget
   * advances into tokens the cache has not covered yet rather than reshuffling
   * and re-measuring the same handful.
   */
  lines.sort((a, b) => xrplAssetId(a.currency, a.issuer).localeCompare(xrplAssetId(b.currency, b.issuer)));

  const measurements = new Map<string, XrpTokenMeasurement>();
  const pending: XrpTokenLine[] = [];

  for (const line of lines) {
    const key = xrplAssetId(line.currency, line.issuer);
    if (line.frozen) continue;
    const cached = cachedPool(key);
    if (cached !== undefined) measurements.set(key, cached);
    else pending.push(line);
  }

  const budgeted = pending.slice(0, FRESH_BUDGET);
  for (let i = 0; i < budgeted.length; i += SCREEN_CONCURRENCY) {
    if (i > 0) await sleep(SPACING_MS);
    await Promise.all(
      budgeted.slice(i, i + SCREEN_CONCURRENCY).map(async (line) => {
        const key = xrplAssetId(line.currency, line.issuer);
        try {
          const pool = await readTokenPool(line);
          cacheVerdict(key, pool);
          measurements.set(key, pool);
        } catch (error) {
          // Left unmeasured on purpose: a node that would not answer has told us
          // nothing about the pool, and caching that would make the silence
          // durable.
          console.warn(`[xrplTokens] amm_info failed for ${key}`, (error as Error).message);
        }
      })
    );
  }

  warmInBackground(pending.slice(FRESH_BUDGET));

  const holdings = lines.map((line) =>
    screenLine(
      line,
      measurements.get(xrplAssetId(line.currency, line.issuer)) ?? 'unmeasured',
      xrpPriceUsd
    )
  );

  return summarizeScreen(holdings, xrpPriceUsd);
}

/* -------------------------------------------------------- net worth rows --- */

/** Below a millionth of an XRP the row is dust that would only clutter. */
const DUST_XRP = 1e-6;

/**
 * A finished screen as rows the portfolio can add up.
 *
 * One row per account, XRP-equivalent, for the same reason `readXrplAmmWalletRows`
 * uses one: twenty-two tokens that each resolve to XRP would put twenty-two
 * indistinguishable `XRP` lines in the holdings table, and the per-token
 * breakdown is what `/defi/xrp` is for. The name says "equivalent" because this
 * is not XRP the account can spend — it is what the tokens are worth in XRP at
 * their pools' current ratios.
 *
 * **Only `valued` tokens contribute.** Refused ones keep their quantity on the
 * screen and are worth nothing here, which is the whole point of the guards.
 *
 * **An unmeasured token is left out, not guessed at, and the row still ships.**
 * This is the one decision worth defending. The alternative — withhold the whole
 * row until every trust line has been measured — sounds stricter and behaves
 * worse: the cache is in-memory, so the first sync after a restart would *delete*
 * a row that was correct a minute ago, taking real value out of net worth and
 * putting it back on the next sync. Emitting the measured part never deletes
 * anything and never counts anything twice; it only ever understates, and the
 * warning below says by how many tokens. Same rule as `rewardRow` in
 * `metalXFarms.ts` (slice 79): omit what could not be measured, log it, count
 * the rest.
 *
 * Pure, and separate from the read below, so the rule above is testable without
 * a node — the same split `xprForms.ts` uses.
 */
export function tokenWalletRows(screen: XrpTokenScreen, label = ''): WalletAsset[] {
  // A screen that failed has measured nothing, and a sum over no measurements is
  // not zero — it is unknown. Emitting a row here would delete real value.
  if (screen.error) {
    console.warn(`[xrplTokens] trust lines unreadable${label && ` for ${label}`}: ${screen.error}`);
    return [];
  }

  if (screen.unmeasuredCount > 0) {
    console.warn(
      `[xrplTokens] ${screen.unmeasuredCount} of ${screen.tokenCount} trust lines${
        label && ` on ${label}`
      } not measured yet — omitted from net worth until a later sync`
    );
  }

  const xrpEquivalent = screen.holdings.reduce(
    (sum, holding) => sum + (holding.status === 'valued' ? (holding.xrpEquivalent ?? 0) : 0),
    0
  );
  if (!(xrpEquivalent > DUST_XRP)) return [];

  return [
    {
      chainAsset: 'xrpl:tokens',
      symbol: 'XRP',
      name: 'XRP-equivalent in issued tokens',
      coinId: 'ripple',
      quantity: xrpEquivalent,
    },
  ];
}

/**
 * The same, for one address, during wallet sync.
 *
 * Returns `[]` rather than throwing. This runs inside wallet sync, and a screen
 * that fails must not make a wallet whose XRP balance read fine look unreadable.
 */
export async function readXrpTokenWalletRows(address: string): Promise<WalletAsset[]> {
  try {
    // Priced with null: this row carries a quantity and the portfolio's own feed
    // values it, exactly as the AMM row does.
    return tokenWalletRows(await readXrpTokenScreen([address], null), address);
  } catch (error) {
    console.warn('[xrplTokens] screen failed', (error as Error).message);
    return [];
  }
}
