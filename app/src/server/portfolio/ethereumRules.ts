/**
 * Ethereum ledger rules — what the explorer data means on this chain.
 *
 * The mechanism is `blockscout.ts`, shared with Flare, and the ingest entry
 * point is `ethereumLedger.ts`. This file deliberately imports nothing that
 * touches the database, so the classifier below can be tested directly — the
 * mint traps in it are the kind of mistake that produces a confident wrong
 * income figure rather than an error.
 *
 * The reader itself is three keyless account endpoints at
 * `eth.blockscout.com`, selector names learned from `tokentx`, and native ETH
 * netted from `txlist.value` plus internal transfers. What is here is only what
 * is true of *Ethereum*.
 *
 * ## Why Ethereum needed this at all
 *
 * Until now `LEDGER_CHAINS` was `['flare', 'xrp']`, so an Ethereum wallet's
 * balances appeared on `/positions` while `/basis`, `/claims` and `/history`
 * silently excluded it. Silently is the problem: a cost-basis page that omits a
 * chain does not look incomplete, it looks like a smaller portfolio with a
 * confident gain figure attached.
 *
 * ## The classification traps here
 *
 * - **WETH `deposit()` is a mint.** Same shape as Flare's WNat, same
 *   consequence if read as income, so the wrap rules sit above every mint rule.
 * - **Lido `submit()` mints stETH from the zero address.** That is a stake, not
 *   a reward: the ETH that paid for it left the wallet in the same transaction.
 * - **Aave `supply()` mints an aToken.** Also not income — the aToken is a
 *   receipt for the asset supplied, and treating the mint as a reward would
 *   invent income equal to the whole deposit.
 *
 * All three are the same error wearing different clothes: on Ethereum, "arrived
 * from 0x0" means almost nothing on its own.
 *
 * ## stETH rebases are invisible here, and that is not fixable at this layer
 *
 * Lido pays staking yield by rebasing — `stETH` balances grow daily with **no
 * transfer event**, so none of the three account endpoints can see it. There is
 * deliberately no synthetic row for it: inventing a transaction with a made-up
 * timestamp and amount would put a fabricated acquisition into a tax
 * calculation, which is worse than an acknowledged gap.
 *
 * What it does mean is that a later stETH disposal can exceed the lots we know
 * about. That case is already surfaced — the engine flags it `oversold` and
 * `/basis` explains it — and the note on that flag now names rebasing as one of
 * its causes. Anyone holding stETH long enough for this to matter should hold
 * `wstETH` instead, which does not rebase and whose every balance change is a
 * real transfer.
 */

import type {
  BlockscoutSpec,
  Classification,
  ClassifyInput,
  KnownContract,
  TokenSpec,
} from './blockscout';
import { ETHEREUM_TOKENS } from './chains';
import { NATIVE_ASSET } from './ledgerAssets';

const EXPLORER = 'https://eth.blockscout.com';

/**
 * The trusted token registry, derived from the same list the balance reader
 * uses rather than written out again. See the note on `ETHEREUM_TOKENS`.
 */
export const ETHEREUM_LEDGER_TOKENS: Record<string, TokenSpec> = Object.fromEntries(
  ETHEREUM_TOKENS.map((token) => [
    token.address.toLowerCase(),
    { symbol: token.symbol, decimals: token.decimals },
  ])
);

/* ------------------------------------------------------------- contracts --- */

/** WETH9. The wrap/unwrap trap, spelled once. */
const WETH = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
/** Lido stETH. `submit()` mints from the zero address. */
const STETH = '0xae7ab96520de3a18e5e111b5eaab095312d7fe84';
/** wstETH. Its own `wrap`/`unwrap`, and no rebasing. */
const WSTETH = '0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0';
/** Rocket Pool rETH. `deposit()` on the deposit pool mints it. */
const RETH = '0xae78736cd615f374d3085123a210448e74fc6393';

