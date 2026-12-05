/**
 * Funds locked on the Metal X order book (`dex` contract), as wallet rows.
 *
 * ## Why this is invisible otherwise
 *
 * Placing a Metal X limit order transfers the tokens to `dex`. From then on they
 * appear in no balance query on the account: a market maker with most of their
 * capital resting in orders reads as nearly empty. This is the eighth XPR
 * reader, and like the others it owns a set of tokens nobody else can see:
 * those held by `dex` on the account's behalf.
 *
 * ## Where the numbers come from
 *
 *  - **Markets** — the `dex` contract's own `markets` table, read from the
 *    chain. `bid_token` is the *base* (an `extended_symbol`, `"4,XPR"`), and
 *    `ask_token` the *quote* (an `extended_asset` whose decimals give the
 *    precision, `"1.0000 XMD"`). Contract + symbol, so an imitation ticker on
 *    another contract can never be mistaken for the real one.
 *  - **Open orders** — the public Metal X API (`/orders/open?account=`). The
 *    chain's `orderbook` table (≈72k rows, scope `dex`) has no secondary index
 *    by account, so walking it per sync is not an option; the API is the
 *    indexer Metal X itself serves. `quantity_curr` is the *remaining* amount in
 *    the locked token's units. Side 1 is a buy and locks the quote; side 2 is a
 *    sell and locks the base. The summed resting orders should match the
 *    account's reported equity.
 *  - **Dex balances** — the `dex` contract's `balances` table (one row per
 *    account, an `extended_asset[]`): proceeds or deposits held by `dex` but not
 *    in any order. Usually empty; read anyway so nothing held there goes missing.
 *
 * ## Pricing
 *
 * Only by a pinned feed id, never by ticker search: XPR (`eosio.token`) →
 * `proton`, XMD (`xmd.token`) → `metal-dollar`, and the `xtokens` bridge
 * wrappers through Proton Loan's verified `UNDERLYING_COIN_IDS`. METAL on
 * `xtokens` goes through `metalToken.ts`'s measured pool price. Anything else
 * is left out and counted in `unpriced`, which joins the wallet's "not
 * imported" footnote — admitted, not guessed.
 *
 * ## Failure
 *
 * Each read fails on its own and returns empty, so an API outage costs the
 * order rows, never the wallet sync.
 */

import type {
  MetalXOrderGroup,
  MetalXOrdersAccount,
  MetalXOrdersOverview,
} from '@/shared/portfolio';
import { cleanXprAccount, xprChainCall, xprTableRows, type WalletAsset } from './chains';
import { getJson } from './http';
import { metalUsdPrice, METAL_CONTRACT, METAL_SYMBOL } from './metalToken';
import { readXprPoolPrices, xprPoolPrice } from './metalXPrice';
import { cryptoQuoteKey, fetchCryptoQuotes } from './prices';
import { UNDERLYING_COIN_IDS } from './protonLoan';

export const METALX_API = 'https://dex.api.mainnet.metalx.com/dex/v1';
export const DEX_CONTRACT = 'dex';
const PAGE = 100;
const MAX_PAGES = 10;

export interface DexToken { symbol: string; contract: string; precision: number }
export interface DexMarket { marketId: number; base: DexToken; quote: DexToken }
export interface DexOrder {
  marketId: number;
  side: number;
  quantity: number;
  /**
   * Limit price, quote per base. Optional because nothing in the *valuation*
   * path needs it — what an order locks is its remaining quantity, whatever
   * price it is resting at. It is carried for the bot panel, which shows where
   * the orders sit relative to the market.
   */
  price?: number;
}
export interface LockedAmount { token: DexToken; quantity: number; source: 'orders' | 'balance' }

/** `"4,XPR"` → { symbol, precision }. */
function parseSym(value: unknown): { symbol: string; precision: number } | null {
  const m = typeof value === 'string' ? value.match(/^(\d+),([A-Z0-9]{1,7})$/) : null;
  return m ? { symbol: m[2], precision: Number(m[1]) } : null;
}

