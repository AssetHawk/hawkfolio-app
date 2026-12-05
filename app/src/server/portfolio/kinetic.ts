/**
 * Kinetic Market on Flare — read-only.
 *
 * The seventh invisible layer, and structurally the same one as Aave: tokens
 * supplied to Kinetic are held by the kToken contract, not by the account, so
 * `fetchEvmBalances` reads zero for them and a large deposit looks exactly like
 * no deposit at all. Borrowed tokens are the mirror image — they *do* land in
 * the wallet and get swept as ordinary balances, so the obligation has to be
 * read here or the account reads as richer than it is.
 *
 * ## Compound V2, which decides how everything below is read
 *
 * Kinetic is a Compound V2 fork. Two consequences run through this file:
 *
 * 1. A market list lives on the Unitroller and is readable — `getAllMarkets()`.
 *    So, following the `aave.ts` rule, only the Unitrollers are written down
 *    and every kToken, underlying, symbol and decimal place is read from the
 *    chain. A governance vote that lists a new market needs no code change.
 * 2. A supplied balance is not stored. The account holds kTokens, and what
 *    they redeem for is `kTokenBalance × exchangeRate`. The exchange rate rises
 *    with interest, which is the entire yield — reading the kToken balance as
 *    if it were the underlying would understate a long-held deposit by exactly
 *    the interest it earned.
 *
 * ## Three markets, not one
 *
 * Kinetic runs a main market plus isolated markets whose collateral is
 * ring-fenced. All three enumerate identically, so they are read identically
 * and differ only in what the rows are called. Measured 2026-08-25:
 *
 *   | market | Unitroller   | markets                          |
 *   |--------|--------------|----------------------------------|
 *   | main   | 0x8041680F…  | kUSDC.E kUSDT kSFLR kWETH kFLRETH kUSDT0 kFLR |
 *   | FXRP   | 0x15F69897…  | isoUSDT0 isoFXRP isoSTXRP        |
 *   | JOULE  | 0xDcce91d4…  | isoUSDC isoJOULE isoFLR          |
 *
 * ## Why every market is polled rather than short-circuited
 *
 * `aave.ts` reads one bitmap and stops for an address that never touched the
 * protocol. Compound's analogue, `getAssetsIn`, is not the same thing: it lists
 * the markets an account *entered as collateral*, and a plain supply that never
 * called `enterMarkets` is not in it. Short-circuiting on it would silently
 * drop a deposit — the failure mode this file exists to prevent. Thirteen
 * `getAccountSnapshot` calls is the honest price, and it is affordable.
 *
 * ## Debt is refined, deposits are not
 *
 * The snapshot returns *stored* balances, as of the last block that touched the
 * market. For a deposit that is a rounding difference in the user's favour and
 * not worth a call. For a borrow it is an understatement, and an understated
 * debt is the one asymmetry `protonLoan.ts` and `aave.ts` both refuse to
 * accept — so any market with a borrow gets a second call to
 * `borrowBalanceCurrent`, which accrues interest to the present block. It is a
 * non-view function, but `eth_call` executes and discards, so this stays
 * watch-only: nothing here signs anything.
 *
 * ## Prices
 *
 * The underlying's symbol and decimals come from the chain; the *price feed*
 * does not. A token we have no feed for is stored with a real quantity and no
 * value — never a guess — and the holdings table already renders that as a
 * dash. sFLR is the one conversion: it is valued at what its shares redeem for
 * in FLR, identically to the `flare:sflr` row in `flare.ts`, because sFLR
 * trades above 1 FLR by exactly its accrued staking yield.
 */

import { flareRpc, hexToUnits, type WalletAsset } from './chains';
import { dbWallets } from './db';
import type { Owner } from './owner';
import type { WalletDebt } from './protonLoan';
import type {
  KineticMarketGroup,
  KineticMarketRow,
  KineticOverview,
  KineticWalletPosition,
} from '@/shared/portfolio';

/**
 * The only addresses written down, and each is verified by what it answers:
 * `getAllMarkets()` must return kTokens whose `symbol()` decodes. Everything
 * downstream is discovered.
 */
