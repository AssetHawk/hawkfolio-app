/**
 * Wallet sync: turns an on-chain address into ordinary holding rows.
 *
 * The rule that keeps this honest: chain state is the source of truth for
 * wallet rows. Every sync rewrites quantities and deletes rows for assets the
 * address no longer holds. Nothing here writes to manual rows, and nothing here
 * merges the two — see `HoldingOrigin` in shared/portfolio.ts for why.
 */

import { ObjectId } from 'modelence/server';
import {
  WALLET_NOTICES,
  type WalletChain,
  type WalletNotice,
  type WalletSummary,
  type WalletSyncResult,
} from '@/shared/portfolio';
import {
  cleanXprAccount,
  fetchBitcoinBalances,
  fetchEvmBalances,
  fetchHederaBalances,
  fetchStellarBalances,
  fetchXprBalances,
  fetchXrpBalances,
  isValidBitcoinAddress,
  isValidEvmAddress,
  isValidHederaAccountId,
  isValidStellarAddress,
  isValidXprAccount,
  isValidXrpAddress,
  toChecksumEvmAddress,
  type WalletAsset,
} from './chains';
import { readAaveWalletRows } from './aave';
import { dbHoldings, dbLiabilities, dbWallets } from './db';
import { readFlareDefiAssets, readXrplSmartAccountAssets } from './flare';
import { readFlarePoolWalletRows } from './flarePools';
import { readKineticWalletRows } from './kinetic';
import { readXrplAmmWalletRows } from './xrplAmm';
import { readXrpTokenWalletRows } from './xrplTokens';
import type { Owner } from './owner';
import { readLoanStakingWalletRows } from './loanStaking';
import { hasLiquidSnipsRow, readSnipverseWalletRows } from './snipverse';
import { readMetalXFarmWalletRows } from './metalXFarms';
import { hasMetalRow, readMetalWalletRows } from './metalToken';
import { hasXmdRow, readXmdWalletRows } from './xmdToken';
import { readMetalXOrderWalletRows } from './metalXOrders';
import { readProtonLoanWalletRows, type WalletDebt } from './protonLoan';
import { fetchSolanaBalances, isValidSolanaAddress } from './solana';
import { createSyncJoiner } from './syncGuard';
import { removeWalletNfts, syncWalletNfts } from './walletNfts';

type WalletDoc = Awaited<ReturnType<typeof dbWallets.requireOne>>;

/**
 * Per-chain address validation, run before we spend an RPC call on it.
 *
 * Runs on **exactly what the user typed**, before `normalizeAddress` — for EVM
 * chains the casing carries the EIP-55 checksum, and re-casing first would
 * repair a typo instead of catching it.
 */
export function isValidAddress(chain: WalletChain, address: string): boolean {
  switch (chain) {
    case 'bitcoin':
      return isValidBitcoinAddress(address);
    case 'ethereum':
    case 'xdc':
    case 'flare':
      return isValidEvmAddress(address);
    case 'solana':
      return isValidSolanaAddress(address);
    case 'xrp':
      return isValidXrpAddress(address);
    case 'stellar':
      return isValidStellarAddress(address);
    case 'hedera':
      return isValidHederaAccountId(address);
    case 'xpr':
      return isValidXprAccount(address);
    default:
      return false;
  }
}

/**
 * Canonical storage form, so the same account pasted two ways can't be
 * connected twice — and so the address renders the way that chain's own tools
 * render it. Only ever called on an address that already passed validation.
 */
