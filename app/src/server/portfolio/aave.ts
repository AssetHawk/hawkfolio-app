/**
 * Aave v3 on Ethereum — read-only.
 *
 * The fifth invisible layer in this app, after Flare validator stake, FAsset
 * collateral pools, V3 liquidity and Proton Loan. Same structural reason every
 * time: supplied tokens are held by the pool, not by the account, so
 * `fetchEvmBalances` returns zero for them and a closed position looks exactly
 * like a large one.
 *
 * ## Nothing here is hardcoded except one address
 *
 * The only address written down is the `PoolAddressesProvider`, and it is
 * verified by what it answers: `getPool()` must return
 * `0x87870bca…`, which is independently in `ethereumRules.ts`'s registry after
 * being checked against the explorer. Everything else — the pool, the data
 * provider, the 67 reserve addresses, their symbols and decimals — is read from
 * the chain at runtime. That is the `flarePools.ts` rule (read the factory from
 * the manager, never hardcode both) applied to a protocol with far more moving
 * parts, and it means a governance vote that adds a reserve needs no code change
 * here.
 *
 * ## Why the reserve registry could not be trusted, with a number
 *
 * The first live reconciliation against a real Aave account is the reason this
 * file reads the pool's own reserve list rather than intersecting with
 * `ETHEREUM_TOKENS`. Restricted to that registry, the per-reserve reading
 * accounted for **all of the account's collateral but only part of its debt**.
 * The missing part was GHO — Aave's own stablecoin, which barely exists
 * outside Aave borrowings and would never have appeared on a hand-written list
 * of majors.
 *
 * Collateral erring low and debt erring low are not symmetric mistakes. A
 * missed deposit makes someone poorer on screen than they are, which they will
 * notice and complain about. A missed loan makes them *richer*, silently, and
 * the number that is wrong is the one they might make a decision on. So the
 * reserve list is read from the protocol, and GHO is now on the registry too.
 *
 * With both fixes, collateral and debt each reconcile to **100.00%** of Aave's
 * own `getUserAccountData` aggregate on that account.
 *
 * ## The bitmap is what makes this affordable
 *
 * 67 reserves would be 67 keyless `eth_call`s per wallet per sync. One call to
 * `getUserConfiguration` says which reserves the user is actually in — six on
 * the verified account, and **none** for an address that has never touched
 * Aave, which short-circuits the whole read for almost every wallet this app
 * will ever see. See `decodeUserConfiguration`.
 *
 * ## Two entry points, and why they read differently
 *
 * `readAaveWalletRows` runs inside wallet sync. It wants quantities only — the
 * shared quote layer prices them afterwards, alongside every other holding, so
 * the dashboard total is internally consistent.
 *
 * `readEthereumDefi` backs `/defi/ethereum`. It asks for Aave's *own* oracle
 * price per reserve, because that page shows a health factor and the oracle is
 * what decides liquidation. The two therefore disagree by a cent or two, on
 * purpose, and the page says so. See `AaveReserveDetail`.
 *
 * The health factor is displayed as of slice 72, with a visible read timestamp
 * and wording that is neither a warning nor an all-clear — see `EthereumPage`.
 * `null` means "no borrowings", never "unknown".
 *
 * Watch-only, like everything else: `eth_call` only, nothing signs.
 */

import { ETHEREUM_TOKENS, ethereumRpc, type WalletAsset } from './chains';
import { dbWallets } from './db';
import { recordAndReadDefiHistory } from './defiHistory';
import type { Owner } from './owner';
import type { WalletDebt } from './protonLoan';
import type {
  AaveWalletPosition,
  DefiSnapshotAsset,
  EthereumDefiOverview,
} from '@/shared/portfolio';
import {
  decodeAccountSummary,
  decodeAddressArray,
  decodeString,
  decodeUserConfiguration,
  decodeUserReserve,
  padAddress,
  wordAsAddress,
  wordAsBigInt,
  type AaveAccountSummary,
} from './aaveMath';

/**
 * The one hardcoded address, and the only one that needs to be. Verified by
 * `getPool()` → `0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2`, the pool address
 * already checked against the explorer for the ledger's contract registry.
 */
const ADDRESSES_PROVIDER = '0x2f39d218133afab8f2b819b1066c7e434ad94e9e';