const UNITROLLERS: { key: string; label: string | null; address: string }[] = [
  { key: 'main', label: null, address: '0x8041680fb73e1fe5f851e76233dcdfa0f2d2d7c8' },
  { key: 'fxrp', label: 'FXRP', address: '0x15f69897e6aebe0463401345543c26d1fd994abb' },
  { key: 'joule', label: 'JOULE', address: '0xdcce91d46ecb209645a26b5885500127819beadd' },
];

/** Sceptre's staked FLR, the one underlying that is priced by its own rate. */
const SFLR = '0x12e605bc104e93b45e1ad99f9e555f659051c2bb';

const SELECTOR = {
  /** `getAllMarkets() -> address[]` on the Unitroller. */
  getAllMarkets: '0xb0772d0b',
  /** `getAccountSnapshot(address) -> (error, kTokens, borrow, exchangeRate)`. */
  getAccountSnapshot: '0xc37f68e2',
  /** `borrowBalanceCurrent(address) -> uint256`. Non-view; `eth_call` discards. */
  borrowBalanceCurrent: '0x17bfdfbc',
  /** `underlying() -> address`. Absent on the native market, which is the tell. */
  underlying: '0x6f307dc3',
  symbol: '0x95d89b41',
  decimals: '0x313ce567',
  /** `getPooledFlrByShares(uint256) -> uint256` on sFLR. */
  pooledFlrByShares: '0x1e19e104',
  /** `oracle() -> address` on the Unitroller. Page path only. */
  oracle: '0x7dc0d1d0',
  /** `getUnderlyingPrice(address) -> uint256`, scaled `1e(36 - decimals)`. */
  getUnderlyingPrice: '0xfc57d4df',
  /** `markets(address) -> (isListed, collateralFactorMantissa, …)`. */
  markets: '0x8e8f294b',
  /** `getAccountLiquidity(address) -> (error, liquidity, shortfall)`, 1e18 USD. */
  getAccountLiquidity: '0x5ec88c79',
  /** `getAssetsIn(address) -> address[]` — the markets entered as collateral. */
  getAssetsIn: '0xabfceffc',
} as const;

/**
 * Feeds, by underlying address. Deliberately separate from the symbol and
 * decimals, which are read from the chain: a token this map doesn't know still
 * shows up with a real quantity, it just has no dollar value attached.
 *
 * flrETH, stXRP and JOULE are absent on purpose. The first two are
 * yield-bearing wrappers whose redemption rate is not 1:1 with the asset they
 * are named after, and pricing them as ETH or XRP would invent a number.
 */
const FEEDS: Record<string, string> = {
  // USDC.e
  '0xfbda5f676cb37624f28265a144a48b0d6e87d3b6': 'usd-coin',
  // USDT
  '0x0b38e83b86d491735feaa0a791f65c2b99535396': 'tether',
  // USD₮0 — Tether's omnichain USDT, redeemable 1:1 against it.
  '0xe7cd86e13ac4309349f30b3435a9d337750fc82d': 'tether',
  // WETH
  '0x1502fa4be69d526124d453619276faccab275d3d': 'weth',
  // FXRP
  '0xad552a648c74d49e10027ab8a618a3ad4901c5be': 'ripple',
};

/**
 * Symbols that would otherwise reach the holdings table unreadable. USD₮0's
 * on-chain symbol carries a non-ASCII digraph that survives neither
 * upper-casing nor a font fallback cleanly.
 */
const SYMBOL_OVERRIDES: Record<string, string> = {
  '0xe7cd86e13ac4309349f30b3435a9d337750fc82d': 'USDT0',
};

/** Native FLR, for the two markets whose underlying is the coin itself. */
const NATIVE = { symbol: 'FLR', decimals: 18, coinId: 'flare-networks' };

/**
 * Below this a row is a rounding remainder rather than a position. Unit-scaled
 * rather than USD-scaled because this runs inside a sync that has no prices,
 * exactly as in `aave.ts`.
 */
const DUST_UNITS = 1e-9;

const HEX40 = /^[0-9a-f]{40}$/;

async function call(to: string, data: string): Promise<string | null> {
  try {
    const result = await flareRpc('eth_call', [{ to, data }, 'latest']);
    return typeof result === 'string' && result.startsWith('0x') && result.length > 2
      ? result
      : null;
  } catch {
    // A revert is a legitimate answer — `underlying()` reverts on the native
    // market, and that is how the native market is identified — so this must
    // not throw upward.
    return null;
  }
}