/**
 * Contracts whose identity changes what a call *means*.
 *
 * Every address below was resolved against `eth.blockscout.com` before being
 * written down — name, verification status, and for the proxies the
 * implementation behind them. None are from memory. One candidate was dropped
 * during that check because the address turned out to be an ENS registrar
 * rather than the exchange proxy it was believed to be, which is the whole
 * argument for doing it.
 *
 * `inboundKind` is set only where receiving something from the contract is
 * unambiguously that kind. Nothing here forces income: on Ethereum the reward
 * contracts are per-protocol and mostly unnameable, so income is decided by
 * function name instead.
 */
const KNOWN_CONTRACTS: Record<string, KnownContract> = {
  [WETH]: { label: 'WETH (wrapped ETH)' },
  /** Proxy; implementation `Lido`, token `STETH`. */
  [STETH]: { label: 'Lido staking' },
  /** `Wrapped stETH`, read directly. */
  [WSTETH]: { label: 'Lido (wstETH)' },
  /** Proxy; implementation `WithdrawalQueueERC721`, token `unstETH`. */
  '0x889edc2edab5f40e902b864ad4d7ade8e412f9b1': { label: 'Lido withdrawals' },
  /** `RocketTokenRETH`. */
  [RETH]: { label: 'Rocket Pool' },
  /** Proxy; implementation `PoolInstance`. Aave v3. */
  '0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2': { label: 'Aave v3' },
  /** Proxy; implementation `LendingPool`. Aave v2, still holds positions. */
  '0x7d2768de32b0b80b7a3454c06bdac94a69ddc7a9': { label: 'Aave v2' },
  /** `Compound USDC` — Comet, the v3 market. */
  '0xc3d688b66703497daa19211eedff47f25384cdc3': { label: 'Compound v3 (USDC)' },
  /** `UniswapV2Router02`. */
  '0x7a250d5630b4cf539739df2c5dacb4c659f2488d': { label: 'Uniswap V2' },
  /** `SwapRouter`. */
  '0xe592427a0aece92de3edee1f18e0157c05861564': { label: 'Uniswap V3' },
  /** `SwapRouter02`. */
  '0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45': { label: 'Uniswap V3' },
  /** `UniversalRouter`. Its `execute` is opaque; see the classifier. */
  '0x3fc91a3afd70395cd496c647d5a6cc9d4b2b7fad': { label: 'Uniswap' },
  /** `Uniswap V3 Positions NFT-V1` — the position manager. */
  '0xc36442b4a4522e871399cd717abdd847ab11fe88': { label: 'Uniswap V3 pool' },
  /** `AggregationRouterV5`. */
  '0x1111111254eeb25477b68fb85ed929f73a960582': { label: '1inch' },
  /** `DepositContract` — the beacon chain. 32 ETH out, nothing back on L1. */
  '0x00000000219ab540356cbb839cbe05303d7705fa': { label: 'Beacon deposit' },
};

/** Routers whose entry point tells us nothing but whose identity does. */
const SWAP_ROUTERS = new Set([
  '0x7a250d5630b4cf539739df2c5dacb4c659f2488d',
  '0xe592427a0aece92de3edee1f18e0157c05861564',
  '0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45',
  '0x3fc91a3afd70395cd496c647d5a6cc9d4b2b7fad',
  '0x1111111254eeb25477b68fb85ed929f73a960582',
]);

/**
 * Naming by decoded function name, for calls whose counterparty we cannot see.
 * Kept to names that belong to exactly one protocol.
 */
const FUNCTION_PROTOCOLS: Record<string, string> = {
  submit: 'Lido staking',
  requestwithdrawals: 'Lido withdrawals',
  claimwithdrawals: 'Lido withdrawals',
};

/**
 * Selectors that move no ERC-20, so Blockscout's decoder never names them and
 * the learned map cannot help. Only standards and the protocols above.
 */
