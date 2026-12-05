/**
 * Metal X liquidity mining on XPR Network — read-only.
 *
 * ## Why this file exists
 *
 * A user reported a "metal-xpr farm not showing", and an earlier pass of this
 * codebase had concluded, wrongly, that the account held no pool positions at
 * all. The evidence for that conclusion was `get_currency_balance` on
 * `proton.swaps` returning `0.00000000 METAXPR`.
 *
 * That balance was correct and the conclusion was not. The LP tokens are
 * **staked in the `yield.farms` contract**, which means the farm holds them and
 * the wallet's own balance genuinely is zero. Every balance-shaped read — the
 * chain sweep, the token list, the block explorer's balances tab — reports
 * nothing, and nothing is exactly what a closed position looks like.
 *
 * The general lesson, worth more than this module: **a zero token balance is
 * not evidence of a closed position.** Staking and farming contracts take
 * custody. The reliable way to find them is the account's *action history*, not
 * a list of guessed contract names — `yield.farms` was found by reading
 * an account's Hyperion action history and noticing repeated `yield.farms::claim`.
 *
 * ## What the contract stores
 *
 * `yield.farms`, scope `yield.farms`:
 *  - `rewards` — one row **per account**, primary key the account name, holding
 *    a `stakes` array of `{ key: {sym, contract}, value: {balance,
 *    accrued_rewards[], reward_indices[]} }`. Because the key is the account,
 *    a user's whole farm position is a single bounded lookup. (Contrast Alcor,
 *    whose positions are scoped by pool with no owner index — finding one
 *    account there means enumerating 3,161 scopes.)
 *  - `rewards.cfg` — one row per staked symbol: `total_staked`,
 *    `rewards_per_half_second[]`, `reward_indices[]`, `reward_time`.
 *
 * Pending rewards use the standard lazy-index accrual:
 *
 *     pending = accrued_rewards[i] + balance × (globalIndex[i] − userIndex[i])
 *
 * with no extra scale factor. That last clause had to be **measured**, not
 * assumed: the index only advances when someone interacts with the farm, so
 * reading the table twice twenty seconds apart gives `dIndex = 0` and tells you
 * nothing. It was calibrated instead against `rate × share × time-since-claim`
 * over an 89-day window — METAXPR came out 3.4% under, SLOAN 1.9% over. Two
 * farms erring in *opposite* directions by a few percent is drift in
 * `total_staked` across the window; a wrong scale factor would have been out by
 * orders of magnitude, in the same direction, on both.
 *
 * ## Valuation, and what is deliberately not valued
 *
 * A constant-product pool holds equal value on both sides, so **a pool with an
 * XPR leg is worth exactly twice that leg**. This is the same trick slice 40
 * used for XRPL AMMs, and here it is not a convenience but a necessity: the
 * METAXPR pool's other side is `METAL` on the `xtokens` contract, which has no
 * mapped coin id. It must not be confused with `XMT`/Metal DAO, which this
 * codebase *does* map — the pool ratio implies 1 METAL ≈ 38 XPR, nowhere near
 * Metal DAO's price. Pricing by ticker search would have produced a confidently
 * wrong five-figure number.
 *
 * The doubling is only valid at `amplifier === 0` (constant product). One pool,
 * `USDTUSD`, runs an amplifier of 5000 and is skipped for valuation.
 *
 * Non-LP stakes (SLOAN, a locked LOAN derivative) are still shown as quantities
 * and valued at nothing: SLOAN is a receipt for LOAN already counted under
 * `lock.token`, so pricing it here would double the same tokens.
 *
 * **Pending rewards were also unvalued until slice 78**, on the grounds that no
 * listing existed. That was true of CoinGecko and never true of the chain: Metal
 * X quotes both live reward tokens — LOAN on `loan.token` and METAL on `xtokens`
 * — against XPR in constant-product pools, so the same measured ratio prices
 * them, with the same two guards and per-token refusals. See `pendingRewards`.
 * Slice 79 then emitted them into net worth as one XPR-denominated
 * `metalx:rewards` row per account; slice 98 split that into one row per reward
 * token, each priced per unit — see `rewardRows`.
 *
 * The **LP rows are still XPR-denominated**, and that is not the same
 * compromise. An LP token has no price of its own to measure: its value comes
 * from decomposing the pool, the decomposition is already denominated in XPR by
 * the doubling above, and `METAXPR` is not a ticker any holder thinks in. So the
 * XPR figure is what the position actually is, rather than a stand-in for a
 * number we could not express.
 */

