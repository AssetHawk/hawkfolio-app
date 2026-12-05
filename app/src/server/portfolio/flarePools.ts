/**
 * Concentrated-liquidity (Uniswap-V3-style) positions on Flare DEXes.
 *
 * A V3 position is not a token balance. It is an NFT holding a `liquidity`
 * scalar plus a tick range, and the two token amounts it represents depend on
 * where the pool is trading *right now* — so a balance sweep cannot see it at
 * all, and the tokens themselves are held by the pool contract, not the user.
 * That makes this the fourth invisible layer on Flare, after validator stake,
 * FXRP vaults and FAsset collateral pools.
 *
 * ## The finding that shaped this file
 *
 * A typical Flare account can hold many position NFTs. Of those:
 *
 * - most held zero liquidity — closed positions whose NFT was never burned.
 * - some held sub-cent dust, out of range.
 * - **a few were airdropped phishing lures.** They are real V3 positions in real
 *   pools, holding real liquidity, in counterfeit tokens: fake `USD₮0` and
 *   fake `FXRP` at non-canonical addresses (18 decimals where the genuine ones
 *   use 6), paired against tokens whose `name()` *is the attacker's domain* —
 *   `Owem.org ❙ bridge`, `Flaro.org`. Decoded naively they come to an absurdly
 *   large dollar figure, and the token names render as an instruction to visit a website.
 *
 * So the rule this file is built around: **chain-provided token text is never
 * trusted, and never leaves the server.** A token is either on `FLARE_TOKENS`,
 * verified by address, or it is unrecognised — in which case the position is
 * reported with `symbol: null`, valued at nothing, excluded from every total
 * and from wallet sync, and the client shows the bare hex address. Skipping
 * the *price* is not enough; the attack is the label, not the number.
 *
 * Note this cuts the other way too: a genuine Flare token missing from the
 * registry is also hidden. That is the intended trade. Adding an entry is a
 * one-line change; un-publishing a phishing lure from a user's net worth after
 * they have clicked it is not.
 *
 * ## What is not attempted
 *
 * Uncollected fees are read from `tokensOwed0/1`, which is what the position
 * last checkpointed — fees earned since then live in the pool's fee-growth
 * accumulators and would cost four more calls per position to reconstruct. For
 * an LP the range indicator matters far more than the last few basis points of
 * unwithdrawn fees, so that is deliberately left.
 *
 * Watch-only, like everything else here: `eth_call` only.
 */

import type {
  FlarePoolPosition,
  FlarePoolToken,
  FlarePoolWallet,
  FlarePoolsOverview,
} from '@/shared/portfolio';
import { evmHexBody, flareRpc, type WalletAsset } from './chains';
import { dbWallets } from './db';
import { FLARE_TOKENS, type FlareTokenSpec } from './flareTokens';
import type { Owner } from './owner';
import { cryptoQuoteKey, fetchCryptoQuotes } from './prices';

/* --------------------------------------------------------------- ABI bits --- */

const SELECTOR = {
  /** `balanceOf(address) -> uint256` — ERC-721 here, not ERC-20. */
  balanceOf: '0x70a08231',
  /** `tokenOfOwnerByIndex(address,uint256) -> uint256`. */
  tokenOfOwnerByIndex: '0x2f745c59',
  /** `positions(uint256) -> 12 words`. See `decodePosition` for the layout. */
  positions: '0x99fbab88',
  /** `factory() -> address` on the position manager. */
  factory: '0xc45a0155',
  /** `getPool(address,address,uint24) -> address` on the V3 factory. */
  getPool: '0x1698ee82',
  /** `slot0() -> (uint160 sqrtPriceX96, int24 tick, ...)`. */
  slot0: '0x3850c7bd',
  /** `getPooledFlrByShares(uint256) -> uint256` on sFLR. */
  pooledFlrByShares: '0x1e19e104',
} as const;