export function normalizeAddress(chain: WalletChain, address: string): string {
  const trimmed = address.trim();
  switch (chain) {
    // Stellar keys are uppercase base32.
    case 'stellar':
      return trimmed.toUpperCase();
    // bech32 is defined lowercase; `1…`/`3…` base58 addresses and `xpub`/`ypub`/
    // `zpub` extended keys are case-sensitive and must survive untouched — this
    // branch only ever lowercases the one form where casing carries no meaning.
    case 'bitcoin':
      return /^(bc1|BC1)/.test(trimmed) ? trimmed.toLowerCase() : trimmed;
    // EIP-55 mixed case is the canonical Ethereum display form.
    case 'ethereum':
      return toChecksumEvmAddress(trimmed) ?? trimmed;
    // XDC displays the same 20 bytes with an `xdc` prefix instead of `0x`;
    // normalize to each chain's conventional form so the UI reads naturally.
    case 'xdc':
      return `xdc${trimmed.toLowerCase().replace(/^(0x|xdc)/i, '')}`;
    case 'flare':
      return `0x${trimmed.toLowerCase().replace(/^(0x|xdc)/i, '')}`;
    // Antelope names are lowercase by definition, and Proton wallets show them
    // with an `@`. Store the bare name — that's what the node API takes.
    case 'xpr':
      return cleanXprAccount(trimmed);
    // Solana and XRP addresses are case-sensitive base58.
    default:
      return trimmed;
  }
}

// Takes the owner, not just the doc: XRPL sync has to ask what *else* this owner
// has connected before it can decide whether the smart account is already
// somebody's. See `readXrpLedgerBalances`.
async function readBalances(owner: Owner, wallet: WalletDoc) {
  const chain = wallet.chain as WalletChain;
  switch (chain) {
    case 'bitcoin':
      // A WalletConnect session contributes the rest of the HD account's current
      // address set; every other way of adding a wallet leaves this empty.
      return fetchBitcoinBalances(wallet.address, wallet.watchedAddresses ?? []);
    case 'ethereum':
      return readEthereumBalances(wallet.address);
    case 'solana':
      return fetchSolanaBalances(wallet.address);
    case 'xrp':
      return readXrpLedgerBalances(owner, wallet.address);
    case 'stellar':
      return fetchStellarBalances(wallet.address);
    case 'xdc':
      return fetchEvmBalances(chain, wallet.address);
    case 'flare':
      return readFlareBalances(wallet.address);
    case 'hedera':
      return fetchHederaBalances(wallet.address);
    case 'xpr':
      return readXprBalances(wallet.address);
    default:
      throw new Error(`Unsupported chain: ${chain}`);
  }
}

/**
 * Ethereum stopped being a plain balance sweep the moment Aave was read.
 *
 * Everything supplied to Aave is held by the pool, so `fetchEvmBalances` returns
 * zero for it — the same blind spot Flare and XPR have. And Ethereum brings the
 * app's second source of **debt**, after Proton Loan: borrowed tokens are
 * already in the liquid balance, and what the sweep cannot see is the obligation
 * to give them back.
 *
 * Both halves come back from one call and are stored in the same sync, for the
 * reason `readProtonLoanWalletRows` spells out: shipping a loan without the
 * collateral behind it understates net worth by more than shipping neither.
 *
 * `unknownTokens` absorbs Aave reserves we can name but cannot price, so the
 * count the UI shows as "not imported" stays a true statement about this wallet
 * rather than only about the sweep.
 */
async function readEthereumBalances(address: string) {
  const [swept, aave] = await Promise.all([
    fetchEvmBalances('ethereum', address),
    readAaveWalletRows(address),
  ]);
  return {
    assets: [...swept.assets, ...aave.assets],
    unknownTokens: swept.unknownTokens + aave.unknownReserves,
    debts: aave.debts,
  };
}