function word(hex: string, index: number): bigint {
  const start = 2 + index * 64;
  const slice = hex.slice(start, start + 64);
  return slice.length === 64 ? BigInt(`0x${slice}`) : 0n;
}

function wordAsAddress(hex: string, index: number): string {
  return `0x${hex.slice(2 + index * 64 + 24, 2 + (index + 1) * 64)}`;
}

/** ABI-encoded `address[]`, as `getAllMarkets` returns it. */
function decodeAddressArray(hex: string): string[] {
  const offset = Number(word(hex, 0)) / 32;
  const length = Number(word(hex, offset));
  const out: string[] = [];
  for (let i = 0; i < length; i++) out.push(wordAsAddress(hex, offset + 1 + i));
  return out;
}

/** ABI-encoded `string`, as `symbol()` returns it on a well-behaved token. */
function decodeString(hex: string): string {
  try {
    const offset = Number(word(hex, 0)) / 32;
    const length = Number(word(hex, offset));
    const body = hex.slice(2 + (offset + 1) * 64, 2 + (offset + 1) * 64 + length * 2);
    return Buffer.from(body, 'hex').toString('utf8').replace(/\0/g, '').trim();
  } catch {
    return '';
  }
}

function padAddress(address: string): string | null {
  const body = address.toLowerCase().replace(/^0x/, '');
  return HEX40.test(body) ? body.padStart(64, '0') : null;
}

/* ------------------------------------------------------------- discovery --- */

interface Market {
  /** The kToken address — this market's identity, and the reconcile key. */
  kToken: string;
  /** Null for the native market, where there is no ERC-20 underlying. */
  underlying: string | null;
  symbol: string;
  decimals: number;
  /** Absent when we have no feed. The quantity is still real. */
  coinId?: string;
  /** The isolated market's name, or null for the main market. */
  label: string | null;
  /** The Unitroller this market belongs to — its risk boundary. */
  unitroller: string;
}

/**
 * Markets change only by governance vote, so the list is resolved once per
 * process rather than once per sync. A stale list can only ever cause a *new*
 * market to be missed, never a wrong number for a known one, and a process here
 * does not live long enough for that to matter.
 */
let markets: Market[] | null = null;

async function describeMarket(
  kToken: string,
  label: string | null,
  unitroller: string
): Promise<Market | null> {
  const underlyingRaw = await call(kToken, SELECTOR.underlying);

  // No `underlying()` means the native market: the underlying is FLR itself.
  if (!underlyingRaw) {
    return { kToken, underlying: null, ...NATIVE, label, unitroller };
  }

  const underlying = wordAsAddress(underlyingRaw, 0);
  const [symbolRaw, decimalsRaw] = await Promise.all([
    call(underlying, SELECTOR.symbol),
    call(underlying, SELECTOR.decimals),
  ]);
  const symbol = SYMBOL_OVERRIDES[underlying] ?? (symbolRaw ? decodeString(symbolRaw) : '');
  const decimals = decimalsRaw ? Number(word(decimalsRaw, 0)) : NaN;
  if (!symbol || !Number.isInteger(decimals) || decimals < 0 || decimals > 36) return null;

  const coinId = FEEDS[underlying];
  return {
    kToken,
    underlying,
    symbol,
    decimals,
    ...(coinId ? { coinId } : {}),
    label,
    unitroller,
  };
}

async function resolveMarkets(): Promise<Market[]> {
  if (markets) return markets;

  const lists = await Promise.all(
    UNITROLLERS.map(async (market) => {
      const raw = await call(market.address, SELECTOR.getAllMarkets);
      const kTokens = raw ? decodeAddressArray(raw) : [];
      return Promise.all(
        kTokens.map((kToken) => describeMarket(kToken, market.label, market.address))
      );
    })
  );

  const resolved = lists.flat().filter((market): market is Market => market !== null);
  // Only cached once something answered. An RPC blip must not pin an empty
  // market list in memory for the life of the process, which would make every
  // later sync report no Kinetic position at all.
  if (resolved.length > 0) markets = resolved;
  return resolved;
}

/* ----------------------------------------------------------------- read --- */

/** One market's position, in underlying units. */
interface Snapshot {
  supplied: number;
  borrowed: number;
}