import type {
  XprFarmPool,
  XprFarmPosition,
  XprFarmReward,
  XprFarmSide,
  XprFarmStake,
  XprFarmsOverview,
} from '@/shared/portfolio';

import {
  XPR_TOKEN_CONTRACT,
  cleanXprAccount,
  xprChainCall,
  xprTableRows,
  type WalletAsset,
} from './chains';
import { dbWallets } from './db';
import {
  measuredUsdPrice,
  readXprPoolPrices,
  tokenToXpr,
  xprPoolPrice,
  type XprPoolPrices,
} from './metalXPrice';
import type { Owner } from './owner';
import { cryptoQuoteKey, fetchCryptoQuotes } from './prices';

const FARM_CONTRACT = 'yield.farms';
const SWAP_CONTRACT = 'proton.swaps';

/** Below this, a position is rounding error and only adds noise to the page. */
const DUST = 1e-8;

/** An Antelope asset string: `"1234.5678 METAXPR"`. */
interface ParsedAsset {
  amount: number;
  symbol: string;
  precision: number;
}

function parseAsset(value: unknown): ParsedAsset | null {
  if (typeof value !== 'string') return null;
  const [rawAmount, symbol] = value.trim().split(/\s+/);
  if (!rawAmount || !symbol) return null;
  const amount = Number(rawAmount);
  if (!Number.isFinite(amount)) return null;
  const dot = rawAmount.indexOf('.');
  return { amount, symbol, precision: dot < 0 ? 0 : rawAmount.length - dot - 1 };
}

/** `"8,METAXPR"` → `{ precision: 8, symbol: 'METAXPR' }`. */
function parseSymbolCode(value: unknown): { precision: number; symbol: string } | null {
  if (typeof value !== 'string') return null;
  const [precision, symbol] = value.split(',');
  const digits = Number(precision);
  if (!symbol || !Number.isFinite(digits)) return null;
  return { precision: digits, symbol };
}

/**
 * Raw integer units → a decimal amount.
 *
 * Antelope stores balances as integers scaled by the symbol's precision, and
 * the farm table gives them as strings because they overflow a JS number in
 * their raw form for high-precision symbols. `Number(raw) / 10**p` is safe once
 * scaled down; going via `Number` first is what a naive read gets wrong.
 */
function scaleDown(raw: unknown, precision: number): number {
  const value = Number(raw);
  if (!Number.isFinite(value)) return 0;
  return value / 10 ** precision;
}

/* ------------------------------------------------------------- the farm --- */

interface FarmConfig {
  symbol: string;
  precision: number;
  totalStaked: number;
  /** Global accrual index per reward token, aligned with `rewards`. */
  indices: number[];
  /** Reward token per index slot, in emission order. */
  rewards: { symbol: string; contract: string; precision: number }[];
}

/**
 * `rewards.cfg`, keyed by staked symbol.
 *
 * Thirteen rows today — small enough to read whole, which also means one round
 * trip serves every wallet on the page.
 */
async function loadFarmConfigs(): Promise<Map<string, FarmConfig>> {
  const rows = await xprTableRows(FARM_CONTRACT, FARM_CONTRACT, 'rewards.cfg', 100);
  const configs = new Map<string, FarmConfig>();

  for (const row of rows) {
    const staked = parseAsset(row?.total_staked?.quantity);
    if (!staked) continue;

    const rewards = (Array.isArray(row?.rewards_per_half_second)
      ? row.rewards_per_half_second
      : []
    ).map((entry: any) => {
      const parsed = parseAsset(entry?.quantity);
      return {
        symbol: parsed?.symbol ?? '',
        contract: String(entry?.contract ?? ''),
        precision: parsed?.precision ?? 0,
      };
    });

    configs.set(staked.symbol, {
      symbol: staked.symbol,
      precision: staked.precision,
      totalStaked: staked.amount,
      indices: (Array.isArray(row?.reward_indices) ? row.reward_indices : []).map(Number),
      rewards,
    });
  }

  return configs;
}

/* ------------------------------------------------------------ the pools --- */