/**
 * Flare is the one chain where a balance sweep is not the whole balance. Most
 * FLR on a real account is somewhere the sweep can't see it — bonded to a
 * validator, inside an FAsset collateral pool, or sitting as vault shares — so
 * without this the dashboard would show a fraction of what the Flare page does.
 *
 * The sweep still runs and still owns native FLR and WFLR; `readFlareDefiAssets`
 * is deliberately forbidden from emitting either, so the two sources can't
 * count the same tokens twice. See its docblock for the full boundary.
 *
 * `readFlarePoolWalletRows` adds a third source and the same boundary holds:
 * tokens supplied to a concentrated-liquidity pool are held by the *pool*
 * contract, so `balanceOf(user)` returns zero for them and the sweep has
 * nothing to double count. It only ever emits tokens on its verified registry —
 * airdropped counterfeits are structurally excluded, not merely unpriced.
 *
 * `readKineticWalletRows` is the fourth source and the first on Flare to return
 * a *debt*. Same boundary again: a Kinetic deposit is held as kTokens, which no
 * other reader here looks at. Its borrowings are the exception to the pattern —
 * borrowed tokens really are in the wallet and the sweep really should count
 * them, because they are spendable. The debt row is what balances them.
 */
async function readFlareBalances(address: string) {
  const [swept, defi, pools, kinetic] = await Promise.all([
    fetchEvmBalances('flare', address),
    readFlareDefiAssets(address),
    readFlarePoolWalletRows(address),
    readKineticWalletRows(address),
  ]);
  return {
    assets: [...swept.assets, ...defi, ...pools, ...kinetic.assets],
    unknownTokens: swept.unknownTokens,
    debts: kinetic.debts,
  };
}

/**
 * XRPL, like Flare, holds value the balance query structurally cannot see.
 *
 * `account_info` returns the account's own XRP and nothing else. Everything else
 * an XRPL account holds is a trust line, and there are two kinds:
 *
 *  - **LP trust lines.** The tokens behind them are held by the *AMM's* account,
 *    so the sweep cannot see them; `readXrplAmmWalletRows` values the share.
 *  - **Ordinary issued tokens.** The sweep does see these lines, but only as an
 *    `unknownTokens` count — it never reads a balance or a price for them, so
 *    `readXrpTokenWalletRows` (slice 80) is the only source of their value.
 *
 * The fourth reader is not on the XRPL at all. An XRPL address deterministically
 * controls a Flare smart account, and whatever that account holds is this
 * wallet's value even though nothing about it appears in any XRPL query — see
 * `readXrplSmartAccountAssets`. It is read here rather than on the Flare side
 * because the XRPL wallet is the only row that exists to hang it on.
 *
 * **One owner of each dollar.** The four readers are disjoint by construction:
 * the sweep owns the spendable XRP, the AMM reader owns what is inside pools,
 * the token reader owns trust lines — and it skips LP currency codes, so it can
 * never price a pool share the AMM reader already counted — and the smart
 * account reader owns a different chain entirely, standing down when the user
 * has added that Flare address by hand.
 */
async function readXrpLedgerBalances(owner: Owner, address: string) {
  // Scoped to this owner, and only the addresses: the question is narrow —
  // "has this user already added the smart account as a Flare wallet?" — and
  // another owner watching the same address is none of this sync's business.
  const flareWallets = await dbWallets.fetch({ ...owner.filter, chain: 'flare' }, { limit: 20 });

  const [swept, amm, tokens, smart] = await Promise.all([
    fetchXrpBalances(address),
    readXrplAmmWalletRows(address),
    readXrpTokenWalletRows(address),
    readXrplSmartAccountAssets(address, flareWallets.map((w) => w.address)),
  ]);
  return {
    assets: [...swept.assets, ...amm, ...tokens, ...smart],
    unknownTokens: swept.unknownTokens,
  };
}