const SELECTOR = {
  /** `getPool() -> address` on the addresses provider. */
  getPool: '0x026b1d5f',
  /** `getPoolDataProvider() -> address` on the addresses provider. */
  getPoolDataProvider: '0xe860accb',
  /** `getReservesList() -> address[]` on the pool. Index in this array is the reserve id. */
  getReservesList: '0xd1946dbc',
  /** `getUserConfiguration(address) -> uint256` on the pool. */
  getUserConfiguration: '0x4417a583',
  /** `getUserAccountData(address) -> 6 words` on the pool. */
  getUserAccountData: '0xbf92857c',
  /** `getUserReserveData(address,address) -> 9 words` on the data provider. */
  getUserReserveData: '0x28dd2d01',
  /** ERC-20 `symbol()` / `decimals()`, for reserves outside our registry. */
  symbol: '0x95d89b41',
  decimals: '0x313ce567',
  /** `getPriceOracle() -> address` on the addresses provider. */
  getPriceOracle: '0xfca513a8',
  /** `getAssetPrice(address) -> uint256` on the oracle, in the 8-decimal USD base. */
  getAssetPrice: '0xb3596f07',
} as const;

/**
 * Below this a row is a rounding remainder rather than a position. Aave leaves
 * sub-wei aToken dust behind on a full withdrawal, and a row reading
 * "0.000000 USDC supplied" is noise that makes a real position harder to see.
 * Unit-scaled rather than USD-scaled because this runs inside a sync that has no
 * prices, exactly as in `protonLoan.ts`.
 */
const DUST_UNITS = 1e-9;

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

async function call(to: string, data: string): Promise<string | null> {
  try {
    const result = await ethereumRpc('eth_call', [{ to, data }, 'latest']);
    return typeof result === 'string' && result.startsWith('0x') && result.length > 2
      ? result
      : null;
  } catch {
    // A revert is a legitimate answer here — asking for a reserve that isn't one
    // reverts rather than returning zeros — so this must not throw upward.
    return null;
  }
}

/* -------------------------------------------------------- protocol caching --- */

interface Deployment {
  pool: string;
  dataProvider: string;
  oracle: string;
  reserves: string[];
}

/**
 * The deployment shape changes only by governance vote, so it is resolved once
 * per process rather than once per sync. A stale reserve list would show up as a
 * *new* reserve being missed, never as a wrong number for a known one, and a
 * process here does not live long enough for that to matter.
 */
let deployment: Deployment | null = null;

async function resolveDeployment(): Promise<Deployment | null> {
  if (deployment) return deployment;

  const [poolRaw, providerRaw, oracleRaw] = await Promise.all([
    call(ADDRESSES_PROVIDER, SELECTOR.getPool),
    call(ADDRESSES_PROVIDER, SELECTOR.getPoolDataProvider),
    call(ADDRESSES_PROVIDER, SELECTOR.getPriceOracle),
  ]);
  if (!poolRaw || !providerRaw) return null;

  const pool = wordAsAddress(poolRaw, 0);
  const dataProvider = wordAsAddress(providerRaw, 0);
  // Not fatal if it doesn't answer: the oracle is only needed to value the
  // per-reserve rows on the DeFi page. The sync path never asks for a price.
  const oracle = oracleRaw ? wordAsAddress(oracleRaw, 0) : ZERO_ADDRESS;

  const listRaw = await call(pool, SELECTOR.getReservesList);
  const reserves = listRaw ? decodeAddressArray(listRaw) : [];
  if (reserves.length === 0) return null;

  deployment = { pool, dataProvider, oracle, reserves };
  return deployment;
}

interface TokenMeta {
  symbol: string;
  decimals: number;
  /** Absent when we have no price feed for it — the quantity is still real. */
  coinId?: string;
}

const REGISTRY: Record<string, TokenMeta> = Object.fromEntries(
  ETHEREUM_TOKENS.map((t) => [
    t.address.toLowerCase(),
    { symbol: t.symbol, decimals: t.decimals, coinId: t.coinId },
  ])
);

/** Reserve address → metadata. Immutable per address, so cached for the process. */
const metaCache = new Map<string, TokenMeta | null>();