/**
 * The position managers to ask.
 *
 * Each was verified by calling `name()` (the label below is that string,
 * shortened) and `factory()` (which must resolve to a contract that answers
 * `getPool`) before being written down. The factory address is deliberately
 * *not* hardcoded — it is read from the manager at runtime, so a manager and
 * its factory can never drift apart in this file.
 *
 * SparkDEX appears twice because it genuinely ships two V3 deployments with
 * different factories; both can hold positions for an account.
 *
 * Exported because the NFT reader has to know about it: a V3 position *is* an
 * ERC-721, so Blockscout reports every one of these as a collection the wallet
 * holds. Letting them into the gallery would show the same position twice — once
 * as a priced position and once as a picture — so `evmNftTrust.ts` derives its
 * exclusion set from this list rather than keeping a second copy of the
 * addresses that could drift out of step with it.
 */
export const POSITION_MANAGERS: { label: string; address: string }[] = [
  { label: 'Enosys DEX V3', address: '0xD9770b1C7A6ccd33C75b5bcB1c0078f46bE46657' },
  { label: 'SparkDEX V3', address: '0xEE5FF5Bc5F852764b5584d92A4d592A53DC527da' },
  { label: 'SparkDEX V3.1', address: '0xfa91F48C0BE14Ed2332276Ae705dc70FD3F14B3A' },
];

/** sFLR, needed for its FLR exchange rate rather than as a price feed. */
const SFLR = '0x12e605bc104e93b45e1ad99f9e555f659051c2bb';

/**
 * The verified token allowlist now lives in `flareTokens.ts` — the transaction
 * ledger needs exactly the same answer to "which contracts do we trust", and
 * two copies of a security control is one copy too many.
 */

/* ---------------------------------------------------------------- decoding --- */

const Q96 = 1n << 96n;

function word(data: string, index: number): string {
  return data.slice(2 + index * 64, 2 + (index + 1) * 64);
}

function wordAsBigInt(data: string, index: number): bigint {
  return BigInt(`0x${word(data, index)}`);
}

/**
 * Reads a word as a signed integer.
 *
 * The ABI sign-extends `int24` across the whole 256-bit word, so masking at 24
 * bits — the obvious thing to do — turns `-887272` into 1.15e77. That bug is
 * not cosmetic: it made every full-range position read as out of range with
 * zero amounts, which is a plausible-looking answer and therefore the worst
 * kind of wrong.
 */
function wordAsSigned(data: string, index: number): bigint {
  const raw = wordAsBigInt(data, index);
  return raw >= 1n << 255n ? raw - (1n << 256n) : raw;
}

function wordAsAddress(data: string, index: number): string {
  return `0x${word(data, index).slice(24)}`;
}

function padAddress(address: string): string {
  return address.replace(/^0x/, '').toLowerCase().padStart(64, '0');
}

function padNumber(value: bigint | number): string {
  return BigInt(value).toString(16).padStart(64, '0');
}

/** Scales a raw integer amount to whole tokens without losing the integer part. */
function scale(raw: bigint, decimals: number): number {
  const base = 10n ** BigInt(decimals);
  return Number(raw / base) + Number(raw % base) / Number(base);
}

/**
 * `sqrt(1.0001^tick) * 2^96`, as Uniswap's `TickMath.getSqrtRatioAtTick`.
 *
 * Transcribed from the reference implementation rather than computed in
 * floating point: the amounts below divide by this value, and a float `**`
 * loses enough precision at wide ranges to move the last several significant
 * digits of a position's token amounts.
 */
const TICK_MULTIPLIERS: [bigint, bigint][] = [
  [0x2n, 0xfff97272373d413259a46990580e213an],
  [0x4n, 0xfff2e50f5f656932ef12357cf3c7fdccn],
  [0x8n, 0xffe5caca7e10e4e61c3624eaa0941cd0n],
  [0x10n, 0xffcb9843d60f6159c9db58835c926644n],
  [0x20n, 0xff973b41fa98c081472e6896dfb254c0n],
  [0x40n, 0xff2ea16466c96a3843ec78b326b52861n],
  [0x80n, 0xfe5dee046a99a2a811c461f1969c3053n],
  [0x100n, 0xfcbe86c7900a88aedcffc83b479aa3a4n],
  [0x200n, 0xf987a7253ac413176f2b074cf7815e54n],
  [0x400n, 0xf3392b0822b70005940c7a398e4b70f3n],
  [0x800n, 0xe7159475a2c29b7443b29c7fa6e889d9n],
  [0x1000n, 0xd097f3bdfd2022b8845ad8f792aa5825n],
  [0x2000n, 0xa9f746462d870fdf8a65dc1f90e061e5n],
  [0x4000n, 0x70d869a156d2a1b890bb3df62baf32f7n],
  [0x8000n, 0x31be135f97d08fd981231505542fcfa6n],
  [0x10000n, 0x9aa508b5b7a84e1c677de54f3e99bc9n],
  [0x20000n, 0x5d6af8dedb81196699c329225ee604n],
  [0x40000n, 0x2216e584f5fa1ea926041bedfe98n],
  [0x80000n, 0x48a170391f7dc42444e8fa2n],
];