async function readMarket(market: Market, user: string): Promise<Snapshot | null> {
  const raw = await call(market.kToken, SELECTOR.getAccountSnapshot + user);
  if (!raw) return null;
  // Word 0 is Compound's error code: anything but zero means the numbers next
  // to it are not answers.
  if (word(raw, 0) !== 0n) return null;

  const kTokens = word(raw, 1);
  const borrowRaw = word(raw, 2);
  const rate = word(raw, 3);

  // The kToken is 8 decimals and the rate is scaled by 1e18, so the product is
  // in the underlying's own raw units. Done in bigint: on a large stablecoin
  // position the intermediate exceeds what a double can hold exactly.
  const suppliedRaw = (kTokens * rate) / 10n ** 18n;

  let borrowed = borrowRaw;
  if (borrowRaw > 0n) {
    const current = await call(market.kToken, SELECTOR.borrowBalanceCurrent + user);
    if (current) borrowed = word(current, 0);
  }

  const scale = 10 ** market.decimals;
  return { supplied: Number(suppliedRaw) / scale, borrowed: Number(borrowed) / scale };
}

/** FLR per sFLR share. Null when the rate didn't answer. */
async function sflrRate(): Promise<number | null> {
  const raw = await call(
    SFLR,
    SELECTOR.pooledFlrByShares + (10n ** 18n).toString(16).padStart(64, '0')
  );
  return raw ? hexToUnits(raw, 18) : null;
}

/**
 * One Flare address's Kinetic position, as rows the portfolio can add up.
 *
 * **Both sides or neither**, the rule `protonLoan.ts` set: deposits and the
 * borrowings they collateralise are returned from one read, so they can never
 * be a step out of date with each other.
 *
 * **No double counting with the balance sweep.** Supplied tokens sit in kTokens
 * that are not on the Flare token registry, so `fetchEvmBalances` cannot see
 * them; sFLR supplied here has left the address, so `flare:sflr` cannot see it
 * either. Borrowed tokens *are* in the wallet and are swept as balances — which
 * is right, they are spendable — and the debt row is what balances them.
 *
 * Returns empty rather than throwing: this runs inside wallet sync, and a
 * protocol read that times out must not make a wallet look unreadable when its
 * plain balances came back fine.
 */
export async function readKineticWalletRows(
  address: string
): Promise<{ assets: WalletAsset[]; debts: WalletDebt[] }> {
  const user = padAddress(address);
  if (!user) return { assets: [], debts: [] };

  try {
    const resolved = await resolveMarkets();
    const snapshots = await Promise.all(
      resolved.map(async (market) => ({ market, snapshot: await readMarket(market, user) }))
    );

    const assets: WalletAsset[] = [];
    const debts: WalletDebt[] = [];

    // Only paid for when something is actually supplied in sFLR, which is the
    // common case of "nothing at all".
    const needsRate = snapshots.some(
      ({ market, snapshot }) =>
        market.underlying === SFLR && (snapshot?.supplied ?? 0) > DUST_UNITS
    );
    const rate = needsRate ? await sflrRate() : null;

    for (const { market, snapshot } of snapshots) {
      if (!snapshot) continue;
      const where = market.label ? ` ${market.label} market` : '';

      if (snapshot.supplied > DUST_UNITS) {
        // sFLR is carried as the FLR it redeems for, exactly as the wallet's
        // own sFLR row is. If the rate didn't answer, the share count is the
        // floor of its value, not a substitute for it — so the row keeps the
        // shares and drops the feed rather than pricing shares as coins.
        const isSflr = market.underlying === SFLR;
        const priced = isSflr && rate !== null;
        assets.push({
          chainAsset: `kinetic:${market.kToken}`,
          symbol: isSflr && priced ? NATIVE.symbol : market.symbol,
          name: isSflr
            ? priced
              ? `FLR via sFLR supplied to Kinetic${where}`
              : `sFLR supplied to Kinetic${where}`
            : `${market.symbol} supplied to Kinetic${where}`,
          ...(isSflr
            ? priced
              ? { coinId: NATIVE.coinId }
              : {}
            : market.coinId
              ? { coinId: market.coinId }
              : {}),
          quantity: isSflr && priced ? snapshot.supplied * rate : snapshot.supplied,
        });
      }

      if (snapshot.borrowed > DUST_UNITS) {
        debts.push({
          chainAsset: `kinetic:${market.kToken}`,
          symbol: market.symbol,
          name: `${market.symbol} borrowed from Kinetic${where}`,
          ...(market.coinId ? { coinId: market.coinId } : {}),
          protocol: market.label ? `Kinetic ${market.label} market` : 'Kinetic',
          quantity: snapshot.borrowed,
        });
      }
    }

    return { assets, debts };
  } catch (error) {
    console.warn('[kinetic] position read failed', (error as Error).message);
    return { assets: [], debts: [] };
  }
}