interface SwapPool {
  lpSymbol: string;
  lpPrecision: number;
  pair: string;
  feePct: number;
  amplifier: number;
  side1: { symbol: string; contract: string; amount: number };
  side2: { symbol: string; contract: string; amount: number };
  /** LP tokens in circulation. Read from `stat`, scoped by the LP symbol. */
  supply: number;
}

/**
 * Every `proton.swaps` pool, indexed by LP symbol.
 *
 * The pool table gives reserves and fee but *not* LP supply — that lives in the
 * token contract's `stat` table, scoped by the LP symbol itself. Without supply
 * there is no share, and without a share the reserves are just trivia, so both
 * reads belong together.
 */
async function loadSwapPools(symbols: Set<string>): Promise<Map<string, SwapPool>> {
  const rows = await xprTableRows(SWAP_CONTRACT, SWAP_CONTRACT, 'pools', 200);
  const wanted = rows.filter((row: any) => {
    const lp = parseSymbolCode(row?.lt_symbol);
    return lp ? symbols.has(lp.symbol) : false;
  });

  const pools = new Map<string, SwapPool>();

  await Promise.all(
    wanted.map(async (row: any) => {
      const lp = parseSymbolCode(row.lt_symbol);
      if (!lp) return;

      const one = parseAsset(row?.pool1?.quantity);
      const two = parseAsset(row?.pool2?.quantity);
      if (!one || !two) return;

      let supply = 0;
      try {
        const stat = await xprChainCall('get_table_rows', {
          json: true,
          code: SWAP_CONTRACT,
          scope: lp.symbol,
          table: 'stat',
          limit: 1,
        });
        supply = parseAsset(stat?.rows?.[0]?.supply)?.amount ?? 0;
      } catch {
        // Leave supply at zero: the pool still renders its reserves, and a
        // zero share is visibly wrong in a way a guessed share would not be.
        supply = 0;
      }

      pools.set(lp.symbol, {
        lpSymbol: lp.symbol,
        lpPrecision: lp.precision,
        pair: String(row?.memo ?? '').trim() || `${one.symbol}<>${two.symbol}`,
        feePct: Number(row?.fee?.exchange_fee ?? 0) / 100,
        amplifier: Number(row?.amplifier ?? 0),
        side1: { symbol: one.symbol, contract: String(row?.pool1?.contract ?? ''), amount: one.amount },
        side2: { symbol: two.symbol, contract: String(row?.pool2?.contract ?? ''), amount: two.amount },
        supply,
      });
    })
  );

  return pools;
}

/** Unstaked LP still sitting in the wallet, by symbol. */
async function loadWalletLp(account: string): Promise<Map<string, number>> {
  const balances = new Map<string, number>();
  try {
    const rows = await xprTableRows(SWAP_CONTRACT, account, 'accounts', 100);
    for (const row of rows) {
      const parsed = parseAsset(row?.balance);
      if (parsed) balances.set(parsed.symbol, parsed.amount);
    }
  } catch {
    // Non-fatal: the staked side is the whole point, and an account with no
    // `accounts` row at all is the common case.
  }
  return balances;
}

/* ------------------------------------------------------ one account read --- */

interface Target {
  walletId: string;
  label: string;
  address: string;
}

interface RawStake {
  symbol: string;
  contract: string;
  precision: number;
  staked: number;
  /** Raw integer balance — the index formula works in raw units. */
  rawBalance: number;
  accrued: number[];
  indices: number[];
}

async function readStakes(account: string, configs: Map<string, FarmConfig>): Promise<RawStake[]> {
  const body = await xprChainCall('get_table_rows', {
    json: true,
    code: FARM_CONTRACT,
    scope: FARM_CONTRACT,
    table: 'rewards',
    key_type: 'name',
    index_position: 1,
    lower_bound: account,
    upper_bound: account,
    limit: 1,
  });

  const row = Array.isArray(body?.rows) ? body.rows[0] : null;
  // Bounds are inclusive so this should already be the right row, but a node
  // that ever returns the *next* key would otherwise attribute a stranger's
  // farm position to this wallet.
  if (!row || row.account !== account) return [];

  const stakes: RawStake[] = [];

  for (const entry of Array.isArray(row.stakes) ? row.stakes : []) {
    const sym = parseSymbolCode(entry?.key?.sym);
    if (!sym) continue;

    const precision = configs.get(sym.symbol)?.precision ?? sym.precision;
    const rawBalance = Number(entry?.value?.balance ?? 0);
    if (!Number.isFinite(rawBalance)) continue;

    stakes.push({
      symbol: sym.symbol,
      contract: String(entry?.key?.contract ?? ''),
      precision,
      staked: rawBalance / 10 ** precision,
      rawBalance,
      accrued: (Array.isArray(entry?.value?.accrued_rewards) ? entry.value.accrued_rewards : []).map(
        Number
      ),
      indices: (Array.isArray(entry?.value?.reward_indices) ? entry.value.reward_indices : []).map(
        Number
      ),
    });
  }

  return stakes;
}