const STATIC_SELECTORS: Record<string, string> = {
  '0x095ea7b3': 'approve',
  '0xa9059cbb': 'transfer',
  '0x23b872dd': 'transferFrom',
  /** `deposit()` — WETH9, and Rocket Pool's deposit pool. */
  '0xd0e30db0': 'deposit',
  /** `withdraw(uint256)` — WETH9. */
  '0x2e1a7d4d': 'withdraw',
  /** `submit(address)` — Lido. The referral argument is why it is not `0x…` bare. */
  '0xa1903eab': 'submit',
  /** `multicall(uint256,bytes[])` — Uniswap V3 routers. */
  '0x5ae401dc': 'multicall',
  /** `execute(bytes,bytes[],uint256)` — Uniswap Universal Router. */
  '0x3593564c': 'execute',
  /** `stake(uint256)` / `getReward()` / `exit()` — Synthetix-style staking. */
  '0xa694fc3a': 'stake',
  '0x3d18b912': 'getReward',
  '0xe9fad8ee': 'exit',
};

/* -------------------------------------------------------- classification --- */

/**
 * Decide what a transaction was on Ethereum.
 *
 * Ordered strongest evidence first, first match wins. The wrap and stake rules
 * for named contracts come before anything that looks at mints, for the reason
 * in the file header.
 */