function sqrtRatioAtTick(tick: bigint): bigint {
  const abs = tick < 0n ? -tick : tick;
  let ratio =
    (abs & 0x1n) !== 0n
      ? 0xfffcb933bd6fad37aa2d162d1a594001n
      : 0x100000000000000000000000000000000n;
  for (const [bit, multiplier] of TICK_MULTIPLIERS) {
    if ((abs & bit) !== 0n) ratio = (ratio * multiplier) >> 128n;
  }
  if (tick > 0n) ratio = ((1n << 256n) - 1n) / ratio;
  return (ratio >> 32n) + (ratio % (1n << 32n) === 0n ? 0n : 1n);
}

/**
 * The two token amounts a position would return if closed at the current price.
 *
 * Three cases, and which one applies is the whole story of a V3 position:
 * below the range it is entirely token0, above it entirely token1, and only
 * inside the range does it hold both and earn fees.
 */
function positionAmounts(
  liquidity: bigint,
  sqrtPrice: bigint,
  sqrtLower: bigint,
  sqrtUpper: bigint
): [bigint, bigint] {
  const [lower, upper] =
    sqrtLower > sqrtUpper ? [sqrtUpper, sqrtLower] : [sqrtLower, sqrtUpper];
  if (liquidity === 0n || lower === 0n) return [0n, 0n];
  if (sqrtPrice <= lower) {
    return [(liquidity * Q96 * (upper - lower)) / (lower * upper), 0n];
  }
  if (sqrtPrice < upper) {
    return [
      (liquidity * Q96 * (upper - sqrtPrice)) / (sqrtPrice * upper),
      (liquidity * (sqrtPrice - lower)) / Q96,
    ];
  }
  return [0n, (liquidity * (upper - lower)) / Q96];
}

/* ------------------------------------------------------------------- rpc --- */

async function call(to: string, data: string): Promise<string | null> {
  try {
    const result = await flareRpc('eth_call', [{ to, data }, 'latest']);
    return typeof result === 'string' && result.startsWith('0x') && result.length > 2
      ? result
      : null;
  } catch {
    return null;
  }
}

/** Position manager → factory. Managers never change factory, so cache forever. */
const factoryCache = new Map<string, string | null>();

async function factoryOf(manager: string): Promise<string | null> {
  const cached = factoryCache.get(manager);
  if (cached !== undefined) return cached;
  const raw = await call(manager, SELECTOR.factory);
  const factory = raw && raw.length >= 66 ? wordAsAddress(raw, 0) : null;
  factoryCache.set(manager, factory);
  return factory;
}

/** Pool addresses are deterministic per (token0, token1, fee); cache per process. */
const poolCache = new Map<string, string | null>();

async function poolFor(
  factory: string,
  token0: string,
  token1: string,
  fee: bigint
): Promise<string | null> {
  const key = `${factory}:${token0}:${token1}:${fee}`;
  const cached = poolCache.get(key);
  if (cached !== undefined) return cached;
  const raw = await call(
    factory,
    `${SELECTOR.getPool}${padAddress(token0)}${padAddress(token1)}${padNumber(fee)}`
  );
  const pool = raw && raw.length >= 66 ? wordAsAddress(raw, 0) : null;
  const resolved = pool && /[1-9a-f]/.test(pool.slice(2)) ? pool : null;
  poolCache.set(key, resolved);
  return resolved;
}

