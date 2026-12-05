/**
 * Flare transaction ledger — the chain-specific half.
 *
 * Turns a Flare address's raw explorer history into labelled events the rest
 * of the app can reason about. This is the foundation the claims tracker, cost
 * basis, realized P&L and position history are all built on: none of them can
 * say anything until something has written down *what happened and when*.
 *
 * ## What is here and what is not
 *
 * The mechanism — paging Blockscout's three account endpoints, learning
 * selector names from `tokentx`, grouping movements by transaction, netting the
 * native coin, and the idempotent upsert — is in `blockscout.ts` and is shared
 * with Ethereum. This file is only the things that are true of *Flare*: which
 * contracts matter, what a function name means here, and which tokens are
 * trusted.
 *
 * ## The classification trap that matters most
 *
 * On Flare, wrapping FLR mints WFLR **from the zero address** — byte for byte
 * the same shape as a reward being minted into the wallet. On this account
 * alone there are 143 wraps against 426 genuine FTSO claims. A classifier that
 * treats "minted from 0x0" as income overstates reported income by a third,
 * and every downstream number inherits the error. `deposit()` on WNat is
 * therefore checked *before* any mint rule, and `wrap` is deliberately kept
 * out of `INCOME_KINDS`.
 *
 * ## Honesty about what we don't know
 *
 * Every entry carries a `confidence`. Anything we inferred from token movement
 * alone says so, and anything we could not read at all lands as
 * `unclassified` rather than being dropped or guessed into a plausible bucket.
 * A tax-prep aid that hides its uncertainty is worse than one that admits it.
 */

import {
  ingestBlockscoutAddress,
  type BlockscoutSpec,
  type Classification,
  type ClassifyInput,
  type IngestResult,
  type KnownContract,
} from './blockscout';
import { dbWallets } from './db';
import { FLARE_TOKENS, NATIVE_FLARE } from './flareTokens';
import type { Owner } from './owner';

export type { IngestResult };

const EXPLORER = 'https://flare-explorer.flare.network';

/* ------------------------------------------------------------- contracts --- */

/**
 * Contracts whose identity changes what a call *means*. Every name here was
 * resolved against Blockscout's verified-contract endpoint or an on-chain
 * `name()` call — none are guessed.
 */
const KNOWN_CONTRACTS: Record<string, KnownContract> = {
  // --- Flare system contracts. These are the claims the user cares about. ---
  /** FTSO V2 rewards. Hundreds of calls on a busy account. */
  '0xc8f55c5aa2c752ee285bd872855c749f4ee6239b': {
    label: 'FTSO rewards',
    inboundKind: 'reward_claim',
  },
  /** FTSO V1 rewards, still claimable for old epochs. 189 calls. */
  '0x85627d71921ae25769f5370e482ada5e1e418d37': {
    label: 'FTSO rewards (V1)',
    inboundKind: 'reward_claim',
  },
  /** FlareDrop. The periodic distribution to WFLR holders. */
  '0x9c7a4c83842b29bb4a082b0e689cb9474bd938d0': {
    label: 'FlareDrop',
    inboundKind: 'reward_claim',
  },
  /** Rewards for bonding FLR to a validator. */
  '0xc0cf3aaf93bd978c5bc662564aa73e331f2ec0b5': {
    label: 'Validator rewards',
    inboundKind: 'reward_claim',
  },
  /** rFLR, the incentive token. Its own distributor mints it. */
  '0x26d460c3cf931fb2014fa436a49e3af08619810e': {
    label: 'rFLR incentives',
    inboundKind: 'reward_claim',
  },

  // --- Tokens and protocols. Named, but classified by function name. ---
  /** WNat. Wrap, unwrap, and FTSO delegation all live here. */
  '0x1d80c49bbbcd1c0911346656b529df9e5c2f783d': { label: 'WFLR (wrapped FLR)' },
  /** Sceptre liquid staking. `submit()` mints sFLR. */
  '0x12e605bc104e93b45e1ad99f9e555f659051c2bb': { label: 'Sceptre staking' },
  '0x088eecb467b3968da36c71f05023a1d3133b2b83': { label: 'Enosys DEX' },
  '0x12245b3fe351ec3be15ef971f31927af1292ff40': { label: 'Pangolin staking' },
  '0xd9770b1c7a6ccd33c75b5bcb1c0078f46be46657': { label: 'Enosys DEX V3' },
  '0xee5ff5bc5f852764b5584d92a4d592a53dc527da': { label: 'SparkDEX V3' },
  '0xfa91f48c0be14ed2332276ae705dc70fd3f14b3a': { label: 'SparkDEX V3.1' },
  '0xad552a648c74d49e10027ab8a618a3ad4901c5be': { label: 'FXRP (FAssets)' },
};

