/**
 * XRP Ledger AMM — liquidity pool positions.
 *
 * The XRPL's AMM (XLS-30) is native to the ledger rather than a contract
 * deployed on it, which changes what this reader has to do. There is no
 * factory to enumerate, no router address to hardcode, and nothing to discover
 * off-chain: every AMM issues an ordinary trust-line token from its own
 * account, so an account's pool positions are simply the LP tokens in its
 * `account_lines` — found by shape, not by a list of known addresses.
 *
 * Two calls, both keyless:
 *  1. `account_lines` — every trust line. LP tokens are the ones whose currency
 *     is a 160-bit hex code beginning `03`; that prefix is reserved for AMM LP
 *     tokens, so the test is exact rather than heuristic.
 *  2. `amm_info { amm_account }` — what the pool holds and how many LP tokens
 *     exist. The account's claim is `balance / lp_token.value` of each side.
 *
 * ## Valuing a pool without pricing its tokens
 *
 * The hard part of any LP position is the second asset. This account is in an
 * XRP/SOLO pool; a naive reader would need a SOLO quote, and the honest answer
 * is that most XRPL issued tokens have no reliable one. Hawkfolio's standing
 * rule is that an absent number beats a confidently wrong one — which would
 * normally mean showing the position unvalued.
 *
 * A constant-product AMM lets us do better. The two sides of the pool are, by
 * construction, worth the same amount: that is what the invariant enforces and
 * what arbitrage restores. So when one side is XRP, the *whole* position is
 * worth exactly twice the XRP side, and no quote for the other token is needed
 * at all. That is the valuation used here, and the page says so out loud.
 *
 * When neither side is XRP the anchor is gone and the pool is reported with
 * its amounts but `valueUsd: null` — visible, counted in no total.
 *
 * ## No double counting
 *
 * `fetchXrpBalances` returns native XRP only, and reports trust lines as an
 * `unknownTokens` count without valuing any of them. The XRP inside an AMM
 * belongs to the AMM's account, not to the user's, so the balance sweep cannot
 * see it — the same boundary `readFlareDefiAssets` keeps against Flare's EVM
 * sweep.
 */

import { xrplRpc, type WalletAsset } from './chains';
import { dbWallets } from './db';
import { recordAndReadDefiHistory } from './defiHistory';
import type { Owner } from './owner';
import { fetchCryptoQuotes, cryptoQuoteKey } from './prices';
import { readXrpTokenScreen } from './xrplTokens';
import type {
  DefiSnapshotAsset,
  XrpAmmPool,
  XrpAmmPosition,
  XrpAmmSide,
  XrpDefiOverview,
} from '@/shared/portfolio';

const DROPS_PER_XRP = 1_000_000;

/** `trading_fee` is in units of 1/100,000, so 766 means 0.766%. */
const FEE_UNITS_PER_PCT = 1_000;

/** Below this an LP balance is dust or a closed position leaving a trust line. */
const DUST_LP = 1e-9;

/** `account_lines` caps a page at 400; five pages is 2,000 trust lines. */
const LINE_PAGE_LIMIT = 400;
const MAX_LINE_PAGES = 5;

/** Reading twenty AMMs at once would be twenty simultaneous public-node calls. */
const AMM_BATCH = 5;

/* ---------------------------------------------------------- currency codes --- */

/**
 * Turns an XRPL currency code into something readable.
 *
 * Three-character codes are already readable. Everything else is 40 hex
 * characters, and how to read it depends on the first byte: `00` and `03` are
 * reserved binary formats (the latter being AMM LP tokens, whose remaining 19
 * bytes are a hash of the asset pair — not text and not worth pretending
 * otherwise), while anything else is left-aligned ASCII with zero padding.
 */
export function decodeXrplCurrency(code: string): string {
  if (code.length <= 3) return code;
  if (!/^[0-9a-fA-F]{40}$/.test(code)) return code;

  const bytes = Buffer.from(code, 'hex');
  if (bytes[0] === 0x00 || bytes[0] === 0x03) return code;

  const text = bytes.toString('utf8').replace(/\0+$/, '');
  // Reject anything with control characters or stray nulls in the middle: it is
  // not a name, and rendering it would put mojibake in the UI.
  return /^[\x20-\x7e]+$/.test(text) ? text : code;
}