/* ----------------------------------------------------------------- pricing --- */

/**
 * How many FLR one sFLR share redeems for right now, or `null` if the node
 * would not answer.
 *
 * Exported because the cost-basis engine needs it for the same reason this file
 * does: sFLR is a share whose worth drifts upward as staking rewards accrue, so
 * counting shares as if they were FLR understates the position by however much
 * yield has built up — currently around ten percent and growing.
 */
export async function readSflrRate(): Promise<number | null> {
  const raw = await call(SFLR, `${SELECTOR.pooledFlrByShares}${padNumber(10n ** 18n)}`);
  if (!raw) return null;
  const rate = scale(BigInt(raw), 18);
  return rate > 0 ? rate : null;
}

interface PriceBook {
  usd(coinId: string): number | null;
  sflrRate: number;
}

async function loadPrices(): Promise<PriceBook> {
  const coinIds = Array.from(
    new Set(
      Object.values(FLARE_TOKENS)
        .map((spec) => spec.coinId)
        .filter((id): id is string => id !== null)
    )
  );

  const [quotes, sflrRateRaw] = await Promise.all([
    fetchCryptoQuotes(coinIds.map((id) => ({ symbol: id.toUpperCase(), feedId: id }))).catch(
      () => null
    ),
    call(SFLR, `${SELECTOR.pooledFlrByShares}${padNumber(10n ** 18n)}`),
  ]);

  const sflrRate = sflrRateRaw ? scale(BigInt(sflrRateRaw), 18) : 1;

  return {
    usd(coinId) {
      const quote = quotes?.quotes.get(
        cryptoQuoteKey({ symbol: coinId.toUpperCase(), feedId: coinId })
      );
      return quote?.price ?? null;
    },
    sflrRate: sflrRate > 0 ? sflrRate : 1,
  };
}

function valueOf(spec: FlareTokenSpec, amount: number, prices: PriceBook): number | null {
  if (spec.coinId === null) return null;
  const price = prices.usd(spec.coinId);
  if (price === null) return null;
  const adjusted = spec.rate === 'sflr' ? amount * prices.sflrRate : amount;
  return adjusted * price;
}

/* ---------------------------------------------------------------- reading --- */

interface RawPosition {
  tokenId: bigint;
  token0: string;
  token1: string;
  fee: bigint;
  tickLower: bigint;
  tickUpper: bigint;
  liquidity: bigint;
  owed0: bigint;
  owed1: bigint;
}

/**
 * `positions(uint256)` returns, in order:
 * nonce, operator, token0, token1, fee, tickLower, tickUpper, liquidity,
 * feeGrowthInside0LastX128, feeGrowthInside1LastX128, tokensOwed0, tokensOwed1.
 */
function decodePosition(tokenId: bigint, data: string): RawPosition | null {
  if (data.length < 2 + 12 * 64) return null;
  return {
    tokenId,
    token0: wordAsAddress(data, 2),
    token1: wordAsAddress(data, 3),
    fee: wordAsBigInt(data, 4),
    tickLower: wordAsSigned(data, 5),
    tickUpper: wordAsSigned(data, 6),
    liquidity: wordAsBigInt(data, 7),
    owed0: wordAsBigInt(data, 10),
    owed1: wordAsBigInt(data, 11),
  };
}

async function readManager(
  manager: { label: string; address: string },
  hexAddress: string
): Promise<RawPosition[]> {
  const balanceRaw = await call(
    manager.address,
    `${SELECTOR.balanceOf}${padAddress(hexAddress)}`
  );
  if (!balanceRaw) return [];
  const count = wordAsBigInt(balanceRaw, 0);
  // A wallet that has been airdrop-spammed can hold a lot of these. Cap the
  // enumeration so one address cannot make the page hang; 60 is far beyond any
  // real LP's position count.
  const limit = count > 60n ? 60n : count;

  const positions: RawPosition[] = [];
  for (let index = 0n; index < limit; index += 1n) {
    const idRaw = await call(
      manager.address,
      `${SELECTOR.tokenOfOwnerByIndex}${padAddress(hexAddress)}${padNumber(index)}`
    );
    if (!idRaw) continue;
    const tokenId = wordAsBigInt(idRaw, 0);
    const data = await call(manager.address, `${SELECTOR.positions}${padNumber(tokenId)}`);
    if (!data) continue;
    const decoded = decodePosition(tokenId, data);
    if (decoded) positions.push(decoded);
  }
  return positions;
}