/**
 * `accrued + balance × (globalIndex − userIndex)`, per reward token, valued at
 * the pool ratio that quotes it.
 *
 * Slice 78. Until now every reward was `valueUsd: null` with the note "no
 * listing exists" — true of CoinGecko, and no longer true of the chain. Metal X
 * quotes both live reward tokens against XPR in constant-product pools, so the
 * same measured ratio slice 73 used for LOAN prices METAL as well, and the
 * refusals it inherits are per token rather than global.
 *
 * Refusals name their own number: an unquoted token says so, a shallow pool says
 * how deep it is, an oversized amount says what fraction of the pool it is. That
 * is the same rule the XRPL token screen follows, and it exists so a blank is
 * never mistaken for a zero.
 */
function pendingRewards(
  stake: RawStake,
  config: FarmConfig | undefined,
  prices: XprPoolPrices | null,
  xprPriceUsd: number | null
): XprFarmReward[] {
  if (!config) return [];

  const out: XprFarmReward[] = [];
  for (let i = 0; i < config.rewards.length; i += 1) {
    const token = config.rewards[i];
    if (!token.symbol) continue;

    const globalIndex = config.indices[i] ?? 0;
    const userIndex = stake.indices[i] ?? 0;
    const accrued = stake.accrued[i] ?? 0;
    const raw = accrued + stake.rawBalance * (globalIndex - userIndex);
    const quantity = scaleDown(raw, token.precision);
    if (quantity <= DUST) continue;

    out.push({
      symbol: token.symbol,
      contract: token.contract,
      quantity,
      ...valueReward(token, quantity, prices, xprPriceUsd),
    });
  }
  return out;
}

/** The XPR equivalent of one reward, or the reason there isn't one. */
function valueReward(
  token: { symbol: string; contract: string },
  quantity: number,
  prices: XprPoolPrices | null,
  xprPriceUsd: number | null
): { xprEquivalent: number | null; valueUsd: number | null; reason: string | null } {
  const blank = { xprEquivalent: null, valueUsd: null };

  // Null prices is the wallet-sync path, which asks for quantities only.
  if (!prices) return { ...blank, reason: 'Pool prices were not read on this pass.' };
  if (prices.error) {
    return { ...blank, reason: `Metal X pools could not be read: ${prices.error}` };
  }

  const price = xprPoolPrice(prices, token.symbol, token.contract);
  if (!price) {
    return {
      ...blank,
      reason: `No Metal X pool pairs ${token.symbol} with XPR, so there is no ratio to read.`,
    };
  }
  if (price.reason !== null) return { ...blank, reason: price.reason };

  const xprEquivalent = tokenToXpr(quantity, price);
  if (xprEquivalent === null) {
    const pct = (quantity / price.tokenReserve) * 100;
    return {
      ...blank,
      reason: `This reward is ${pct.toFixed(1)}% of the ${token.symbol} in the pool, more than its ratio can price.`,
    };
  }

  if (xprPriceUsd === null) {
    return { xprEquivalent, valueUsd: null, reason: 'No XPR quote to convert the pool ratio into dollars.' };
  }

  return { xprEquivalent, valueUsd: xprEquivalent * xprPriceUsd, reason: null };
}

/**
 * The LP's claim on the underlying reserves, and its XPR-equivalent value.
 *
 * Returns `xprEquivalent: null` rather than a guess whenever the doubling trick
 * does not apply — a non-zero amplifier, or a pool with no XPR leg.
 */