/** `"1.0000 XMD"` → { amount, symbol, precision }. */
export function parseAsset(value: unknown): { amount: number; symbol: string; precision: number } | null {
  const m = typeof value === 'string' ? value.trim().match(/^(-?\d+)(?:\.(\d+))? ([A-Z0-9]{1,7})$/) : null;
  if (!m) return null;
  const amount = Number(`${m[1]}.${m[2] ?? '0'}`);
  return Number.isFinite(amount) ? { amount, symbol: m[3], precision: m[2]?.length ?? 0 } : null;
}

/** Rows of the chain's `dex/markets` table → markets keyed by id. Malformed rows are dropped. */
export function marketsFromRows(rows: any[]): Map<number, DexMarket> {
  const out = new Map<number, DexMarket>();
  for (const row of rows ?? []) {
    const base = parseSym(row?.bid_token?.sym);
    const quote = parseAsset(row?.ask_token?.quantity);
    const id = Number(row?.market_id);
    if (!base || !quote || !Number.isInteger(id) || !row?.bid_token?.contract || !row?.ask_token?.contract) continue;
    out.set(id, {
      marketId: id,
      base: { ...base, contract: String(row.bid_token.contract) },
      quote: { symbol: quote.symbol, precision: quote.precision, contract: String(row.ask_token.contract) },
    });
  }
  return out;
}

/** Metal X API order rows → orders, keeping only those owned by `account`. */
export function ordersFromApi(rows: any[], account: string): DexOrder[] {
  return (rows ?? [])
    .filter((o) => o?.account_name === account)
    .map((o) => ({
      marketId: Number(o.market_id),
      side: Number(o.order_side),
      quantity: Number(o.quantity_curr),
      // Dropped rather than zeroed when absent: zero is a price, and a resting
      // order at zero is a thing that could be read as real.
      ...(Number.isFinite(Number(o.price)) && Number(o.price) > 0
        ? { price: Number(o.price) }
        : {}),
    }))
    .filter((o) => Number.isFinite(o.quantity) && o.quantity > 0 && (o.side === 1 || o.side === 2));
}

const round = (x: number, p: number) => Number(x.toFixed(Math.min(Math.max(p, 0), 12)));
const tokenKey = (t: DexToken) => `${t.contract}:${t.symbol}`;

/**
 * Sums what the orders lock, per token: a buy (side 1) locks the quote, a sell
 * (side 2) the base. Orders on a market the table does not list are skipped —
 * without the mapping there is no telling which token is locked.
 */
export function lockedByOrders(orders: DexOrder[], markets: Map<number, DexMarket>): LockedAmount[] {
  const sums = new Map<string, LockedAmount>();
  for (const o of orders) {
    const market = markets.get(o.marketId);
    if (!market) continue;
    const token = o.side === 1 ? market.quote : market.base;
    const entry = sums.get(tokenKey(token)) ?? { token, quantity: 0, source: 'orders' as const };
    entry.quantity += o.quantity;
    sums.set(tokenKey(token), entry);
  }
  return [...sums.values()].map((e) => ({ ...e, quantity: round(e.quantity, e.token.precision) }));
}

/** A `dex/balances` row (`{ account, balances: extended_asset[] }`) → amounts held on the contract. */
export function heldOnDex(row: any): LockedAmount[] {
  const out: LockedAmount[] = [];
  for (const b of Array.isArray(row?.balances) ? row.balances : []) {
    const asset = parseAsset(b?.quantity);
    if (!asset || !(asset.amount > 0) || !b?.contract) continue;
    out.push({ token: { symbol: asset.symbol, precision: asset.precision, contract: String(b.contract) }, quantity: asset.amount, source: 'balance' });
  }
  return out;
}