/** Amounts are only meaningful next to a live price, so slot0 is required. */
async function resolvePosition(
  raw: RawPosition,
  manager: { label: string; address: string },
  prices: PriceBook
): Promise<FlarePoolPosition | null> {
  const spec0 = FLARE_TOKENS[raw.token0];
  const spec1 = FLARE_TOKENS[raw.token1];
  const verified = Boolean(spec0 && spec1);

  const factory = await factoryOf(manager.address);
  const pool = factory
    ? await poolFor(factory, raw.token0, raw.token1, raw.fee)
    : null;
  const slot0 = pool ? await call(pool, SELECTOR.slot0) : null;
  if (!slot0) return null;

  const sqrtPrice = wordAsBigInt(slot0, 0);
  const currentTick = wordAsSigned(slot0, 1);
  const [amount0Raw, amount1Raw] = positionAmounts(
    raw.liquidity,
    sqrtPrice,
    sqrtRatioAtTick(raw.tickLower),
    sqrtRatioAtTick(raw.tickUpper)
  );

  const side = (
    address: string,
    spec: FlareTokenSpec | undefined,
    amountRaw: bigint,
    owedRaw: bigint
  ): FlarePoolToken => {
    // Unrecognised tokens carry no decimals we trust either, so the amount is
    // meaningless as well as the label. Report zero rather than a number scaled
    // by a guess.
    if (!spec || !verified) {
      return { address, symbol: null, amount: 0, fees: 0, valueUsd: null };
    }
    const amount = scale(amountRaw + owedRaw, spec.decimals);
    return {
      address,
      symbol: spec.symbol,
      amount,
      fees: scale(owedRaw, spec.decimals),
      valueUsd: valueOf(spec, amount, prices),
    };
  };

  const token0 = side(raw.token0, spec0, amount0Raw, raw.owed0);
  const token1 = side(raw.token1, spec1, amount1Raw, raw.owed1);

  // A position is only worth a dollar figure when *both* sides can be priced.
  // Half a position priced is not a smaller number, it is a wrong one.
  const valueUsd =
    verified && token0.valueUsd !== null && token1.valueUsd !== null
      ? token0.valueUsd + token1.valueUsd
      : null;

  return {
    tokenId: raw.tokenId.toString(),
    venue: manager.label,
    feePct: Number(raw.fee) / 10_000,
    token0,
    token1,
    inRange: currentTick >= raw.tickLower && currentTick < raw.tickUpper,
    tickLower: Number(raw.tickLower),
    tickUpper: Number(raw.tickUpper),
    currentTick: Number(currentTick),
    valueUsd,
    verified,
  };
}

/** Everything one address holds, or an `error` if the address could not be read. */
async function readAddress(
  target: { walletId: string; label: string; address: string },
  prices: PriceBook
): Promise<FlarePoolWallet> {
  const hexAddress = evmHexBody(target.address);
  const empty = {
    ...target,
    positions: [] as FlarePoolPosition[],
    closedCount: 0,
    valueUsd: 0,
  };
  if (!hexAddress) return { ...empty, error: 'Not a valid Flare address' };

  try {
    const raws = (
      await Promise.all(
        POSITION_MANAGERS.map((manager) =>
          readManager(manager, hexAddress).then((positions) =>
            positions.map((position) => ({ position, manager }))
          )
        )
      )
    ).flat();

    let closedCount = 0;
    const open: typeof raws = [];
    for (const entry of raws) {
      const { liquidity, owed0, owed1 } = entry.position;
      if (liquidity === 0n && owed0 === 0n && owed1 === 0n) closedCount += 1;
      else open.push(entry);
    }

    const resolved = (
      await Promise.all(open.map((entry) => resolvePosition(entry.position, entry.manager, prices)))
    ).filter((position): position is FlarePoolPosition => position !== null);

    // Verified first, then by value — an LP wants their live money at the top,
    // not whichever NFT happened to be minted first.
    resolved.sort((a, b) => {
      if (a.verified !== b.verified) return a.verified ? -1 : 1;
      return (b.valueUsd ?? 0) - (a.valueUsd ?? 0);
    });

    return {
      ...target,
      positions: resolved,
      closedCount,
      valueUsd: resolved.reduce((sum, position) => sum + (position.valueUsd ?? 0), 0),
      error: null,
    };
  } catch (error) {
    return { ...empty, error: (error as Error).message };
  }
}