function decomposePool(
  lp: number,
  pool: SwapPool
): { pool: XprFarmPool; xprEquivalent: number | null } {
  const share = pool.supply > 0 ? lp / pool.supply : 0;

  const side = (raw: SwapPool['side1']): XprFarmSide => ({
    symbol: raw.symbol,
    contract: raw.contract,
    poolAmount: raw.amount,
    yourAmount: raw.amount * share,
  });

  const side1 = side(pool.side1);
  const side2 = side(pool.side2);

  let xprEquivalent: number | null = null;
  if (pool.amplifier === 0) {
    const xprSide = [side1, side2].find(
      (s) => s.symbol === 'XPR' && s.contract === XPR_TOKEN_CONTRACT
    );
    if (xprSide) xprEquivalent = xprSide.yourAmount * 2;
  }

  return {
    pool: { pair: pool.pair, side1, side2, poolShare: share, feePct: pool.feePct },
    xprEquivalent,
  };
}

async function readAccount(
  target: Target,
  configs: Map<string, FarmConfig>,
  xprPriceUsd: number | null,
  prices: XprPoolPrices | null
): Promise<XprFarmPosition> {
  const account = cleanXprAccount(target.address);
  const base = { walletId: target.walletId, label: target.label, address: account };

  let raw: RawStake[];
  let walletLp: Map<string, number>;
  try {
    [raw, walletLp] = await Promise.all([readStakes(account, configs), loadWalletLp(account)]);
  } catch (error) {
    return { ...base, stakes: [], valueUsd: 0, error: (error as Error).message };
  }

  // Unstaked LP that isn't also staked still belongs on this page: withdrawing
  // from the farm should move a number between two columns, not make the whole
  // position disappear the way it did before this module existed.
  const symbols = new Set<string>([...raw.map((s) => s.symbol), ...walletLp.keys()]);
  if (symbols.size === 0) return { ...base, stakes: [], valueUsd: 0, error: null };

  let pools: Map<string, SwapPool>;
  try {
    pools = await loadSwapPools(symbols);
  } catch {
    pools = new Map();
  }

  const stakes: XprFarmStake[] = [];

  for (const symbol of symbols) {
    const stake = raw.find((s) => s.symbol === symbol);
    const staked = stake?.staked ?? 0;
    const unstaked = walletLp.get(symbol) ?? 0;
    const config = configs.get(symbol);
    const pending = stake ? pendingRewards(stake, config, prices, xprPriceUsd) : [];

    if (staked <= DUST && unstaked <= DUST && pending.length === 0) continue;

    const swap = pools.get(symbol);
    const decomposed = swap ? decomposePool(staked + unstaked, swap) : null;
    const xprEquivalent = decomposed?.xprEquivalent ?? null;

    stakes.push({
      symbol,
      contract: stake?.contract ?? (swap ? SWAP_CONTRACT : ''),
      staked,
      unstaked,
      farmShare: config && config.totalStaked > 0 ? staked / config.totalStaked : 0,
      pending,
      pool: decomposed?.pool ?? null,
      xprEquivalent,
      valueUsd: xprEquivalent !== null && xprPriceUsd !== null ? xprEquivalent * xprPriceUsd : null,
    });
  }

  stakes.sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0) || a.symbol.localeCompare(b.symbol));

  const valueUsd = stakes.reduce((sum, s) => sum + (s.valueUsd ?? 0), 0);
  return { ...base, stakes, valueUsd, error: null };
}

/* ---------------------------------------------------------------- entry --- */

/**
 * Farm positions for every connected XPR account.
 *
 * Never throws — this is one section of a page whose other sections render
 * perfectly well without it.
 */