/**
 * XPR is the same story as Flare, plus the app's first **debts**.
 *
 * `fetchXprBalances` covers everything the account itself holds — liquid,
 * staked, rewards, unstaking. Proton Loan is the part it structurally cannot
 * see: supplied tokens belong to `lending.loan`, not to the account, so they
 * appear in no balance query. Borrowed tokens appear nowhere at all, because
 * the borrowed tokens *are* in the liquid balance already; what is missing is
 * the obligation to give them back.
 *
 * Both halves of the lending position come back together and are stored in the
 * same sync, for the reason spelled out in `readProtonLoanWalletRows`: shipping
 * the debt without the collateral would understate net worth by more than
 * shipping neither.
 *
 * Metal X farms are a third invisible layer, and the one that actually went
 * missing in production. LP tokens staked into `yield.farms` are held by the
 * farm, so a balance read on the LP returns a flat zero — indistinguishable
 * from a closed position. `readMetalXFarmWalletRows` converts the pool share
 * to its XPR equivalent, which cannot collide with the sweep for the same
 * reason the lending rows cannot: the tokens sit in a contract, not the
 * account.
 *
 * LOAN locked for sLOAN is the fourth, added in slice 74. Held by `lock.token`,
 * so invisible to the sweep for the same reason again, and — importantly — the
 * SLOAN minted against it stays unvalued in the farm reader, so the locked LOAN
 * is counted exactly once. `readLoanStakingWalletRows` spells that out.
 *
 * SNIPS is the fifth, and the first that is partly *in* the account. The staked
 * half sits in `snipstke` and is invisible like the rest, but the liquid half
 * is a plain token balance — one the sweep sees and deliberately does not emit,
 * because `fetchXprBalances` only ever returns XPR and files everything else
 * under `unknownTokens`. So when the SNIPS reader emits a liquid row, one is
 * taken off that count below: the "not imported yet" number is a statement about
 * this wallet, and it has just stopped being true of SNIPS.
 *
 * METAL is the sixth, and the first token here priced in dollars by measurement
 * rather than converted into XPR. Like liquid SNIPS it sits in the account and
 * the sweep sees it without emitting it, so it comes off the "not imported"
 * count below too. `readMetalWalletRows` explains why it gets to be its own
 * asset when the five above do not.
 *
 * XMD is the seventh, and the plainest: a liquid balance on `xmd.token`, priced
 * by the same CoinGecko feed `protonLoan.ts` already uses for lending-side XMD,
 * so one token cannot carry two prices in one portfolio. It is in the account
 * and seen-but-not-emitted by the sweep like SNIPS and METAL, so it comes off
 * the "not imported" count too.
 *
 * Metal X open orders are the eighth, and invisible like the contract-held
 * ones: an order's tokens are transferred to `dex` when it is placed, so the
 * sweep cannot see them. `readMetalXOrderWalletRows` emits what resting orders
 * lock (base for sells, quote for buys) and anything sitting in `dex`'s own
 * balance table. Tokens it cannot price by a pinned feed are *added* to the
 * "not imported" count rather than guessed.
 *
 * **One owner of each dollar.** Eight readers, eight contracts, eight disjoint
 * sets of tokens: the account's own XPR, `lending.loan`, `proton.swaps`/`yield.farms`,
 * `lock.token`, `snipcoins`/`snipstke`, `xtokens`, `xmd.token`, and `dex`. Nothing here should ever
 * be able to see the same tokens as anything else here, and each reader's
 * docblock names the boundary it keeps. The nearest miss is METAL against the
 * farm reader: that one values *LP shares and pending rewards* held by
 * `yield.farms`, never the account's own METAL balance, and pending METAL
 * rewards are not in the balance until they are claimed.
 */