/** LP tokens are exactly the 160-bit codes whose first byte is `0x03`. */
function isLpCurrency(code: string): boolean {
  return code.length === 40 && /^03[0-9a-fA-F]{38}$/.test(code);
}

/**
 * An `amm_info` amount, which is a drops *string* for XRP and an object for
 * everything else — the same union rippled uses everywhere.
 */
function parseAmount(amount: unknown): { symbol: string; issuer: string | null; value: number } {
  if (typeof amount === 'string') {
    return { symbol: 'XRP', issuer: null, value: Number(amount) / DROPS_PER_XRP };
  }
  const obj = (amount ?? {}) as { currency?: string; issuer?: string; value?: string };
  return {
    symbol: decodeXrplCurrency(String(obj.currency ?? '')),
    issuer: obj.issuer ?? null,
    value: Number(obj.value ?? 0),
  };
}

/* ------------------------------------------------------------- pool reads --- */

/** Every LP trust line an account holds, as `{ ammAccount, currency, balance }`. */
async function findLpLines(
  address: string
): Promise<Array<{ ammAccount: string; currency: string; balance: number }>> {
  const found: Array<{ ammAccount: string; currency: string; balance: number }> = [];
  let marker: unknown = undefined;

  for (let page = 0; page < MAX_LINE_PAGES; page++) {
    const params: Record<string, unknown> = {
      account: address,
      ledger_index: 'validated',
      limit: LINE_PAGE_LIMIT,
    };
    if (marker !== undefined) params.marker = marker;

    const result = await xrplRpc('account_lines', params);
    for (const line of (result.lines ?? []) as Array<Record<string, any>>) {
      const currency = String(line.currency ?? '');
      const balance = Number(line.balance ?? 0);
      // A negative LP balance would mean this account *issued* the token, i.e.
      // it is the AMM itself. Not a position.
      if (isLpCurrency(currency) && balance > DUST_LP) {
        found.push({ ammAccount: String(line.account ?? ''), currency, balance });
      }
    }

    marker = result.marker;
    if (marker === undefined) break;
  }

  return found;
}

/** Reads one AMM and works out what this account's LP balance claims of it. */
async function readPool(
  line: { ammAccount: string; currency: string; balance: number },
  xrpPriceUsd: number | null
): Promise<XrpAmmPool | null> {
  const result = await xrplRpc('amm_info', {
    amm_account: line.ammAccount,
    ledger_index: 'validated',
  });
  const amm = result.amm as Record<string, any> | undefined;
  if (!amm) return null;

  const totalSupply = Number(amm.lp_token?.value ?? 0);
  // Guard rather than assert: a zero supply would make every share Infinity,
  // and one bad pool must not poison the account's total.
  if (!(totalSupply > 0)) return null;

  const share = line.balance / totalSupply;
  const first = parseAmount(amm.amount);
  const second = parseAmount(amm.amount2);

  const toSide = (part: typeof first): XrpAmmSide => ({
    symbol: part.symbol,
    issuer: part.issuer,
    poolAmount: part.value,
    yourAmount: part.value * share,
  });

  const side1 = toSide(first);
  const side2 = toSide(second);

  // The anchor. Equal value on both sides means one XRP leg prices the pair.
  const xrpSide = side1.symbol === 'XRP' ? side1 : side2.symbol === 'XRP' ? side2 : null;
  const xrpEquivalent = xrpSide ? xrpSide.yourAmount * 2 : null;

  if (!xrpSide) {
    console.warn(
      `[xrplAmm] ${side1.symbol}/${side2.symbol} pool has no XRP side — shown unvalued`
    );
  }

  return {
    ammAccount: line.ammAccount,
    lpCurrency: line.currency,
    pair: `${side1.symbol} / ${side2.symbol}`,
    side1,
    side2,
    lpBalance: line.balance,
    lpTotalSupply: totalSupply,
    share,
    tradingFeePct: Number(amm.trading_fee ?? 0) / FEE_UNITS_PER_PCT,
    xrpEquivalent,
    valueUsd: xrpEquivalent !== null && xrpPriceUsd !== null ? xrpEquivalent * xrpPriceUsd : null,
  };
}