function classify({
  name,
  to,
  inflow,
  outflow,
  mintedFromZero,
  burnedToZero,
}: ClassifyInput): Classification {
  const known = KNOWN_CONTRACTS[to];

  /* --- 1. Wrapping. Must precede every mint/burn rule. --- */
  if (to === WETH && name.startsWith('deposit')) {
    return { kind: 'wrap', confidence: 'high' };
  }
  if (to === WETH && name.startsWith('withdraw')) {
    return { kind: 'unwrap', confidence: 'high' };
  }
  /*
   * wstETH is a wrapper over a rebasing token, so this really is a wrap and not
   * a stake — the stake already happened when the stETH was minted. Treating it
   * as a stake would be harmless for basis (both carry) but would put the wrong
   * word on the row and inflate the staking figures.
   */
  if (to === WSTETH && (name === 'wrap' || name === 'unwrap')) {
    return { kind: name === 'wrap' ? 'wrap' : 'unwrap', confidence: 'high' };
  }

  /* --- 2. Liquid staking. `submit()` mints from 0x0 and is not income. --- */
  if (to === STETH && name.startsWith('submit')) {
    return { kind: 'stake', confidence: 'high' };
  }
  if (to === RETH && name.startsWith('deposit')) {
    return { kind: 'stake', confidence: 'high' };
  }
  /*
   * Lido's exit is two transactions days apart: the request burns stETH and
   * mints a withdrawal NFT, the claim pays ETH. Both are recorded as `unstake`,
   * which is the honest label for each half. Pairing them into one event would
   * need the NFT endpoint we do not read; see the known gaps.
   */
  if (name.startsWith('requestwithdrawal') || name.startsWith('claimwithdrawal')) {
    return { kind: 'unstake', confidence: 'medium' };
  }

  /* --- 3. Lending. Aave's `supply()` mints an aToken receipt, not income. --- */
  if (name.includes('borrow') && !name.includes('repay')) {
    return { kind: 'borrow', confidence: 'medium' };
  }
  if (name.startsWith('repay')) {
    return { kind: 'repay', confidence: 'medium' };
  }
  if (name === 'supply' || name === 'supplywithpermit') {
    return { kind: 'stake', confidence: 'high' };
  }

  /* --- 4. Swaps, by router identity or by name. --- */
  if (name.startsWith('swap')) {
    return { kind: 'swap', confidence: 'high' };
  }
  if (name.startsWith('exactinput') || name.startsWith('exactoutput')) {
    return { kind: 'swap', confidence: 'high' };
  }
  /*
   * `execute` and `multicall` say nothing on their own — the Universal Router
   * uses one entry point for swaps, wraps and NFT purchases alike. The router's
   * identity plus movement in both directions is enough for a swap; anything
   * else falls through to the generic rules below rather than being guessed.
   */
  if (SWAP_ROUTERS.has(to) && inflow && outflow) {
    return { kind: 'swap', confidence: 'medium' };
  }

  /* --- 5. Concentrated liquidity. --- */
  if (name.includes('addliquidity') || name === 'increaseliquidity' || name === 'mint') {
    return { kind: 'lp_add', confidence: name === 'mint' ? 'medium' : 'high' };
  }
  if (name.includes('removeliquidity') || name === 'decreaseliquidity') {
    return { kind: 'lp_remove', confidence: 'high' };
  }
  /*
   * `collect` on the position manager takes the accrued fees out without
   * touching the position. Fee income, and the one Ethereum row that is income
   * without the word "claim" anywhere in it.
   */
  if (name === 'collect' && inflow) {
    return { kind: 'reward_claim', confidence: 'medium' };
  }

  /* --- 6. Generic staking. --- */
  if (name === 'stake' || name === 'enter') {
    return { kind: 'stake', confidence: 'high' };
  }
  if (name === 'unstake' || name === 'exit' || name === 'unstakeandclaim') {
    return { kind: 'unstake', confidence: 'high' };
  }

  /* --- 7. Claims. Airdrops and staking rewards both land here. --- */
  if (name.includes('claim') && inflow) {
    return { kind: 'reward_claim', confidence: known ? 'high' : 'medium' };
  }
  if ((name === 'getreward' || name === 'harvest') && inflow) {
    return { kind: 'reward_claim', confidence: 'medium' };
  }
  /*
   * A claim where nothing visibly arrived. Either it paid somewhere we cannot
   * see or it paid nothing at all, and those need opposite treatment, so
   * neither is assumed: recorded as income at `low` confidence with no amount,
   * which the claims tracker surfaces as incomplete rather than as zero.
   */
  if (name.includes('claim') && !outflow) {
    return { kind: 'reward_claim', confidence: 'low' };
  }

  /* --- 8. Vaults we cannot name. --- */
  if (name.startsWith('deposit') && mintedFromZero) {
    return { kind: 'stake', confidence: 'low' };
  }
  if ((name.startsWith('withdraw') || name.startsWith('redeem')) && burnedToZero) {
    return { kind: 'unstake', confidence: 'low' };
  }

  /* --- 9. Plain movement. --- */
  if (name === 'approve' || name === 'setapprovalforall') {
    return { kind: 'approve', confidence: 'high' };
  }
  if (name === 'delegate' || name === 'castvote' || name === 'vote') {
    return { kind: name === 'delegate' ? 'delegate' : 'contract_call', confidence: 'high' };
  }
  if (inflow && outflow) {
    // Both directions with no name we recognise is, in practice, a trade.
    return { kind: 'swap', confidence: 'low' };
  }
  if (inflow) {
    return { kind: 'transfer_in', confidence: name ? 'low' : 'medium' };
  }
  if (outflow) {
    return { kind: 'transfer_out', confidence: name ? 'low' : 'medium' };
  }

  /* --- 10. Nothing moved. --- */
  if (name) return { kind: 'contract_call', confidence: 'medium' };
  return { kind: 'unclassified', confidence: 'low' };
}

/** The Ethereum-shaped half of the Blockscout engine, in one object. */
export const ETHEREUM_LEDGER_SPEC: BlockscoutSpec = {
  chain: 'ethereum',
  explorer: EXPLORER,
  nativeSymbol: 'ETH',
  nativeAddress: NATIVE_ASSET,
  tokens: ETHEREUM_LEDGER_TOKENS,
  knownContracts: KNOWN_CONTRACTS,
  functionProtocols: FUNCTION_PROTOCOLS,
  staticSelectors: STATIC_SELECTORS,
  classify,
};