/**
 * Metadata for a reserve, preferring our own registry.
 *
 * Reading `symbol()` off an arbitrary contract is the thing `flarePools.ts`
 * refuses to do, and for good reason — four airdropped phishing positions on
 * that account carried attacker domains as token names. **An Aave reserve is a
 * different case and the difference is worth being explicit about:** a token
 * cannot become a reserve without an Aave governance vote, so this list is
 * curated by someone, at real cost, and is not attacker-controlled. That is what
 * makes reading its symbol acceptable where reading a random ERC-20's is not.
 *
 * The registry still wins when it has an entry, because that is where the price
 * feed comes from. A reserve we don't know gets its on-chain symbol and **no
 * `coinId`** — real quantity, no dollar value, which the rest of the app already
 * knows how to say.
 */
async function metaFor(reserve: string): Promise<TokenMeta | null> {
  const known = REGISTRY[reserve];
  if (known) return known;

  const cached = metaCache.get(reserve);
  if (cached !== undefined) return cached;

  const [symbolRaw, decimalsRaw] = await Promise.all([
    call(reserve, SELECTOR.symbol),
    call(reserve, SELECTOR.decimals),
  ]);
  const symbol = symbolRaw ? decodeString(symbolRaw) : '';
  const decimals = decimalsRaw ? Number(wordAsBigInt(decimalsRaw, 0)) : NaN;

  const meta =
    symbol && Number.isInteger(decimals) && decimals >= 0 && decimals <= 36
      ? { symbol, decimals }
      : null;
  metaCache.set(reserve, meta);
  return meta;
}

/* ------------------------------------------------------------------ result --- */

/**
 * One reserve the account is in, with quantities that are exact and a price
 * that is Aave's own.
 *
 * **Why the oracle rather than Hawkfolio's price feed.** This is the same
 * argument `protonLoan.ts` and `/defi/xpr` already make: the oracle is what
 * decides liquidation, so it is the only price a health factor can honestly be
 * built on, and it is the price the aggregate on this page is quoted in. Using
 * our own CoinGecko quote here would make the per-reserve rows disagree with the
 * total sitting directly above them, and would put a reassuring number next to a
 * margin call. Net worth still values the same positions with the app's own
 * feed — a cent or two of disagreement between this page and the dashboard is
 * expected and is stated on the page.
 */
export interface AaveReserveDetail {
  /** The underlying token's address — the reserve's identity. */
  reserve: string;
  symbol: string;
  /** Supplied and borrowed amounts in token units, exact. */
  supplied: number;
  debt: number;
  /** Whether Aave is counting the supplied amount as collateral. */
  usedAsCollateral: boolean;
  /** Aave oracle price, USD. Null when the oracle didn't answer. */
  priceUsd: number | null;
  suppliedUsd: number | null;
  debtUsd: number | null;
  /**
   * Whether Hawkfolio has its own price feed for this token. False means the
   * quantity is real but net worth cannot value it, which the page says plainly
   * rather than quietly showing a dash.
   */
  hasOwnFeed: boolean;
}

/**
 * Aave's oracle price for one reserve, in the 8-decimal USD base.
 *
 * Only called from the page path. The sync path deliberately never asks: it has
 * no prices anywhere and gets them from the shared quote layer afterwards.
 */
async function oraclePrice(oracle: string, reserve: string): Promise<number | null> {
  if (oracle === ZERO_ADDRESS) return null;
  const raw = await call(oracle, SELECTOR.getAssetPrice + padAddress(reserve));
  if (!raw) return null;
  const price = Number(wordAsBigInt(raw, 0)) / 1e8;
  return price > 0 ? price : null;
}

export interface AavePosition {
  summary: AaveAccountSummary;
  /** One row per reserve the account is actually in, in reserve-id order. */
  reserves: AaveReserveDetail[];
  assets: WalletAsset[];
  debts: WalletDebt[];
  /**
   * Reserves the account is in that we could not name or price. Counted so the
   * UI can admit the gap instead of implying the position is fully covered.
   */
  unknownReserves: number;
}

const EMPTY_SUMMARY: AaveAccountSummary = {
  collateralUsd: 0,
  debtUsd: 0,
  availableBorrowsUsd: 0,
  liquidationThresholdPct: 0,
  ltvPct: 0,
  healthFactor: null,
};

const EMPTY: AavePosition = {
  summary: EMPTY_SUMMARY,
  reserves: [],
  assets: [],
  debts: [],
  unknownReserves: 0,
};

