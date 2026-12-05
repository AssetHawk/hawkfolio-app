import { describe, expect, it } from 'vitest';
import { normalizeReturnedAddresses, parseBip122Account } from './bitcoinWalletConnect';

/* --- the account identifier --- */

describe('parseBip122Account', () => {
  it('reads the address out of a CAIP-10 account string', () => {
    expect(
      parseBip122Account(['bip122:000000000019d6689c085ae165831e93:bc1qtestaddressone']),
    ).toBe('bc1qtestaddressone');
  });

  it('ignores accounts from other namespaces', () => {
    expect(
      parseBip122Account([
        'eip155:1:0x0000000000000000000000000000000000000001',
        'bip122:000000000019d6689c085ae165831e93:bc1qtestaddresstwo',
      ]),
    ).toBe('bc1qtestaddresstwo');
  });

  it('returns null when the wallet shared no bitcoin account', () => {
    expect(parseBip122Account([])).toBeNull();
    expect(parseBip122Account(undefined)).toBeNull();
    expect(parseBip122Account(['eip155:1:0x01'])).toBeNull();
  });

  // A truncated entry must not be read as an address. Half a CAIP-10 string is
  // not evidence of anything, and a blank address would be swept as a lookup.
  it('rejects a malformed account string rather than guessing', () => {
    expect(parseBip122Account(['bip122:000000000019d6689c085ae165831e93'])).toBeNull();
    expect(parseBip122Account(['bip122:000000000019d6689c085ae165831e93:'])).toBeNull();
  });
});

/* --- the returned address set --- */

describe('normalizeReturnedAddresses', () => {
  it('keeps plain payment addresses in order', () => {
    expect(
      normalizeReturnedAddresses([
        { address: 'bc1qone', path: "m/84'/0'/0'/0/0" },
        { address: 'bc1qtwo', path: "m/84'/0'/0'/1/0" },
      ]),
    ).toEqual(['bc1qone', 'bc1qtwo']);
  });

  // The account identifier is required to appear in the wallet's own response,
  // so a duplicate is the normal case, not a broken wallet.
  it('deduplicates, because double-counting is the failure mode', () => {
    expect(
      normalizeReturnedAddresses([
        { address: 'bc1qone' },
        { address: 'bc1qone' },
        { address: 'bc1qtwo' },
      ]),
    ).toEqual(['bc1qone', 'bc1qtwo']);
  });

  it('drops stacks and ordinal addresses under either field name', () => {
    expect(
      normalizeReturnedAddresses([
        { address: 'bc1qpayment', intention: 'payment' },
        { address: 'bc1qordinal', intention: 'ordinal' },
        { address: 'SP000000', purpose: 'stx' },
        { address: 'bc1qother', purpose: 'payment' },
      ]),
    ).toEqual(['bc1qpayment', 'bc1qother']);
  });

  // Most wallets label nothing. Requiring a label would discard every address.
  it('keeps an address with no intention or purpose at all', () => {
    expect(normalizeReturnedAddresses([{ address: 'bc1qbare' }])).toEqual(['bc1qbare']);
  });

  // This payload crossed a public relay from software we do not control.
  it('discards non-string and empty addresses instead of coercing them', () => {
    expect(
      normalizeReturnedAddresses([
        { address: 42 },
        { address: null },
        { address: '   ' },
        { path: "m/84'/0'/0'/0/0" },
        null,
        'bc1qnotanobject',
        { address: '  bc1qtrimmed  ' },
      ]),
    ).toEqual(['bc1qtrimmed']);
  });

  it('treats a non-array response as no addresses', () => {
    expect(normalizeReturnedAddresses(null)).toEqual([]);
    expect(normalizeReturnedAddresses({ address: 'bc1qone' })).toEqual([]);
    expect(normalizeReturnedAddresses(undefined)).toEqual([]);
  });
});