/**
 * Every AMM pool one account is in, largest first.
 *
 * Failures arrive as data rather than exceptions: one unreachable AMM should
 * cost one row, not the page, so unreadable pools are counted and surfaced.
 */
async function readAccountPools(
  address: string,
  xrpPriceUsd: number | null
): Promise<{ pools: XrpAmmPool[]; unreadablePools: number; error: string | null }> {
  let lines: Awaited<ReturnType<typeof findLpLines>>;
  try {
    lines = await findLpLines(address);
  } catch (error) {
    return { pools: [], unreadablePools: 0, error: (error as Error).message };
  }

  const pools: XrpAmmPool[] = [];
  let unreadablePools = 0;

  for (let i = 0; i < lines.length; i += AMM_BATCH) {
    const batch = await Promise.all(
      lines.slice(i, i + AMM_BATCH).map(async (line) => {
        try {
          return await readPool(line, xrpPriceUsd);
        } catch (error) {
          console.warn(`[xrplAmm] amm_info failed for ${line.ammAccount}`, (error as Error).message);
          return null;
        }
      })
    );
    for (const pool of batch) {
      if (pool) pools.push(pool);
      else unreadablePools++;
    }
  }

  pools.sort((a, b) => (b.xrpEquivalent ?? 0) - (a.xrpEquivalent ?? 0));
  return { pools, unreadablePools, error: null };
}

/* -------------------------------------------------------- net worth rows --- */

/** Below a millionth of an XRP the row is dust that would only clutter. */
const DUST_XRP = 1e-6;

/**
 * The AMM position as rows the portfolio can add up.
 *
 * One row per account, not one per pool: the pools hold different tokens, but
 * every valued position resolves to the same thing — XRP-equivalent — and
 * splitting it across pools would put a dozen indistinguishable `XRP` lines in
 * the holdings table. The per-pool breakdown is what `/defi/xrp` is for.
 *
 * The name says "equivalent" deliberately. This is not XRP the account can
 * spend; it is what the position is worth in XRP, and the holdings table will
 * show it beside real XRP, so the row has to be honest about which it is.
 *
 * Returns `[]` rather than throwing: this runs inside wallet sync, and an AMM
 * read that times out must not make a wallet look unreadable when its plain
 * balance came back fine.
 */
export async function readXrplAmmWalletRows(address: string): Promise<WalletAsset[]> {
  let pools: XrpAmmPool[];
  try {
    // Priced with null: this row carries a quantity, and the portfolio's own
    // price feed values it. Fetching a quote here would be a second opinion
    // nobody asked for.
    ({ pools } = await readAccountPools(address, null));
  } catch (error) {
    console.warn('[xrplAmm] pool read failed', (error as Error).message);
    return [];
  }

  const xrpEquivalent = pools.reduce((sum, pool) => sum + (pool.xrpEquivalent ?? 0), 0);
  if (!(xrpEquivalent > DUST_XRP)) return [];

  return [
    {
      chainAsset: 'xrpl:amm',
      symbol: 'XRP',
      // Shaped as a position description, which is how `groupHoldings` reads
      // names of this form — the asset stays XRP, the name says where it is.
      name: 'XRP-equivalent in AMM pools',
      coinId: 'ripple',
      quantity: xrpEquivalent,
    },
  ];
}

/* ------------------------------------------------------------------ entry --- */

/**
 * Every XRPL account this owner has connected, and the AMM pools it is in.
 *
 * Read fresh on every call. Pool composition moves with every swap anyone
 * makes against it, so a cached answer is a picture of a pool that no longer
 * exists in that shape.
 */
