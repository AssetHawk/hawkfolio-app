import { describe, expect, it } from 'vitest';

import { encodeStringArg } from './flareSmartAccount';

/** The three parts of a dynamic-string argument, one word each. */
function words(encoded: string): string[] {
  return encoded.match(/.{64}/g) ?? [];
}

describe('encodeStringArg', () => {
  const address = 'rLNaPoKeeBjZe2qs6x52yVPZpZ8td4dc6w';

  it('lays out offset, length, then bytes', () => {
    const parts = words(encodeStringArg(address));
    // Offset is always 32: the string is the only argument, so its data starts
    // immediately after the single head word.
    expect(BigInt(`0x${parts[0]}`)).toBe(32n);
    expect(BigInt(`0x${parts[1]}`)).toBe(BigInt(address.length));
    const body = Buffer.from(parts.slice(2).join(''), 'hex').toString('utf8');
    expect(body.slice(0, address.length)).toBe(address);
  });

  it('pads the body to a whole number of words', () => {
    // 34 bytes spans two words, so offset + length + body is four. Every
    // encoding is a multiple of 64 hex chars, and a short one would shift every
    // following word if there ever is one.
    expect(encodeStringArg(address).length % 64).toBe(0);
    expect(words(encodeStringArg(address))).toHaveLength(4);
    // 32 bytes exactly must not gain an empty third word of padding.
    expect(words(encodeStringArg('a'.repeat(32)))).toHaveLength(3);
    expect(words(encodeStringArg('a'.repeat(33)))).toHaveLength(4);
  });

  it('pads with zeroes on the right, unlike a number', () => {
    const parts = words(encodeStringArg('r1'));
    expect(parts[2].startsWith('7231')).toBe(true);
    expect(parts[2].slice(4)).toBe('0'.repeat(60));
  });

  it('does not normalise the address', () => {
    // XRPL addresses are base58 and case-sensitive: two casings are two
    // different accounts, and folding them would derive the wrong one.
    expect(encodeStringArg(address)).not.toBe(encodeStringArg(address.toLowerCase()));
  });
});