/** The pinned feed id for a token, or null. Contract-checked: a ticker alone never maps. */
export function coinIdFor(token: DexToken): string | null {
  if (token.contract === 'eosio.token' && token.symbol === 'XPR') return 'proton';
  if (token.contract === 'xmd.token' && token.symbol === 'XMD') return 'metal-dollar';
  if (token.contract === 'xtokens' && token.symbol !== 'XPR' && token.symbol !== 'XMD') return UNDERLYING_COIN_IDS[token.symbol] ?? null;
  return null;
}

/** Stable reconcile key. `metalx:` alone is taken by the farm reader, so these get their own prefixes. */
export function dexChainAsset(a: LockedAmount): string {
  return `${a.source === 'orders' ? 'metalxorders' : 'metalxdex'}:${tokenKey(a.token)}`;
}

/** Locked amounts → rows. `metalUsd` prices METAL; anything unmappable is counted, not emitted. */
export function dexRows(
  amounts: LockedAmount[],
  metalUsd: (quantity: number) => number | null = () => null,
): { assets: WalletAsset[]; unpriced: number } {
  const assets: WalletAsset[] = [];
  let unpriced = 0;
  for (const a of amounts) {
    if (!(a.quantity > 0)) continue;
    const where = a.source === 'orders' ? 'in Metal X open orders' : 'held on Metal X';
    const base = { chainAsset: dexChainAsset(a), symbol: a.token.symbol, name: `${a.token.symbol} ${where}`, quantity: a.quantity };
    const coinId = coinIdFor(a.token);
    if (coinId) { assets.push({ ...base, coinId }); continue; }
    if (a.token.contract === METAL_CONTRACT && a.token.symbol === METAL_SYMBOL) {
      const usd = metalUsd(a.quantity);
      // Same rule as metalToken.ts: an unknown price omits the value, never the holding.
      assets.push(usd === null ? base : { ...base, unitPrice: usd });
      continue;
    }
    console.warn(`[metalXOrders] no pinned price for ${tokenKey(a.token)} — ${a.quantity} omitted`);
    unpriced += 1;
  }
  return { assets, unpriced };
}

/**
 * Resting orders folded into one row per market and side.
 *
 * Pure, so the grouping can be checked without the venue. Orders on a market
 * the table does not list are dropped for the same reason `lockedByOrders`
 * drops them: without the mapping there is no saying which token is locked, and
 * a row that names the wrong token is worse than a row that is missing.
 */
export function groupOrders(
  orders: DexOrder[],
  markets: Map<number, DexMarket>,
): Omit<MetalXOrderGroup, 'valueUsd'>[] {
  const groups = new Map<
    string,
    Omit<MetalXOrderGroup, 'valueUsd'> & { precision: number }
  >();
  for (const order of orders) {
    const market = markets.get(order.marketId);
    if (!market) continue;
    const buy = order.side === 1;
    const token = buy ? market.quote : market.base;
    const key = `${order.marketId}:${order.side}`;
    const group = groups.get(key) ?? {
      marketId: order.marketId,
      market: `${market.base.symbol}/${market.quote.symbol}`,
      side: buy ? ('buy' as const) : ('sell' as const),
      orders: 0,
      locked: 0,
      lockedSymbol: token.symbol,
      priceLow: null,
      priceHigh: null,
      precision: token.precision,
    };
    group.orders += 1;
    group.locked += order.quantity;
    if (typeof order.price === 'number') {
      group.priceLow = group.priceLow === null ? order.price : Math.min(group.priceLow, order.price);
      group.priceHigh =
        group.priceHigh === null ? order.price : Math.max(group.priceHigh, order.price);
    }
    groups.set(key, group);
  }
  return [...groups.values()]
    .map(({ precision, ...group }) => ({ ...group, locked: round(group.locked, precision) }))
    // Buys before sells within a market, markets in id order: a stable reading
    // order, so a refresh does not reshuffle the ladder under the eye.
    .sort((a, b) => a.marketId - b.marketId || a.side.localeCompare(b.side));
}