/**
 * Last-resort source naming, by decoded function name.
 *
 * Only reached when the counterparty is genuinely unknowable: an executor
 * triggered the call, so the address never appears in the user's `txlist`, and
 * the tokens were minted from the zero address, so nothing else names a
 * sender. The `autoClaim` rows on a busy account are all of this shape.
 *
 * `autoClaim` is safe to attribute — it is the FTSO reward managers' batch
 * entry point and nothing else in the Flare ecosystem uses that name. Rows
 * named this way keep whatever confidence the classifier gave them; naming the
 * source is not the same as being sure of it, and the label says
 * "auto-claimed" so the user can tell the two paths apart.
 */
const FUNCTION_PROTOCOLS: Record<string, string> = {
  autoclaim: 'FTSO rewards (auto-claimed)',
};

/** WNat, spelled once. Wrapping is the highest-volume misclassification risk. */
const WNAT = '0x1d80c49bbbcd1c0911346656b529df9e5c2f783d';
const SFLR = '0x12e605bc104e93b45e1ad99f9e555f659051c2bb';

/**
 * Selectors we recognise without help from `tokentx`. Kept small on purpose:
 * anything that moves a token gets its real name from Blockscout's decoder, so
 * this list only needs to cover calls that move *nothing* and would otherwise
 * be an opaque 4-byte string. All four are ERC-20/staking standards.
 */
const STATIC_SELECTORS: Record<string, string> = {
  '0x095ea7b3': 'approve',
  '0xa9059cbb': 'transfer',
  '0xd0e30db0': 'deposit',
  '0x2e1a7d4d': 'withdraw',
  '0xa694fc3a': 'stake',
  '0xb88a802f': 'getReward',
  '0x3d18b912': 'getReward',
  '0xe9fad8ee': 'exit',

  /**
   * Resolved against the 4-byte directory after the first probe run left many
   * rows unclassified. Each of these appears on a busy account dozens to
   * hundreds of times and moves **no ERC-20**, so Blockscout's decoder never
   * sees them and the learned map cannot help.
   */
  /** `claim(address,address,uint256,bool)` — validator rewards, FlareDrop. */
  '0xb2c12192': 'claim',
  /** `claim(address[],address)` — batch claim, native payout. */
  '0x25181bb0': 'claim',
  /** `claim(address,address,uint24,bool,…)` — FTSO V2 RewardManager. */
  '0x8e33aba5': 'claim',
  /** `claimRewards(uint256[],uint256)` — rFLR distributor. */
  '0x0f1d1e31': 'claimRewards',
  '0xa50d5f3d': 'claimRewards',
  /** `autoClaim(…)` — an executor claiming on the user's behalf. */
  '0x8dc305fa': 'autoClaim',
  '0x15f253fb': 'autoClaim',
  /** `batchDelegate(address[],uint256[])` — FTSO delegation on WNat. */
  '0xdc4fcda7': 'batchDelegate',
  /**
   * `compound(uint256)` — Pangolin harvests the position's pending rewards and
   * restakes them without ever moving a token out of the contract. Income the
   * explorer gives us no amount for; see the classifier.
   */
  '0xaa5f7e26': 'compound',
  /** Permit2 and friends. Approvals, not movement. */
  '0x87517c45': 'approve',
  '0xc360ed1c': 'approve',
  /** `castVote(uint256,uint8)` — governance, nothing moves. */
  '0x56781388': 'castVote',
};