export async function readXrpDefi(owner: Owner): Promise<XrpDefiOverview> {
  const [wallets, quotes] = await Promise.all([
    dbWallets.fetch({ ...owner.filter, chain: 'xrp' }, { limit: 20 }),
    fetchCryptoQuotes([{ symbol: 'XRP', feedId: 'ripple' }]),
  ]);

  const quote = quotes.quotes.get(cryptoQuoteKey({ symbol: 'XRP', feedId: 'ripple' }));
  const xrpPriceUsd = quote?.price ?? null;

  /*
   * The token screen runs alongside the pool reads rather than after them: it
   * needs the same accounts and the same XRP quote, and its own budget already
   * paces the calls it makes.
   */
  const screen = readXrpTokenScreen(
    wallets.map((wallet) => wallet.address),
    xrpPriceUsd
  );

  const positions: XrpAmmPosition[] = await Promise.all(
    wallets.map(async (wallet) => {
      const { pools, unreadablePools, error } = await readAccountPools(
        wallet.address,
        xrpPriceUsd
      );
      return {
        walletId: wallet._id.toString(),
        label: wallet.label,
        address: wallet.address,
        pools,
        unreadablePools,
        error,
      };
    })
  );

  return {
    positions,
    tokens: await screen,
    history: await recordAndReadDefiHistory(
      owner,
      'xrp',
      ammSnapshotAssets(positions, xrpPriceUsd)
    ),
    unanchoredPools: positions.reduce(
      (count, position) =>
        count + position.pools.filter((pool) => pool.xrpEquivalent === null).length,
      0
    ),
    xrpPriceUsd,
    xrpChange24hPct: quote?.change24hPct ?? null,
    countedInNetWorth: true,
    readAt: new Date().toISOString(),
  };
}

/**
 * Today's point: the pooled position, in XRP.
 *
 * One row rather than one per pool, and XRP-equivalent rather than token
 * quantities, because that is the unit the pool position is actually measured in
 * here — both halves of an AMM are equal by construction, so a position anchored
 * to its XRP side is exact without needing a quote for the other asset. Recording
 * the two sides separately would instead record the *ratio* drifting as if tokens
 * had been gained and lost, which is the opposite of what the split is for.
 *
 * That unit is also what makes the growth split meaningful on an AMM: trading
 * fees accrue into the pool, so a share of it redeems for more XRP over time
 * without anyone depositing anything. That accrual is exactly "from more tokens",
 * and it is the number this page exists to surface.
 *
 * The trust-line token screen is deliberately **not** included. Those are tokens
 * sitting in the account rather than a yield position, and most of them are
 * `unmeasured` on any given read — folding them in would mean this series was
 * incomplete every day and therefore never recorded at all.
 *
 * Null — do not record — when any account failed or when any LP trust line's
 * AMM would not answer. Those are *transient*: the position exists and this
 * read simply missed it, so recording the total anyway would log a drop that
 * never happened and then a matching jump tomorrow.
 *
 * A pool with no XRP side is a different case and is **skipped, not fatal**.
 * Having no XRP leg is a property of the pair, not of the read — an XPM/XMEME
 * pool will never acquire one. Treating it as fatal meant one unanchorable
 * pool suppressed the whole series permanently: this owner has never had a
 * single XRP row recorded, so AMM fee accrual — the cleanest yield measurement
 * in the app, since fees arrive as redeemable XRP without anyone depositing —
 * went entirely uncaptured. The series is now what it can honestly measure:
 * the anchored pools. `unanchoredPools` carries the count so the page can say
 * which ones it left out.
 *
 * Skipping is safe for accrual because the excluded set is stable. A pool that
 * cannot be anchored today cannot be anchored tomorrow either, so its absence
 * does not come and go and cannot masquerade as growth.
 *
 * Exported for tests: the difference between "skip this pool" and "record
 * nothing today" is the whole reason this series exists or doesn't.
 */
export function ammSnapshotAssets(
  positions: XrpAmmPosition[],
  xrpPriceUsd: number | null
): DefiSnapshotAsset[] | null {
  if (positions.some((position) => position.error !== null || position.unreadablePools > 0)) {
    return null;
  }

  let pooledXrp = 0;
  for (const position of positions) {
    for (const pool of position.pools) {
      if (pool.xrpEquivalent !== null) pooledXrp += pool.xrpEquivalent;
    }
  }

  return [{ symbol: 'Pooled XRP', quantity: pooledXrp, priceUsd: xrpPriceUsd }];
}