async function readOpenOrders(account: string): Promise<DexOrder[]> {
  const orders: DexOrder[] = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const body = await getJson(`${METALX_API}/orders/open?account=${encodeURIComponent(account)}&limit=${PAGE}&offset=${page * PAGE}`);
    const rows: any[] = Array.isArray(body?.data) ? body.data : [];
    orders.push(...ordersFromApi(rows, account));
    if (rows.length < PAGE) return orders;
  }
  // Over 1,000 open orders: report what was read rather than nothing, and say so.
  console.warn(`[metalXOrders] ${account} has more than ${PAGE * MAX_PAGES} open orders; the rest were not read`);
  return orders;
}

async function readDexBalanceRow(account: string): Promise<any | null> {
  const body = await xprChainCall('get_table_rows', {
    json: true, code: DEX_CONTRACT, scope: DEX_CONTRACT, table: 'balances',
    key_type: 'name', index_position: 1, lower_bound: account, upper_bound: account, limit: 1,
  });
  const row = Array.isArray(body?.rows) ? body.rows[0] : null;
  return row?.account === account ? row : null;
}

/**
 * Metal X order and dex-balance rows for an XPR wallet. Never throws.
 * `unpriced` counts locked tokens with no pinned price, for the "not imported" footnote.
 */
export async function readMetalXOrderWalletRows(address: string): Promise<{ assets: WalletAsset[]; unpriced: number }> {
  const account = cleanXprAccount(address);
  const [orders, balanceRow] = await Promise.all([
    readOpenOrders(account).catch((e) => { console.warn('[metalXOrders] open orders read failed', (e as Error).message); return [] as DexOrder[]; }),
    readDexBalanceRow(account).catch((e) => { console.warn('[metalXOrders] dex balance read failed', (e as Error).message); return null; }),
  ]);
  const held = heldOnDex(balanceRow);
  if (!orders.length && !held.length) return { assets: [], unpriced: 0 };

  let markets = new Map<number, DexMarket>();
  if (orders.length) {
    try { markets = marketsFromRows(await xprTableRows(DEX_CONTRACT, DEX_CONTRACT, 'markets')); }
    catch (e) { console.warn('[metalXOrders] markets read failed', (e as Error).message); }
  }
  const amounts = [...lockedByOrders(orders, markets), ...held];

  // METAL needs a measured price; only fetch the inputs if METAL is actually locked.
  let metalUsd: (q: number) => number | null = () => null;
  if (amounts.some((a) => a.token.contract === METAL_CONTRACT && a.token.symbol === METAL_SYMBOL)) {
    try {
      const ref = { symbol: 'XPR', feedId: 'proton' };
      const [prices, quotes] = await Promise.all([readXprPoolPrices(), fetchCryptoQuotes([ref]).catch(() => null)]);
      const pool = xprPoolPrice(prices, METAL_SYMBOL, METAL_CONTRACT);
      const xprUsd = quotes?.quotes.get(cryptoQuoteKey(ref))?.price ?? null;
      metalUsd = (q) => metalUsdPrice(q, pool, xprUsd).usd;
    } catch { /* value omitted, holding kept */ }
  }
  return dexRows(amounts, metalUsd);
}

/* ------------------------------------------------------------ bot panel --- */

/**
 * One account's resting ladder, for the XPR DeFi page.
 *
 * Shares the page's rule about prices: these dollars come from Hawkfolio's own
 * feed, the same one the dashboard uses, so a locked balance on this page and
 * the holding it produces in net worth are the same number. A token with no
 * pinned feed is counted in `unpriced` and left out of the sum rather than
 * guessed at by ticker.
 *
 * Never throws. A failure arrives as `error` on the account, so one unreachable
 * account does not cost the others their rows.
 */
