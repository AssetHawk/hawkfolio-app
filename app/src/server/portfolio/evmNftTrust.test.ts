/**
 * Cases here use invented collection names in the shapes real art collections
 * take. A spam heuristic tested against only spam proves little, so the
 * positive cases cover ordinary names: plain words, CamelCase, trailing digits,
 * dotted names and mixed case.
 *
 * The negative cases matter more than the positive ones. A false positive here
 * silently anonymises a collection the owner really owns, and the only way to
 * catch that is to pin ordinary names down.
 */

import { describe, expect, it } from 'vitest';
import { classifyEvmNft } from './evmNftTrust';

function classify(name: string | null, symbol: string | null = null, contract = '0xabc') {
  return classifyEvmNft({ contract, name, symbol });
}

describe('classifyEvmNft — ordinary art collections', () => {
  /*
   * If any of these ever starts coming back as `suspect`, the rule has widened
   * too far and is eating a user's actual property.
   */
  const real: [string, string | null][] = [
    ['Example Badge NFT', 'EXBADGE'],
    ['Sample Foxes', 'SFOX'],
    ['DemoSeries2', 'DS2'],
    ['The Example Cats', 'TEC'],
    ['Catch the Demo', 'CTD'],
    ['Sample Sweeper', 'SSWP'],
    ['ExampleBones', 'EBN'],
    ['ExampleBonesTraitCrates', 'EBTC'],
    ['Way to Examples', 'WTE'],
    ['The Sample Knights', 'TSK'],
    ['Demo Bulls Marketing NFT', 'DBMN'],
  ];

  for (const [name, symbol] of real) {
    it(`keeps ${JSON.stringify(name)}`, () => {
      expect(classify(name, symbol)).toEqual({ kind: 'art' });
    });
  }
});

describe('classifyEvmNft — bait language', () => {
  it('flags the two security-warning campaigns', () => {
    expect(classify('ATTENTION SECURITY WARNING', 'WARNING').kind).toBe('suspect');
    expect(classify('FLARE SECURITY WARNING', 'WARNING').kind).toBe('suspect');
  });

  it('flags a protocol impersonation offering a coupon', () => {
    // Symbol is bare "SparkDEX" — a DEX the owner genuinely uses, which is what
    // makes this the most dangerous name in the set.
    expect(classify('A SparkDEX Governance Coupon', 'SparkDEX').kind).toBe('suspect');
  });

  it('names the shape rather than calling it a scam', () => {
    const verdict = classify('ATTENTION SECURITY WARNING', 'WARNING');
    if (verdict.kind !== 'suspect') throw new Error('expected suspect');
    expect(verdict.reason).toContain('warning, alert or claimable reward');
    // The gallery never says "this is fraud" — it says what it observed.
    expect(verdict.reason).not.toMatch(/scam is|fraud|malicious/i);
  });

  it('matches whole words only, so a real name is not caught by its letters', () => {
    // "unlock" is a bait word; "Unlockable Worlds" would be, but "Bloodlocked"
    // must not be, and neither must a name that merely contains "art"-like runs.
    expect(classify('Rewarding Studio', 'RWS').kind).toBe('art');
    expect(classify('Alerted Apes', 'AA').kind).toBe('art');
  });
});

describe('classifyEvmNft — sort-order hijacking', () => {
  it('flags names that are bare punctuation', () => {
    expect(classify('!', '     !').kind).toBe('suspect');
    expect(classify('! O', '      ! O').kind).toBe('suspect');
    expect(classify('! H', '     ! H').kind).toBe('suspect');
    expect(classify('!J', null).kind).toBe('suspect');
  });

  it('flags a symbol padded with leading spaces even when the name looks fine', () => {
    // The padding is the whole tell, so it is checked before any trimming.
    const verdict = classify('Perfectly Normal Apes', '   PNA');
    expect(verdict.kind).toBe('suspect');
    if (verdict.kind !== 'suspect') throw new Error('expected suspect');
    expect(verdict.reason).toContain('blank space');
  });

  it('flags the emoji alert names', () => {
    expect(classify('#🚨Wallet Alert', 'ALERT').kind).toBe('suspect');
    expect(classify('! IMPORTANT ALERT 🚨', '! IMPORTANT ALERT 🚨').kind).toBe('suspect');
  });
});

describe('classifyEvmNft — domains in the name', () => {
  it('flags a name that is a web address', () => {
    // Same attack flarePools.ts found on the token side.
    expect(classify('Owem.org ❙ bridge', 'OWEM').kind).toBe('suspect');
    expect(classify('Flaro.org', 'FLARO').kind).toBe('suspect');
    expect(classify('visit flare-rewards.xyz', 'FR').kind).toBe('suspect');
  });

  it('does not mistake a dotted or camel-cased real name for a domain', () => {
    expect(classify('Way to Examples', 'WTE').kind).toBe('art');
    expect(classify('Demo.Series', 'DS').kind).toBe('art');
  });
});

describe('classifyEvmNft — DeFi position receipts', () => {
  /*
   * These four are well-known public DEX position-NFT contracts. The first three
   * are read and *valued* by flarePools.ts, so a gallery tile would be the same
   * asset counted twice.
   */
  const positions: [string, string, string][] = [
    ['0xEE5FF5Bc5F852764b5584d92A4d592A53DC527da', 'SparkDex V3 Positions NFT-V1', 'SparkDEX V3'],
    ['0xfa91F48C0BE14Ed2332276Ae705dc70FD3F14B3A', 'SparkDex V3 Positions NFT-V1', 'SparkDEX V3.1'],
    ['0xD9770b1C7A6ccd33C75b5bcB1c0078f46bE46657', 'EnosysDEX V3 Positions NFT-V1', 'Enosys DEX V3'],
    ['0x12245B3Fe351ec3BE15EF971f31927Af1292Ff40', 'Pangolin Staking Positions', 'Pangolin'],
  ];

  for (const [contract, name, label] of positions) {
    it(`excludes ${label}`, () => {
      const verdict = classifyEvmNft({ contract, name, symbol: 'POS' });
      expect(verdict.kind).toBe('position');
      if (verdict.kind !== 'position') throw new Error('expected position');
      expect(verdict.label).toContain(label);
    });
  }

  it('matches the contract regardless of address casing', () => {
    // Blockscout returns checksummed addresses; the store keeps them lowercased.
    expect(
      classifyEvmNft({
        contract: '0xee5ff5bc5f852764b5584d92a4d592a53dc527da',
        name: 'SparkDex V3 Positions NFT-V1',
        symbol: 'SPARKDEX-V3-POS',
      }).kind,
    ).toBe('position');
  });

  it('takes precedence over every other rule', () => {
    // A position manager whose name would otherwise trip the bait rule must
    // still be dropped rather than stored anonymously — a hidden tile for it
    // would still be the same asset appearing twice.
    expect(
      classifyEvmNft({
        contract: '0xD9770b1C7A6ccd33C75b5bcB1c0078f46bE46657',
        name: '! REWARD claim',
        symbol: null,
      }).kind,
    ).toBe('position');
  });
});

describe('classifyEvmNft — nothing to show', () => {
  it('anonymises a contract with no name or symbol without accusing it', () => {
    const verdict = classify(null, null);
    expect(verdict.kind).toBe('suspect');
    if (verdict.kind !== 'suspect') throw new Error('expected suspect');
    expect(verdict.reason).toContain('publishes no name at all');
  });

  it('treats whitespace-only text as no name', () => {
    // Also caught by the sort-hijack rule; either verdict anonymises it, and the
    // reason should not claim a name exists.
    expect(classify('   ', '   ').kind).toBe('suspect');
  });
});