export async function readXprFarms(owner: Owner): Promise<XprFarmsOverview> {
  const wallets = await dbWallets.fetch({ ...owner.filter, chain: 'xpr' }, { limit: 20 });
  if (wallets.length === 0) {
    return { ...EMPTY_REWARDS, positions: [], unvaluedSymbols: [], error: null };
  }

  const XPR_REF = { symbol: 'XPR', feedId: 'proton' };

  let configs: Map<string, FarmConfig>;
  let xprPriceUsd: number | null = null;
  let prices: XprPoolPrices;
  try {
    const [loaded, quotes, poolPrices] = await Promise.all([
      loadFarmConfigs(),
      // A missing price costs the section its USD column, not its contents —
      // quantities and pool shares are the substance here.
      fetchCryptoQuotes([XPR_REF]).catch(() => null),
      // Reward valuation, slice 78. Never throws, and shares a sixty-second
      // cache with the LOAN quote the lending reader asks for on the same page,
      // so the two cost one request between them.
      readXprPoolPrices(),
    ]);
    configs = loaded;
    xprPriceUsd = quotes?.quotes.get(cryptoQuoteKey(XPR_REF))?.price ?? null;
    prices = poolPrices;
  } catch (error) {
    return { ...EMPTY_REWARDS, positions: [], unvaluedSymbols: [], error: (error as Error).message };
  }

  const positions = await Promise.all(
    wallets.map((wallet) =>
      readAccount(
        { walletId: wallet._id.toString(), label: wallet.label, address: wallet.address },
        configs,
        xprPriceUsd,
        prices
      )
    )
  );

  const withPositions = positions.filter((p) => p.stakes.length > 0 || p.error);

  // Say out loud what we refused to price, rather than letting the page's total
  // quietly disagree with the rows above it.
  const unvalued = new Set<string>();
  let rewardsXpr = 0;
  let rewardsComplete = true;
  for (const position of withPositions) {
    for (const stake of position.stakes) {
      if (stake.valueUsd === null) unvalued.add(stake.symbol);
      for (const reward of stake.pending) {
        if (reward.xprEquivalent === null) {
          unvalued.add(reward.symbol);
          rewardsComplete = false;
          continue;
        }
        rewardsXpr += reward.xprEquivalent;
      }
    }
  }

  return {
    positions: withPositions,
    unvaluedSymbols: [...unvalued].sort(),
    // A reward total that silently omits an unpriceable token reads as all of
    // them, so it refuses instead — the same rule the form split follows.
    rewardsXpr: rewardsComplete ? rewardsXpr : null,
    rewardsUsd: rewardsComplete && xprPriceUsd !== null ? rewardsXpr * xprPriceUsd : null,
    // Slice 79: the sync writes a `metalx:rewards` row for whatever it could
    // value, so a valued reward is in net worth. A *refused* reward is omitted
    // from that row and named on the page with the number that refused it —
    // exactly what an unvaluable pool already does one level up. So the claim is
    // true of every reward that carries a figure, which is what the page says.
    rewardsCountedInNetWorth: true,
    error: null,
  };
}

/** Shape for the paths that return before any reward could be measured. */
const EMPTY_REWARDS = {
  rewardsXpr: 0,
  rewardsUsd: 0,
  rewardsCountedInNetWorth: false,
} as const;

/**
 * Farm value as wallet-sync rows, so it lands in net worth like anything else.
 *
 * Emitted as XPR under a synthetic `chainAsset`, not as the LP token: the LP
 * has no price feed, XPR does, and the constant-product identity makes the
 * conversion exact rather than approximate. Using the real `XPR` symbol and
 * coin id means the row prices, charts and deletes through exactly the same
 * paths as a plain balance, with no special casing anywhere downstream.
 *
 * There is no double count. `fetchXprBalances` reports only what the *account*
 * holds; these tokens are held by `proton.swaps` on behalf of `yield.farms`.
 *
 * Two rows can come out of one account: one per pool (`metalx:<LPSYMBOL>`), and
 * since slice 79 **one** for all pending rewards (`metalx:rewards`). The rewards
 * row exists because slice 78 gave those tokens a measured price; before that
 * there was nothing honest to write. Rewards are summed into a single row rather
 * than one per token because the row is denominated in XPR either way, and a
 * reader who wants the per-token split has it on the DeFi page.
 */