function summarise(wallets: FlarePoolWallet[]): FlarePoolsOverview {
  const unvalued = new Set<string>();
  let unverifiedCount = 0;
  for (const wallet of wallets) {
    for (const position of wallet.positions) {
      if (!position.verified) {
        unverifiedCount += 1;
        continue;
      }
      for (const token of [position.token0, position.token1]) {
        if (token.symbol && token.valueUsd === null && token.amount > 0) {
          unvalued.add(token.symbol);
        }
      }
    }
  }
  return {
    wallets,
    unvaluedSymbols: Array.from(unvalued).sort(),
    unverifiedCount,
    error: null,
  };
}

/* ----------------------------------------------------------------- entries --- */

export const EMPTY_FLARE_POOLS: FlarePoolsOverview = {
  wallets: [],
  unvaluedSymbols: [],
  unverifiedCount: 0,
  error: null,
};

/** Every Flare address this owner has connected, and its LP positions. */
export async function readFlarePools(owner: Owner): Promise<FlarePoolsOverview> {
  try {
    const wallets = await dbWallets.fetch(
      { ...owner.filter, chain: 'flare' },
      { limit: 20 }
    );
    if (wallets.length === 0) return EMPTY_FLARE_POOLS;

    const prices = await loadPrices();
    const read = await Promise.all(
      wallets.map((wallet) =>
        readAddress(
          {
            walletId: String(wallet._id),
            label: wallet.label || 'Flare wallet',
            address: wallet.address,
          },
          prices
        )
      )
    );
    return summarise(read);
  } catch (error) {
    return { ...EMPTY_FLARE_POOLS, error: (error as Error).message };
  }
}

/**
 * LP positions as ordinary wallet rows, so they reach net worth the same way
 * every other balance does — no special casing in `computePortfolio`, and
 * deletion of the wallet removes them with everything else.
 *
 * Only verified, priceable tokens are emitted. An unrecognised token is not a
 * row with a null price; it is not a row at all. See the file header.
 *
 * Returns `[]` rather than throwing: this runs inside wallet sync, and a DEX
 * that times out must not make the wallet look unreadable.
 */
export async function readFlarePoolWalletRows(address: string): Promise<WalletAsset[]> {
  const hexAddress = evmHexBody(address);
  if (!hexAddress) return [];

  try {
    const prices = await loadPrices();
    const wallet = await readAddress(
      { walletId: '', label: '', address },
      prices
    );

    const rows: WalletAsset[] = [];
    for (const position of wallet.positions) {
      if (!position.verified) continue;
      const pair = `${position.token0.symbol}/${position.token1.symbol}`;
      for (const [index, token] of [position.token0, position.token1].entries()) {
        const spec = FLARE_TOKENS[token.address];
        if (!spec?.coinId || !(token.amount > 1e-9)) continue;
        const quantity = spec.rate === 'sflr' ? token.amount * prices.sflrRate : token.amount;
        rows.push({
          chainAsset: `flare:v3:${position.tokenId}:${index}`,
          // The priced symbol, not the wrapper's: sFLR converts to FLR and
          // WFLR *is* FLR, so both rows say FLR and group with the rest.
          symbol: spec.rate === 'sflr' ? 'FLR' : spec.symbol,
          name: `${pair} liquidity on ${position.venue}`,
          coinId: spec.coinId,
          quantity,
        });
      }
    }
    return rows;
  } catch (error) {
    console.warn('[flarePools] LP balance read failed', (error as Error).message);
    return [];
  }
}
