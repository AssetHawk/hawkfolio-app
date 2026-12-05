import { describe, expect, it } from 'vitest';

import { cleanXprAccount, isValidXprAccount } from './chains';

/**
 * XPR Network account names are the one "address" in this app with no checksum
 * at all, so this regex is the entire defence against a typo — there is no
 * second line. Worth pinning precisely.
 */
describe('isValidXprAccount', () => {
  it('accepts real account name shapes', () => {
    for (const name of ['alice', 'a', 'alice.xpr', 'protonnz', '1115', 'abcde12345xy']) {
      expect(isValidXprAccount(name), name).toBe(true);
    }
  });

  it('accepts the @name form Proton wallets display', () => {
    expect(isValidXprAccount('@alice')).toBe(true);
    expect(isValidXprAccount('  @Alice  ')).toBe(true);
  });

  it('rejects digits outside the Antelope alphabet', () => {
    // 6-9 and 0 are genuinely not encodable in a name, so these are the only
    // typos this function can actually catch.
    for (const name of ['alice6', 'alice0', 'alice9']) {
      expect(isValidXprAccount(name), name).toBe(false);
    }
  });

  it('rejects names longer than 12 characters', () => {
    expect(isValidXprAccount('abcde12345xy')).toBe(true);
    expect(isValidXprAccount('abcde12345xyz')).toBe(false);
  });

  it('rejects a leading or trailing dot, and the empty string', () => {
    for (const name of ['.alice', 'alice.', '', '.', '@']) {
      expect(isValidXprAccount(name), JSON.stringify(name)).toBe(false);
    }
  });

  it('rejects characters from other chains, so a pasted EVM or XRP address fails', () => {
    expect(isValidXprAccount('0x1234567890abcdef1234567890abcdef12345678')).toBe(false);
    expect(isValidXprAccount('rLNaPoKeeBjZe2qs6x52yVPZpZ8td4dc6w')).toBe(false);
  });
});

describe('cleanXprAccount', () => {
  it('strips the @ and folds case, because neither carries information', () => {
    expect(cleanXprAccount('  @Alice ')).toBe('alice');
    expect(cleanXprAccount('BOB')).toBe('bob');
  });

  it('only strips a leading @, never one inside the name', () => {
    expect(cleanXprAccount('a@b')).toBe('a@b');
  });
});