export async function readMetalXFarmWalletRows(address: string): Promise<WalletAsset[]> {
  const account = cleanXprAccount(address);

  let configs: Map<string, FarmConfig>;
  let prices: XprPoolPrices | null = null;
  try {
    // Rewards need a pool price to become an XPR figure; pool liquidity does
    // not. A price read that fails costs the rewards row and nothing else, so it
    // is caught separately from the config read below.
    [configs, prices] = await Promise.all([
      loadFarmConfigs(),
      readXprPoolPrices().catch(() => null),
    ]);
  } catch (error) {
    console.warn('[metalXFarms] config read failed', (error as Error).message);
    return [];
  }

  const position = await readAccount(
    { walletId: '', label: account, address: account },
    configs,
    // Quantities only for USD here — the sync stores quantity and the pricing
    // layer owns value, so fetching an XPR quote would be wasted work.
    null,
    prices
  );

  if (position.error) {
    console.warn('[metalXFarms] farm read failed', position.error);
    return [];
  }

  const rows: WalletAsset[] = [];

  for (const stake of position.stakes) {
    if (stake.xprEquivalent === null) {
      // Warn only for an actual *pool* we failed to value — a pool with no XPR
      // leg, or a non-zero amplifier — because that is a gap only a code change
      // closes. Staked tokens that aren't LP at all (SLOAN) are knowingly
      // unvalued and would otherwise log on every single sync, which trains the
      // reader to ignore exactly the line that matters.
      if (stake.pool && stake.staked + stake.unstaked > DUST) {
        console.warn(
          `[metalXFarms] ${stake.pool.pair} has no XPR-denominated value — position omitted`
        );
      }
      continue;
    }
    if (stake.xprEquivalent <= DUST) continue;

    rows.push({
      chainAsset: `metalx:${stake.symbol}`,
      symbol: 'XPR',
      // Reads as a position description, which is how `groupHoldings` treats
      // names of this shape — the asset keeps its own name in the group.
      name: `${stake.pool?.pair ?? stake.symbol} liquidity on Metal X`,
      coinId: 'proton',
      quantity: stake.xprEquivalent,
    });
  }

  rows.push(...(await rewardRows(position)));

  return rows;
}

/**
 * Pending farm rewards, **one row per reward token** — slice 98.
 *
 * Slice 79 summed every farm's pending rewards into a single `metalx:rewards`
 * row denominated in XPR, because a synced row could only be valued through a
 * CoinGecko id and neither reward token has one. That number was right in
 * dollars and wrong about everything else: it merged two different tokens into
 * a third one the account was not owed, so pending METAL did not appear
 * alongside held METAL and pending LOAN did not appear alongside locked LOAN.
 *
 * Now a row carries its own measured price (`WalletAsset.unitPrice`), so each
 * token is its own row at its own pool mid. The old summed row is not migrated —
 * `doSyncWallet` prunes any `walletAsset` a reader no longer reports, so it
 * disappears on the next sync.
 *
 * **Aggregated across farms before pricing**, because a token can be paid by
 * more than one farm and the size guard is a question about the whole amount
 * being valued, not about which farm happened to accrue it.
 *
 * **A refused reward keeps its row and loses its price.** Slice 79 omitted it
 * instead, correctly — an XPR figure has no meaning without the ratio that
 * produced it. The quantity here is the reward token itself, computed from the
 * contract's own indices, so it stands whatever the pool is doing. The reason
 * still goes to the log naming the amount.
 */
async function rewardRows(position: XprFarmPosition): Promise<WalletAsset[]> {
  const totals = new Map<string, { symbol: string; contract: string; quantity: number }>();
  for (const stake of position.stakes) {
    for (const reward of stake.pending) {
      if (!(reward.quantity > DUST)) continue;
      const key = `${reward.symbol}@${reward.contract}`;
      const entry = totals.get(key) ?? {
        symbol: reward.symbol,
        contract: reward.contract,
        quantity: 0,
      };
      entry.quantity += reward.quantity;
      totals.set(key, entry);
    }
  }

  return Promise.all(
    [...totals.values()].map(async ({ symbol, contract, quantity }) => {
      const { usd, reason } = await measuredUsdPrice(symbol, contract, quantity);
      if (usd === null) {
        console.warn(
          `[metalXFarms] ${quantity} ${symbol} of pending farm rewards left unvalued: ${reason}`
        );
      }
      return {
        // Keyed by token, so a farm opening or closing does not churn the row —
        // only a new *reward token* does.
        chainAsset: `metalx:rewards:${symbol}`,
        symbol,
        // Reads as a position description, which is how `groupHoldings` treats
        // names of this shape — the asset keeps its own name in the group.
        name: `Pending ${symbol} rewards from Metal X farms`,
        quantity,
        ...(usd === null ? {} : { unitPrice: usd }),
      };
    })
  );
}
