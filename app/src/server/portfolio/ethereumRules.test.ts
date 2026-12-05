/**
 * Tests for the Ethereum ledger classifier.
 *
 * The reason these exist is the same reason `basisEngine.test.ts` does: on this
 * chain a misclassification does not look like a bug. Every one of Lido's
 * `submit`, Aave's `supply` and WETH's `deposit` mints a token from the zero
 * address, and any of them read as a reward produces income equal to the whole
 * deposit — a plausible, confident, wrong number that flows straight into a tax
 * summary. Flare had exactly this failure with WFLR (143 wraps against 426 real
 * claims) and it was caught by a probe rather than by a test. This is the test.
 *
 * The assertions are about *ordering* more than about individual rules. The
 * classifier is a first-match-wins chain, so what matters is that the strong
 * evidence sits above the weak: a named contract's meaning above the generic
 * mint rules, and the mint rules above the "something arrived, call it a
 * transfer" fallback.
 */

import { describe, expect, it } from 'vitest';
import type { MovedAsset } from './blockscout';
import { ETHEREUM_LEDGER_SPEC, ETHEREUM_LEDGER_TOKENS } from './ethereumRules';

const WETH = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
const STETH = '0xae7ab96520de3a18e5e111b5eaab095312d7fe84';
const WSTETH = '0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0';
const AAVE_V3 = '0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2';
const UNI_V3_ROUTER = '0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45';
const UNIVERSAL_ROUTER = '0x3fc91a3afd70395cd496c647d5a6cc9d4b2b7fad';
const UNKNOWN = '0x00000000000000000000000000000000deadbeef';

function asset(symbol: string, direction: 'in' | 'out'): MovedAsset {
  return { address: 'x', symbol, amount: 1, direction, verified: true };
}

/** Call the classifier the way the engine does, deriving the flags it derives. */
function classify(options: {
  name?: string;
  to?: string;
  assets?: MovedAsset[];
  mintedFromZero?: boolean;
  burnedToZero?: boolean;
}) {
  const assets = options.assets ?? [];
  return ETHEREUM_LEDGER_SPEC.classify({
    name: options.name ?? '',
    to: options.to ?? '',
    assets,
    inflow: assets.some((a) => a.direction === 'in'),
    outflow: assets.some((a) => a.direction === 'out'),
    mintedFromZero: options.mintedFromZero ?? false,
    burnedToZero: options.burnedToZero ?? false,
  });
}

describe('the mint traps', () => {
  it('does not call a WETH wrap income, even though it mints from 0x0', () => {
    const result = classify({
      name: 'deposit',
      to: WETH,
      assets: [asset('WETH', 'in'), asset('ETH', 'out')],
      mintedFromZero: true,
    });
    expect(result.kind).toBe('wrap');
    expect(result.confidence).toBe('high');
  });

  it('does not call a Lido stake income, even though it mints from 0x0', () => {
    // `submit(address)` — the ETH that paid for the stETH left in the same
    // transaction, so calling the mint a reward would count the deposit twice:
    // once as income and once as a still-held ETH lot.
    const result = classify({
      name: 'submit',
      to: STETH,
      assets: [asset('stETH', 'in'), asset('ETH', 'out')],
      mintedFromZero: true,
    });
    expect(result.kind).toBe('stake');
    expect(result.confidence).toBe('high');
  });

  it('does not call an Aave supply income, even though the aToken mints from 0x0', () => {
    const result = classify({
      name: 'supply',
      to: AAVE_V3,
      assets: [asset('AUSDC', 'in'), asset('USDC', 'out')],
      mintedFromZero: true,
    });
    // `stake` carries basis across rather than realizing it, which is the whole
    // point: supplying to Aave is not a disposal.
    expect(result.kind).toBe('stake');
  });

  it('reaches the generic vault rule only when the contract is unknown', () => {
    const result = classify({
      name: 'deposit',
      to: UNKNOWN,
      assets: [asset('vTKN', 'in'), asset('USDC', 'out')],
      mintedFromZero: true,
    });
    expect(result.kind).toBe('stake');
    // Low, because nothing here says what the vault is — the honest reading.
    expect(result.confidence).toBe('low');
  });
});

describe('wrapping', () => {
  it('reads WETH withdraw as an unwrap', () => {
    expect(classify({ name: 'withdraw', to: WETH, burnedToZero: true }).kind).toBe(
      'unwrap'
    );
  });

  it('treats wstETH as a wrap and not a second stake', () => {
    // The stake already happened when the stETH was minted. Calling this one a
    // stake too would double the staking figures without changing any basis.
    expect(classify({ name: 'wrap', to: WSTETH }).kind).toBe('wrap');
    expect(classify({ name: 'unwrap', to: WSTETH }).kind).toBe('unwrap');
  });

  it('does not treat a deposit into some other contract as a wrap', () => {
    const result = classify({
      name: 'deposit',
      to: UNKNOWN,
      assets: [asset('USDC', 'out')],
    });
    expect(result.kind).not.toBe('wrap');
  });
});