async function readXprBalances(address: string) {
  const [swept, loan, farms, locks, snips, metal, xmd, dex] = await Promise.all([
    fetchXprBalances(address),
    readProtonLoanWalletRows(address),
    readMetalXFarmWalletRows(address),
    readLoanStakingWalletRows(address),
    readSnipverseWalletRows(address),
    readMetalWalletRows(address),
    readXmdWalletRows(address),
    readMetalXOrderWalletRows(address),
  ]);
  return {
    assets: [
      ...swept.assets,
      ...loan.assets,
      ...farms,
      ...locks,
      ...snips,
      ...metal,
      ...xmd,
      ...dex.assets,
    ],
    // Never below zero: the sweep's count is its own read, and a token it
    // happened not to see cannot be un-counted here. All three subtractions are
    // for liquid balances the sweep *did* see and filed under "not imported" —
    // which has just stopped being true of them.
    //
    // `dex.unpriced` goes the other way: tokens locked in orders that the sweep
    // never saw at all, and that no pinned feed can price. The footnote exists
    // to admit gaps, and that is a gap.
    unknownTokens:
      Math.max(
        swept.unknownTokens -
          (hasLiquidSnipsRow(snips) ? 1 : 0) -
          (hasMetalRow(metal) ? 1 : 0) -
          (hasXmdRow(xmd) ? 1 : 0),
        0
      ) + dex.unpriced,
    debts: loan.debts,
  };
}

const joinWalletSync = createSyncJoiner<WalletSyncResult>();

/**
 * Reads the chain and reconciles this wallet's holding rows against it.
 *
 * Throws if the chain read fails — the caller records `lastSyncError` so the UI
 * can say "these balances are from 3 hours ago" instead of quietly showing
 * stale numbers as if they were fresh.
 *
 * Concurrent calls for the same wallet join the sync already running instead of
 * starting a second one: this function is read-then-prune, so two overlapping
 * runs can delete each other's rows. `createSyncJoiner` explains why, and what
 * it does not protect against.
 */
export function syncWallet(owner: Owner, walletId: string): Promise<WalletSyncResult> {
  // Keyed by owner too, not just wallet id: two owners can hold the same
  // address, and their rows are separate, so their syncs don't collide.
  return joinWalletSync(`${owner}:${walletId}`, () => doSyncWallet(owner, walletId));
}