/* ------------------------------------------------------------ page entry --- */

/**
 * Kinetic's own oracle, per Unitroller. The address is fixed by governance, so
 * it is resolved once per process; the *prices* it returns are read fresh on
 * every call and never cached.
 */
const oracles = new Map<string, string | null>();

async function resolveOracle(unitroller: string): Promise<string | null> {
  const cached = oracles.get(unitroller);
  if (cached !== undefined) return cached;
  const raw = await call(unitroller, SELECTOR.oracle);
  const oracle = raw ? wordAsAddress(raw, 0) : null;
  if (oracle) oracles.set(unitroller, oracle);
  return oracle;
}

/**
 * Kinetic's oracle price for one market's underlying, in USD.
 *
 * Compound scales this by `1e(36 - underlyingDecimals)` rather than by a fixed
 * factor, so that `price × rawBalance` lands on 1e18 regardless of the token.
 * Getting the exponent wrong would be off by a factor of a trillion on a
 * 6-decimal stablecoin, which is why the decimals come from the same read that
 * produced the balance.
 */
async function oraclePrice(market: Market): Promise<number | null> {
  const oracle = await resolveOracle(market.unitroller);
  if (!oracle) return null;
  const raw = await call(oracle, SELECTOR.getUnderlyingPrice + padAddress(market.kToken));
  if (!raw) return null;
  const price = Number(word(raw, 0)) / 10 ** (36 - market.decimals);
  return price > 0 ? price : null;
}

/** Collateral factor for one market, as a percentage. Null when unreadable. */
async function collateralFactorPct(market: Market): Promise<number | null> {
  const raw = await call(market.unitroller, SELECTOR.markets + padAddress(market.kToken));
  if (!raw) return null;
  // Word 0 is `isListed`. A market that is somehow delisted supports no
  // borrowing at all, and saying 0% is more honest than saying nothing.
  if (word(raw, 0) === 0n) return 0;
  return (Number(word(raw, 1)) / 1e18) * 100;
}

/**
 * The account's borrow headroom in one market, in USD.
 *
 * Compound returns `liquidity` (what could still be borrowed) and `shortfall`
 * (how far past the limit the account already is); exactly one of them is
 * non-zero. The borrow *limit* is `liquidity + already borrowed`, which is the
 * number a borrower actually thinks in.
 */
async function accountLiquidity(
  unitroller: string,
  user: string
): Promise<{ liquidityUsd: number; shortfallUsd: number } | null> {
  const raw = await call(unitroller, SELECTOR.getAccountLiquidity + user);
  if (!raw || word(raw, 0) !== 0n) return null;
  return { liquidityUsd: Number(word(raw, 1)) / 1e18, shortfallUsd: Number(word(raw, 2)) / 1e18 };
}

/** The markets this account has switched on as collateral. Lower-cased. */
async function assetsIn(unitroller: string, user: string): Promise<Set<string>> {
  const raw = await call(unitroller, SELECTOR.getAssetsIn + user);
  return new Set(raw ? decodeAddressArray(raw).map((a) => a.toLowerCase()) : []);
}

/**
 * One address's Kinetic position, priced by Kinetic's oracle and grouped by
 * market.
 *
 * **Why the groups are not summed.** Kinetic's isolated markets are isolated in
 * the literal sense: collateral in the FXRP market cannot support a borrow in
 * the main one. `getAccountLiquidity` is a per-Unitroller call for exactly that
 * reason, and a combined borrow limit would be a number that exists nowhere.
 * The dollar totals across groups *are* summed, because a dollar supplied is a
 * dollar supplied wherever it sits.
 */