async function readOrdersForAccount(
  wallet: { walletId: string; label: string; address: string },
  markets: Map<number, DexMarket>,
  usdFor: (symbol: string, contract: string, quantity: number) => number | null,
): Promise<MetalXOrdersAccount> {
  const account = cleanXprAccount(wallet.address);
  const base: MetalXOrdersAccount = {
    walletId: wallet.walletId,
    label: wallet.label,
    account,
    groups: [],
    orderCount: 0,
    lockedUsd: null,
    unpriced: 0,
    idle: [],
    error: null,
  };

  let orders: DexOrder[];
  let balanceRow: any;
  try {
    [orders, balanceRow] = await Promise.all([readOpenOrders(account), readDexBalanceRow(account)]);
  } catch (error) {
    return { ...base, error: (error as Error).message };
  }

  let priced = 0;
  let anyPriced = false;
  let unpriced = 0;
  const groups: MetalXOrderGroup[] = groupOrders(orders, markets).map((group) => {
    // The locked token's contract comes from the market, not from the symbol —
    // same rule as everywhere else here. Re-derived rather than carried so the
    // group type stays about what is on screen.
    const market = markets.get(group.marketId);
    const token = market ? (group.side === 'buy' ? market.quote : market.base) : null;
    const valueUsd = token ? usdFor(token.symbol, token.contract, group.locked) : null;
    if (valueUsd === null) unpriced += 1;
    else {
      priced += valueUsd;
      anyPriced = true;
    }
    return { ...group, valueUsd };
  });

  const idle = heldOnDex(balanceRow).map((held) => ({
    symbol: held.token.symbol,
    quantity: held.quantity,
    valueUsd: usdFor(held.token.symbol, held.token.contract, held.quantity),
  }));

  return {
    ...base,
    groups,
    orderCount: groups.reduce((total, group) => total + group.orders, 0),
    lockedUsd: anyPriced ? priced : null,
    unpriced,
    idle,
  };
}

/**
 * Every connected XPR account's Metal X ladder.
 *
 * Reads the markets table and the price feed **once** for all accounts: both
 * answers are the same whoever is asking, and asking per account would be a
 * request per wallet for no new information.
 */
export async function readMetalXOrders(
  wallets: { walletId: string; label: string; address: string }[],
): Promise<MetalXOrdersOverview> {
  if (wallets.length === 0) return { accounts: [], countedInNetWorth: true };

  let markets = new Map<number, DexMarket>();
  try {
    markets = marketsFromRows(await xprTableRows(DEX_CONTRACT, DEX_CONTRACT, 'markets'));
  } catch (error) {
    console.warn('[metalXOrders] markets read failed', (error as Error).message);
  }

  // Every token any market can lock, priced in one call. METAL is handled
  // separately below because it has no listing to quote.
  const refs = new Map<string, { symbol: string; feedId: string }>();
  for (const market of markets.values()) {
    for (const token of [market.base, market.quote]) {
      const feedId = coinIdFor(token);
      if (feedId) refs.set(tokenKey(token), { symbol: token.symbol, feedId });
    }
  }

  const [quotes, poolPrices] = await Promise.all([
    refs.size ? fetchCryptoQuotes([...refs.values()]).catch(() => null) : Promise.resolve(null),
    readXprPoolPrices().catch(() => null),
  ]);
  const xprUsd = quotes?.quotes.get(cryptoQuoteKey({ symbol: 'XPR', feedId: 'proton' }))?.price ?? null;
  const metalPool = poolPrices ? xprPoolPrice(poolPrices, METAL_SYMBOL, METAL_CONTRACT) : undefined;

  const usdFor = (symbol: string, contract: string, quantity: number): number | null => {
    if (contract === METAL_CONTRACT && symbol === METAL_SYMBOL) {
      const { usd } = metalUsdPrice(quantity, metalPool, xprUsd);
      return usd === null ? null : usd * quantity;
    }
    const ref = refs.get(`${contract}:${symbol}`);
    const price = ref ? quotes?.quotes.get(cryptoQuoteKey(ref))?.price ?? null : null;
    return price === null ? null : price * quantity;
  };

  return {
    accounts: await Promise.all(
      wallets.map((wallet) => readOrdersForAccount(wallet, markets, usdFor)),
    ),
    countedInNetWorth: true,
  };
}