/**
 * One account's Aave position, as rows the portfolio can add up.
 *
 * **Both sides or neither**, the rule `protonLoan.ts` set: deposits and debts
 * are returned together and must be stored together. An account that supplied
 * $2M and borrowed $600k would, if only the debt landed, read as far poorer
 * than the truth.
 *
 * **No double counting with the balance sweep.** Supplied tokens live in
 * aTokens at addresses that are not on `ETHEREUM_TOKENS`, so `fetchEvmBalances`
 * cannot see them and cannot claim them twice. Borrowed tokens *are* in the
 * liquid balance already — that is the point of borrowing — and what is missing
 * from the sweep is the obligation to give them back, which is what the debt row
 * is.
 *
 * Returns empty on failure rather than throwing: this runs inside wallet sync,
 * and an Aave read that times out must not make an Ethereum wallet whose plain
 * balances came back fine look unreadable.
 */
export async function readAavePosition(
  address: string,
  { withPrices = false }: { withPrices?: boolean } = {}
): Promise<AavePosition> {
  const deploy = await resolveDeployment();
  if (!deploy) {
    console.warn('[aave] could not resolve the v3 deployment; skipping');
    return EMPTY;
  }

  const user = padAddress(address);

  const configRaw = await call(deploy.pool, SELECTOR.getUserConfiguration + user);
  if (!configRaw) return EMPTY;

  const used = decodeUserConfiguration(wordAsBigInt(configRaw, 0), deploy.reserves.length);
  // The common case, and the reason the bitmap is read first: an address that
  // has never used Aave costs exactly one call and stops here.
  if (used.length === 0) return EMPTY;

  const summaryRaw = await call(deploy.pool, SELECTOR.getUserAccountData + user);
  const summary = summaryRaw ? decodeAccountSummary(summaryRaw) : EMPTY_SUMMARY;

  const reserveRows: AaveReserveDetail[] = [];
  const assets: WalletAsset[] = [];
  const debts: WalletDebt[] = [];
  let unknownReserves = 0;

  for (const use of used) {
    const reserve = deploy.reserves[use.index];
    if (!reserve) continue;

    const meta = await metaFor(reserve);
    if (!meta) {
      unknownReserves++;
      continue;
    }

    const raw = await call(
      deploy.dataProvider,
      SELECTOR.getUserReserveData + padAddress(reserve) + user
    );
    if (!raw) {
      unknownReserves++;
      continue;
    }

    const { supplied, debt, usedAsCollateral } = decodeUserReserve(raw, meta.decimals);

    if (withPrices && (supplied > DUST_UNITS || debt > DUST_UNITS)) {
      const priceUsd = await oraclePrice(deploy.oracle, reserve);
      reserveRows.push({
        reserve,
        symbol: meta.symbol,
        supplied,
        debt,
        usedAsCollateral,
        priceUsd,
        suppliedUsd: priceUsd === null ? null : supplied * priceUsd,
        debtUsd: priceUsd === null ? null : debt * priceUsd,
        hasOwnFeed: Boolean(meta.coinId),
      });
    }

    if (supplied > DUST_UNITS) {
      if (meta.coinId) {
        assets.push({
          // Namespaced so it can never collide with the sweep's row for the
          // same token: holding USDC and supplying USDC are two positions.
          chainAsset: `aave:${reserve}`,
          symbol: meta.symbol,
          name: `${meta.symbol} supplied to Aave v3`,
          coinId: meta.coinId,
          quantity: supplied,
        });
      } else {
        unknownReserves++;
      }
    }

    if (debt > DUST_UNITS) {
      debts.push({
        chainAsset: `aave:${reserve}`,
        symbol: meta.symbol,
        name: `${meta.symbol} borrowed from Aave v3`,
        coinId: meta.coinId,
        protocol: 'Aave v3',
        quantity: debt,
      });
      if (!meta.coinId) unknownReserves++;
    }
  }

  return { summary, reserves: reserveRows, assets, debts, unknownReserves };
}

/**
 * The wallet-sync entry point. Swallows failures for the reason above.
 */
export async function readAaveWalletRows(
  address: string
): Promise<{ assets: WalletAsset[]; debts: WalletDebt[]; unknownReserves: number }> {
  try {
    const position = await readAavePosition(address);
    return {
      assets: position.assets,
      debts: position.debts,
      unknownReserves: position.unknownReserves,
    };
  } catch (error) {
    console.warn('[aave] position read failed', (error as Error).message);
    return { assets: [], debts: [], unknownReserves: 0 };
  }
}