/* -------------------------------------------------------- classification --- */

/**
 * Decide what a transaction was.
 *
 * Rules are ordered by how much evidence they rest on, strongest first, and
 * the first match wins. That ordering is the whole algorithm — in particular
 * the wrap/unwrap checks sit above everything that looks at mints, because on
 * Flare a wrap *is* a mint from the zero address and would otherwise be read
 * as income.
 */
function classify({
  name,
  to,
  assets,
  inflow,
  outflow,
  mintedFromZero,
  burnedToZero,
}: ClassifyInput): Classification {
  const known = KNOWN_CONTRACTS[to];

  /* --- 1. Wrapping. Must precede every mint/burn rule. --- */
  if (to === WNAT && (name === 'deposit' || name.startsWith('deposit'))) {
    return { kind: 'wrap', confidence: 'high' };
  }
  if (to === WNAT && (name === 'withdraw' || name.startsWith('withdraw'))) {
    return { kind: 'unwrap', confidence: 'high' };
  }

  /* --- 2. Named reward contracts paying out. The claims the user wants. --- */
  if (known?.inboundKind && inflow) {
    // `autoClaim` is a third party triggering the claim on the user's behalf.
    // Same income, different control — the user asked for these to be
    // distinguishable, and it is the one distinction the chain makes for us.
    const auto = name.includes('autoclaim');
    return {
      kind: auto ? 'reward_auto' : known.inboundKind,
      confidence: 'high',
    };
  }

  /* --- 3. Liquidity, by decoded name. --- */
  if (name.includes('addliquidity') || name === 'increaseliquidity') {
    return { kind: 'lp_add', confidence: 'high' };
  }
  if (name.includes('removeliquidity') || name === 'decreaseliquidity') {
    return { kind: 'lp_remove', confidence: 'high' };
  }

  /* --- 4. Swaps. --- */
  if (name.startsWith('swap')) {
    return { kind: 'swap', confidence: 'high' };
  }

  /* --- 5. FAssets. --- */
  if (name === 'executeminting' || name === 'reserveCollateral'.toLowerCase()) {
    return { kind: 'fasset_mint', confidence: 'high' };
  }
  /**
   * `redeem` is not enough on its own — Compound-fork lending markets spell
   * withdrawing your supplied collateral `redeemUnderlying`, and there can be many
   * of those on an account. Calling them FAsset redemptions would put FXRP
   * movements in the ledger that never happened. Require the FAsset to
   * actually be present.
   */
  if (name.includes('redeem') && assets.some((a) => a.symbol === 'FXRP')) {
    return { kind: 'fasset_redeem', confidence: 'medium' };
  }

  /* --- 6. Staking. Sceptre's `submit()` is a stake, not a governance vote. --- */
  if (to === SFLR && name === 'submit') {
    return { kind: 'stake', confidence: 'high' };
  }
  if (name === 'stake' || name.startsWith('stake') || name === 'enter') {
    return { kind: 'stake', confidence: 'high' };
  }
  if (name === 'unstake' || name.startsWith('unstake') || name === 'exit') {
    return { kind: 'unstake', confidence: 'high' };
  }

  /* --- 7. Delegation. --- */
  if (name.includes('delegate')) {
    return { kind: 'delegate', confidence: 'high' };
  }

  /* --- 8. Lending. --- */
  if (name.includes('borrow') && !name.includes('repay')) {
    return { kind: 'borrow', confidence: 'medium' };
  }
  if (name.includes('repay')) {
    return { kind: 'repay', confidence: 'medium' };
  }

  /* --- 9. Generic claims, from contracts we have not named. --- */
  if (name.includes('claim') && inflow) {
    return {
      kind: name.includes('autoclaim') ? 'reward_auto' : 'reward_claim',
      confidence: known ? 'high' : 'medium',
    };
  }
  if ((name === 'getreward' || name === 'harvest') && inflow) {
    return { kind: 'reward_claim', confidence: 'medium' };
  }

  /**
   * A claim where nothing visibly arrived.
   *
   * Two cases hide here and they need opposite treatment, so neither is
   * assumed. Either the reward was paid somewhere we cannot see — Pangolin's
   * `compound` restakes without a transfer — or the claim ran against an empty
   * balance and paid nothing at all. Both are recorded as income at `low`
   * confidence with no amount, which is the honest reading: something the user
   * must check rather than a number we invented. The claims tracker will
   * surface zero-amount income as incomplete data.
   */
  if (name === 'compound' || (name.includes('claim') && !outflow)) {
    return {
      kind: name.includes('autoclaim') ? 'reward_auto' : 'reward_claim',
      confidence: 'low',
    };
  }

  /* --- 9b. Governance. Nothing moves and nothing is owed. --- */
  if (name === 'castvote' || name === 'vote') {
    return { kind: 'contract_call', confidence: 'high' };
  }

  /* --- 10. Deposits and withdrawals into vaults we cannot name. --- */
  if (name === 'deposit' && mintedFromZero) {
    return { kind: 'stake', confidence: 'low' };
  }
  if (name === 'withdraw' && burnedToZero) {
    return { kind: 'unstake', confidence: 'low' };
  }

  /* --- 11. Plain movement. --- */
  if (name === 'approve') {
    return { kind: 'approve', confidence: 'high' };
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

  /* --- 12. Nothing moved. --- */
  if (name) return { kind: 'contract_call', confidence: 'medium' };
  return { kind: 'unclassified', confidence: 'low' };
}

/** The Flare-shaped half of the Blockscout engine, in one object. */
export const FLARE_LEDGER_SPEC: BlockscoutSpec = {
  chain: 'flare',
  explorer: EXPLORER,
  nativeSymbol: 'FLR',
  nativeAddress: NATIVE_FLARE,
  tokens: FLARE_TOKENS,
  knownContracts: KNOWN_CONTRACTS,
  functionProtocols: FUNCTION_PROTOCOLS,
  staticSelectors: STATIC_SELECTORS,
  classify,
};

/* -------------------------------------------------------------- ingestion --- */

/**
 * Ingest every Flare wallet the owner has.
 *
 * Returns per-address results rather than throwing, so one unreachable
 * explorer does not lose the wallets that did read cleanly.
 */
export async function ingestFlareLedger(owner: Owner): Promise<IngestResult[]> {
  const wallets = await dbWallets.fetch(
    { ...owner.filter, chain: 'flare' },
    { limit: 20 }
  );

  const results: IngestResult[] = [];
  for (const wallet of wallets) {
    results.push(
      await ingestBlockscoutAddress(
        owner,
        String(wallet._id),
        wallet.address,
        FLARE_LEDGER_SPEC
      )
    );
  }
  return results;
}

/**
 * What this file still cannot see, recorded so it stays a known gap.
 *
 * - **Rewards that never move.** Pangolin's `compound` restakes pending PFL
 *   inside the contract; 179 of those exist here and carry no amount. They are
 *   classified as income at `low` confidence with nothing attached, which the
 *   claims tracker must surface as incomplete rather than as zero.
 * - **Two unnamed contracts**, `0x45aaa2e3…` (154 calls) and `0x7ec23221…`
 *   (75), both calling `claim(address[],address)`. Neither is verified on
 *   Blockscout, so the protocol behind them is unknown even though the action
 *   is not.
 * - **Event logs.** Anything a protocol only emits as a log — AMM fee accrual,
 *   rebasing balances — is invisible to all three account endpoints.
 */
export const LEDGER_KNOWN_GAPS = [
  'Rewards that are restaked inside the claim call move no tokens, so they are recorded without an amount.',
  'Some rewards come from contracts that are not verified on the explorer, so we show the paying address instead of a name.',
  'Auto-claimed rewards are minted rather than sent, so they have no paying address — only the reward type.',
  'Values that change without a transaction (rebasing balances, fees accruing inside a pool) are not part of this history.',
] as const;