describe('lending', () => {
  it('separates borrowing from repaying, in both spellings', () => {
    expect(classify({ name: 'borrow', to: AAVE_V3 }).kind).toBe('borrow');
    expect(classify({ name: 'repay', to: AAVE_V3 }).kind).toBe('repay');
    expect(classify({ name: 'repaywithatokens', to: AAVE_V3 }).kind).toBe('repay');
  });

  it('does not read a repay as a borrow because the word appears', () => {
    // `borrowAllowance`-style names and `repay` both contain the other's stem in
    // some ABIs; the borrow rule excludes repay explicitly.
    expect(classify({ name: 'repayborrow', to: UNKNOWN }).kind).toBe('repay');
  });
});

describe('swaps', () => {
  it('names a Uniswap V3 exact-input swap', () => {
    const result = classify({
      name: 'exactInputSingle'.toLowerCase(),
      to: UNI_V3_ROUTER,
      assets: [asset('USDC', 'in'), asset('WETH', 'out')],
    });
    expect(result.kind).toBe('swap');
    expect(result.confidence).toBe('high');
  });

  it('reads an opaque Universal Router execute as a swap only when both sides moved', () => {
    const both = classify({
      name: 'execute',
      to: UNIVERSAL_ROUTER,
      assets: [asset('USDC', 'in'), asset('WETH', 'out')],
    });
    expect(both.kind).toBe('swap');
    // Medium, not high: `execute` is one entry point for swaps, wraps and NFT
    // purchases alike, so the router's identity is evidence but not proof.
    expect(both.confidence).toBe('medium');

    // One-sided `execute` must not become a swap on the router's name alone.
    const oneSided = classify({
      name: 'execute',
      to: UNIVERSAL_ROUTER,
      assets: [asset('USDC', 'in')],
    });
    expect(oneSided.kind).toBe('transfer_in');
  });
});

describe('income', () => {
  it('treats a claim that paid something as income', () => {
    const result = classify({ name: 'claim', to: UNKNOWN, assets: [asset('TKN', 'in')] });
    expect(result.kind).toBe('reward_claim');
    expect(result.confidence).toBe('medium');
  });

  it('records a claim that paid nothing visible at low confidence, not as zero', () => {
    // Either it paid somewhere we cannot see or it paid nothing at all. Those
    // need opposite treatment, so neither is assumed.
    const result = classify({ name: 'claimRewards'.toLowerCase(), to: UNKNOWN });
    expect(result.kind).toBe('reward_claim');
    expect(result.confidence).toBe('low');
  });

  it('treats collecting Uniswap fees as income', () => {
    const result = classify({ name: 'collect', assets: [asset('WETH', 'in')] });
    expect(result.kind).toBe('reward_claim');
  });

  it('does not invent income from a bare inbound transfer', () => {
    expect(classify({ assets: [asset('USDC', 'in')] }).kind).toBe('transfer_in');
  });
});

describe('plain movement and nothing at all', () => {
  it('classifies approvals, which move nothing', () => {
    expect(classify({ name: 'approve', to: UNKNOWN }).kind).toBe('approve');
    expect(classify({ name: 'setapprovalforall', to: UNKNOWN }).kind).toBe('approve');
  });

  it('says unclassified rather than guessing when there is no name and no movement', () => {
    const result = classify({});
    expect(result.kind).toBe('unclassified');
    expect(result.confidence).toBe('low');
  });

  it('reads an unnamed two-sided transaction as a trade, at low confidence', () => {
    const result = classify({ assets: [asset('USDC', 'in'), asset('WETH', 'out')] });
    expect(result.kind).toBe('swap');
    expect(result.confidence).toBe('low');
  });
});

describe('the registry', () => {
  it('is keyed by lower-cased address and carries decimals', () => {
    for (const [address, spec] of Object.entries(ETHEREUM_LEDGER_TOKENS)) {
      expect(address).toBe(address.toLowerCase());
      expect(address).toMatch(/^0x[0-9a-f]{40}$/);
      expect(spec.decimals).toBeGreaterThan(0);
    }
  });

  it('knows the two stablecoins that are not 18 decimals', () => {
    // Reading USDC as 18 decimals understates a balance by a factor of a
    // trillion, which is the sort of error that reads as an empty wallet.
    expect(ETHEREUM_LEDGER_TOKENS['0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'].decimals).toBe(6);
    expect(ETHEREUM_LEDGER_TOKENS['0xdac17f958d2ee523a2206206994597c13d831ec7'].decimals).toBe(6);
  });

  it('covers both Lido tokens, since they behave differently', () => {
    expect(ETHEREUM_LEDGER_TOKENS[STETH]?.symbol).toBe('stETH');
    expect(ETHEREUM_LEDGER_TOKENS[WSTETH]?.symbol).toBe('wstETH');
  });
});