/* ------------------------------------------------------------- page entry --- */

/**
 * Every connected Ethereum address's Aave v3 position, priced by Aave's oracle.
 *
 * Read fresh on every call, never cached server-side — the strongest case of the
 * rule the Flare and XPR readers already follow. This returns a health factor,
 * and a stale health factor is the single most dangerous number this app can
 * print. The client caches for a short window instead, and the page shows how
 * old the read is so a cached one is never mistaken for a live one.
 *
 * A failure is attached to the position it belongs to rather than thrown: one
 * address whose read timed out must not blank out another address whose position
 * came back fine.
 */
export async function readEthereumDefi(owner: Owner): Promise<EthereumDefiOverview> {
  const wallets = await dbWallets.fetch({ ...owner.filter, chain: 'ethereum' }, { limit: 20 });

  const positions: AaveWalletPosition[] = [];
  // Sequential on purpose. Every reserve costs two keyless `eth_call`s against
  // the same two endpoints the whole app shares, and fanning twenty addresses
  // out at once is how a shared RPC budget turns into rate limiting.
  for (const wallet of wallets) {
    const base = {
      walletId: wallet._id.toString(),
      label: wallet.label,
      address: wallet.address,
    };
    try {
      const position = await readAavePosition(wallet.address, { withPrices: true });
      positions.push({
        ...base,
        reserves: position.reserves,
        collateralUsd: position.summary.collateralUsd,
        debtUsd: position.summary.debtUsd,
        availableBorrowsUsd: position.summary.availableBorrowsUsd,
        ltvPct: position.summary.ltvPct,
        liquidationThresholdPct: position.summary.liquidationThresholdPct,
        healthFactor: position.summary.healthFactor,
        unknownReserves: position.unknownReserves,
        error: null,
      });
    } catch (error) {
      positions.push({
        ...base,
        reserves: [],
        collateralUsd: 0,
        debtUsd: 0,
        availableBorrowsUsd: 0,
        ltvPct: 0,
        liquidationThresholdPct: 0,
        healthFactor: null,
        unknownReserves: 0,
        error: (error as Error).message || 'Could not read this address on Aave.',
      });
    }
  }

  return {
    positions,
    history: await recordAndReadDefiHistory(owner, 'ethereum', aaveSnapshotAssets(positions)),
    countedInNetWorth: true,
    priceSource: "Aave's own price oracle",
    readAt: new Date().toISOString(),
  };
}

/**
 * Today's point: one row per reserve, holding **supplied minus debt**.
 *
 * Netting is the whole reason this is recorded per reserve rather than as one
 * dollar figure. Borrowing USDC against ETH does not make you richer, and a
 * gross series would show the day you borrowed as a jump in "from more tokens".
 * Net position is the quantity that actually grew or shrank, and it goes
 * negative on a reserve you only owe — which is correct, and which the growth
 * arithmetic handles without a special case.
 *
 * Reserves are summed across addresses by symbol, because the growth split is a
 * statement about the owner's position on Aave, not about one address's slice of
 * it. Aave's oracle price is used rather than Hawkfolio's feed, matching every
 * other dollar figure on this page.
 *
 * Returns null — meaning "do not record" — when any address failed to read or
 * carried an unidentified reserve. A day missing one reserve is later
 * indistinguishable from a day that reserve was closed, which is precisely the
 * misreading a growth panel must never produce.
 */
function aaveSnapshotAssets(positions: AaveWalletPosition[]): DefiSnapshotAsset[] | null {
  if (positions.some((position) => position.error !== null || position.unknownReserves > 0)) {
    return null;
  }

  const bySymbol = new Map<string, DefiSnapshotAsset>();
  for (const position of positions) {
    for (const reserve of position.reserves) {
      const existing = bySymbol.get(reserve.symbol);
      const quantity = reserve.supplied - reserve.debt;
      if (existing) {
        existing.quantity += quantity;
        // One address priced and another not cannot happen — same oracle, same
        // call — but if it did, the unpriced reading is the honest one to keep.
        if (reserve.priceUsd === null) existing.priceUsd = null;
      } else {
        bySymbol.set(reserve.symbol, {
          symbol: reserve.symbol,
          quantity,
          priceUsd: reserve.priceUsd,
        });
      }
    }
  }

  return [...bySymbol.values()];
}