async function doSyncWallet(owner: Owner, walletId: string): Promise<WalletSyncResult> {
  // Scoped lookup, not a bare `_id`: the id arrives from the client, so an
  // unscoped read here would let anyone sync — and thereby confirm the
  // existence and contents of — someone else's wallet by guessing an id.
  // We throw our own error rather than letting `requireOne` do it: its message
  // names the internal collection, and "Wallet not found" is the only thing a
  // stranger should ever learn — the same answer they'd get for an id that
  // doesn't exist at all.
  const wallet = await dbWallets.findOne({ _id: new ObjectId(walletId), ...owner.filter });
  if (!wallet) {
    throw new Error('Wallet not found');
  }

  let assets: WalletAsset[];
  let unknownTokens: number;
  let notice: WalletNotice | null = null;
  // Only XPR produces these today; every other chain leaves the array empty,
  // and an empty array still runs the prune — which is how a repaid loan
  // disappears.
  let debts: WalletDebt[] = [];
  try {
    const balances = await readBalances(owner, wallet);
    assets = balances.assets;
    unknownTokens = balances.unknownTokens;
    // Same shape-probe as `debts` below: only some chains' readers produce this,
    // so the union of their return types doesn't carry the field uniformly.
    notice = 'notice' in balances ? (balances.notice as WalletNotice | undefined) ?? null : null;
    debts = 'debts' in balances ? (balances.debts as WalletDebt[]) : [];
  } catch (error) {
    const message = (error as Error).message;
    await dbWallets.updateOne(
      { _id: wallet._id },
      { $set: { lastSyncError: message } }
    );
    throw error;
  }

  const now = new Date();

  for (const asset of assets) {
    // Two ways a row can be priced, and a row has exactly one of them.
    //
    // Almost everything points at a feed: the mint pins the asset exactly, so we
    // never have to guess from a ticker that a dozen clone tokens also use.
    //
    // The exception is a token no feed lists, where the reader measured a price
    // on chain instead — stored in the `manualPrice` slot, which is where a row
    // that carries its own price keeps it. See `WalletAsset.unitPrice`.
    //
    // Both fields are `$unset` when absent rather than left alone: a row that
    // switches modes, or loses its measured price because the pool went thin,
    // must not keep valuing itself off whatever the last sync wrote.
    const priced = typeof asset.unitPrice === 'number';
    const $set: Record<string, unknown> = {
      ...owner.stamp,
      assetClass: 'crypto',
      symbol: asset.symbol.toUpperCase(),
      name: asset.name,
      quantity: asset.quantity,
      priceMode: asset.coinId ? 'live' : 'manual',
      updatedAt: now,
    };
    const $unset: Record<string, ''> = {};
    if (asset.coinId) $set.feedId = asset.coinId;
    else $unset.feedId = '';
    if (priced) $set.manualPrice = asset.unitPrice;
    else $unset.manualPrice = '';

    await dbHoldings.upsertOne(
      { ...owner.filter, walletId, walletAsset: asset.chainAsset },
      { $set, $unset, $setOnInsert: { createdAt: now } }
    );
  }

  // Sold, sent, or dust-swept: if it's not on chain any more it's not a
  // holding any more.
  const liveAssets = assets.map((a) => a.chainAsset);
  await dbHoldings.deleteMany({
    ...owner.filter,
    walletId,
    walletAsset: { $nin: liveAssets },
  });

  // Debts, on exactly the same terms — and in the same sync, so the collateral
  // and the loan it backs can never be a step out of date with each other.
  for (const debt of debts) {
    await dbLiabilities.upsertOne(
      { ...owner.filter, walletId, walletAsset: debt.chainAsset },
      {
        $set: {
          ...owner.stamp,
          assetClass: 'crypto',
          symbol: debt.symbol.toUpperCase(),
          name: debt.name,
          quantity: debt.quantity,
          protocol: debt.protocol,
          updatedAt: now,
          // Only written when we have one. An Aave reserve we can name but not
          // price is stored with a real quantity and no feed, and `$unset`
          // rather than `undefined` so a debt that *loses* its feed doesn't keep
          // pricing off a stale id.
          ...(debt.coinId ? { feedId: debt.coinId } : {}),
        },
        ...(debt.coinId ? {} : { $unset: { feedId: '' } }),
        $setOnInsert: { createdAt: now },
      }
    );
  }

  // Repaid, or liquidated. Either way it is no longer owed, and a debt that
  // outlives its repayment is the worst kind of stale row — it makes someone
  // poorer than they are, indefinitely, with nothing on screen to explain it.
  const liveDebts = debts.map((d) => d.chainAsset);
  await dbLiabilities.deleteMany({
    ...owner.filter,
    walletId,
    walletAsset: { $nin: liveDebts },
  });

  // NFTs are read in the same pass, but their failure must not fail the sync:
  // balances are the point of this function, and an NFT enumeration that times
  // out shouldn't make a wallet look unreadable.
  let nftCollections = 0;
  try {
    const nfts = await syncWalletNfts(owner, walletId, wallet.chain as WalletChain, wallet.address);
    nftCollections = nfts.collections;
  } catch (error) {
    console.warn('[wallets] NFT sync failed', (error as Error).message);
  }

  await dbWallets.updateOne(
    { _id: wallet._id },
    {
      $set: { lastSyncedAt: now, unknownTokens, ...(notice ? { syncNotice: notice } : {}) },
      // Cleared on every sync that didn't produce one, so a notice can never
      // outlive the condition it describes — the moment coins arrive at that
      // address, the "never used" explanation stops being true.
      $unset: { lastSyncError: '', ...(notice ? {} : { syncNotice: '' }) },
    }
  );

  return { positions: assets.length, unknownTokens, nftCollections, notice };
}

/**
 * Syncs one owner's wallets, isolating failures so one bad RPC can't stop the
 * rest. Scoped rather than global even though the cron is the main caller —
 * "sync everything on the platform" is not an operation this app should have.
 */