async function readKineticPosition(address: string): Promise<KineticMarketGroup[]> {
  const user = padAddress(address);
  if (!user) return [];

  const resolved = await resolveMarkets();
  const snapshots = await Promise.all(
    resolved.map(async (market) => ({ market, snapshot: await readMarket(market, user) }))
  );

  const live = snapshots.filter(
    ({ snapshot }) =>
      snapshot !== null && (snapshot.supplied > DUST_UNITS || snapshot.borrowed > DUST_UNITS)
  );
  if (live.length === 0) return [];

  // Only the Unitrollers the account is actually in — an untouched isolated
  // market should not render as an empty card.
  const touched = [...new Set(live.map(({ market }) => market.unitroller))];
  const [liquidity, enabled] = await Promise.all([
    Promise.all(
      touched.map(async (u) => [u, await accountLiquidity(u, user)] as const)
    ).then((entries) => new Map(entries)),
    Promise.all(touched.map(async (u) => [u, await assetsIn(u, user)] as const)).then(
      (entries) => new Map(entries)
    ),
  ]);

  const rows = await Promise.all(
    live.map(async ({ market, snapshot }) => {
      const [priceUsd, factor] = await Promise.all([
        oraclePrice(market),
        collateralFactorPct(market),
      ]);
      const supplied = snapshot!.supplied;
      const borrowed = snapshot!.borrowed;
      return {
        market,
        row: {
          kToken: market.kToken,
          symbol: market.symbol,
          supplied,
          borrowed,
          priceUsd,
          suppliedUsd: priceUsd === null ? null : supplied * priceUsd,
          borrowedUsd: priceUsd === null ? null : borrowed * priceUsd,
          collateralFactorPct: factor,
          collateralEnabled: enabled.get(market.unitroller)?.has(market.kToken) ?? false,
          // sFLR has no feed of its own and does not need one: the sync path
          // carries it as the FLR it redeems for, which is fed. Reporting it as
          // unfed here would make the page claim a position is missing from net
          // worth when it is in fact counted.
          hasOwnFeed: Boolean(market.coinId) || market.underlying === SFLR,
        } satisfies KineticMarketRow,
      };
    })
  );

  return touched.map((unitroller) => {
    const group = rows.filter(({ market }) => market.unitroller === unitroller);
    const suppliedUsd = group.reduce((sum, { row }) => sum + (row.suppliedUsd ?? 0), 0);
    const borrowedUsd = group.reduce((sum, { row }) => sum + (row.borrowedUsd ?? 0), 0);
    const answer = liquidity.get(unitroller) ?? null;
    return {
      label: group[0].market.label,
      rows: group.map(({ row }) => row),
      suppliedUsd,
      borrowedUsd,
      borrowLimitUsd: answer === null ? null : answer.liquidityUsd + borrowedUsd,
      shortfallUsd: answer?.shortfallUsd ?? 0,
    } satisfies KineticMarketGroup;
  });
}

/**
 * Every connected Flare address's Kinetic position.
 *
 * Read fresh on every call, never cached server-side — the rule `aave.ts` sets
 * for the same reason: this returns a borrow limit, and a stale borrow limit is
 * a reassuring number attached to a position that may already be liquidatable.
 * The client caches for a short window instead, and the page shows how old the
 * read is.
 *
 * A failure is attached to the address it belongs to rather than thrown: one
 * address whose read timed out must not blank out another whose position came
 * back fine.
 */
export async function readKineticDefi(owner: Owner): Promise<KineticOverview> {
  const wallets = await dbWallets.fetch({ ...owner.filter, chain: 'flare' }, { limit: 20 });

  const positions = await Promise.all(
    wallets.map(async (wallet) => {
      try {
        const groups = await readKineticPosition(wallet.address);
        return {
          walletId: wallet._id.toString(),
          label: wallet.label ?? wallet.address,
          address: wallet.address,
          groups,
          suppliedUsd: groups.reduce((sum, group) => sum + group.suppliedUsd, 0),
          borrowedUsd: groups.reduce((sum, group) => sum + group.borrowedUsd, 0),
          error: null,
        } satisfies KineticWalletPosition;
      } catch (error) {
        return {
          walletId: wallet._id.toString(),
          label: wallet.label ?? wallet.address,
          address: wallet.address,
          groups: [],
          suppliedUsd: 0,
          borrowedUsd: 0,
          error: (error as Error).message,
        } satisfies KineticWalletPosition;
      }
    })
  );

  return {
    positions,
    countedInNetWorth: true,
    priceSource: 'Kinetic’s own price oracle',
    readAt: new Date().toISOString(),
  };
}