export async function syncAllWallets(owner: Owner): Promise<void> {
  const wallets = await dbWallets.fetch(owner.filter, { limit: 50 });
  for (const wallet of wallets) {
    try {
      await syncWallet(owner, wallet._id.toString());
    } catch (error) {
      console.error(
        `[wallets] sync failed for ${wallet.chain}:${wallet.address}`,
        (error as Error).message
      );
    }
  }
}

/** Narrows a stored notice code to one the UI actually has wording for. */
function isWalletNotice(value: string | undefined): value is WalletNotice {
  return value !== undefined && (WALLET_NOTICES as readonly string[]).includes(value);
}

/**
 * Wallet list for the UI, joined with the value its rows currently contribute.
 * `valueByWallet` comes from the already-priced portfolio so we don't price
 * anything twice.
 */
export async function listWalletSummaries(
  owner: Owner,
  valueByWallet: Map<string, { value: number | null; positions: number }>
): Promise<WalletSummary[]> {
  const wallets = await dbWallets.fetch(owner.filter, { sort: { createdAt: -1 }, limit: 50 });

  return wallets.map((wallet) => {
    const id = wallet._id.toString();
    const rollup = valueByWallet.get(id);
    return {
      id,
      chain: wallet.chain as WalletChain,
      address: wallet.address,
      label: wallet.label,
      createdAt: wallet.createdAt.toISOString(),
      lastSyncedAt: wallet.lastSyncedAt?.toISOString() ?? null,
      lastSyncError: wallet.lastSyncError ?? null,
      positions: rollup?.positions ?? 0,
      value: rollup?.value ?? null,
      unknownTokens: wallet.unknownTokens ?? 0,
      // `address` plus its siblings. Stored deduped and with the identifier
      // filtered out, so this is a straight count rather than a set operation.
      addressCount: 1 + (wallet.watchedAddresses?.length ?? 0),
      // Validated against the known codes rather than trusted: the column is a
      // loose string, and the UI has no copy for anything it doesn't recognize.
      notice: isWalletNotice(wallet.syncNotice) ? wallet.syncNotice : null,
    };
  });
}

/**
 * Renames a wallet.
 *
 * The label is the one field on a wallet the user owns outright — everything
 * else is either what they typed once (the address, which must not change, or it
 * would be a different wallet) or what a sync wrote.
 *
 * Deliberately touches nothing else: no holding row keys off the label, and
 * `listWalletSummaries` reads it live, so a rename lands on the next query with
 * no sync, no reprice, and no composition event — the portfolio did not change.
 */
export async function renameWallet(owner: Owner, walletId: string, label: string): Promise<void> {
  // Scoped, for the same reason as `syncWallet`: the id arrives from the client.
  const { matchedCount } = await dbWallets.updateOne(
    { _id: new ObjectId(walletId), ...owner.filter },
    { $set: { label } }
  );
  // `matchedCount`, not `modifiedCount` — renaming a wallet to the name it
  // already has modifies nothing and is not an error.
  if (!matchedCount) {
    // Same message whether it's missing or someone else's.
    throw new Error('Wallet not found');
  }
}

/** Removing a wallet removes the rows it owned — they were never hand-entered. */
export async function removeWallet(owner: Owner, walletId: string): Promise<void> {
  // Delete the wallet first and only proceed if it was actually this owner's.
  // Doing the cascade first would let a stranger's id wipe rows they don't own
  // — the child collections are keyed by `walletId` alone.
  const { deletedCount } = await dbWallets.deleteOne({
    _id: new ObjectId(walletId),
    ...owner.filter,
  });
  // Same message either way, so a stranger can't tell "no such wallet" from
  // "not yours" — but we do throw, so the UI never reports a deletion that
  // didn't happen.
  if (!deletedCount) {
    throw new Error('Wallet not found');
  }

  await dbHoldings.deleteMany({ ...owner.filter, walletId });
  await dbLiabilities.deleteMany({ ...owner.filter, walletId });
  await removeWalletNfts(owner, walletId);
}
