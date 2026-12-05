/**
 * Tests for the ledger chain map.
 *
 * Small, but they pin the thing that actually went wrong: two pages each decided
 * for themselves which chains had transaction history, and one of them answered
 * with its explorer-link map. On this account that hid 8,143 XRP rows' worth of
 * wallets from a filter. The assertions below are about the two questions being
 * separate and both being answered from one place.
 */

import { describe, expect, it } from 'vitest';
import {
  LEDGER_CHAIN_IDS,
  LEDGER_CHAIN_META,
  explorerTxUrl,
  hasLedger,
  ledgerChainMeta,
} from './ledger';

describe('LEDGER_CHAIN_META', () => {
  it('covers every chain with an ingester', () => {
    // If a chain gains a ledger reader and this test is not updated, the reader
    // is invisible to every page — which is the failure this file exists for.
    expect(LEDGER_CHAIN_IDS).toEqual(['ethereum', 'flare', 'xrp']);
  });

  it('gives every chain both a label and an explorer', () => {
    for (const chain of LEDGER_CHAIN_IDS) {
      const meta = LEDGER_CHAIN_META[chain];
      expect(meta.label.length).toBeGreaterThan(0);
      expect(meta.explorerTx).toMatch(/^https:\/\//);
      // Trailing slash, since the hash is appended directly.
      expect(meta.explorerTx.endsWith('/')).toBe(true);
    }
  });
});

describe('hasLedger', () => {
  it('accepts the ingested chains', () => {
    expect(hasLedger('ethereum')).toBe(true);
    expect(hasLedger('flare')).toBe(true);
    expect(hasLedger('xrp')).toBe(true);
  });

  it('rejects chains held but never replayed', () => {
    // XDC balances are swept, but no transaction history is read for them, so
    // they cannot contribute a lot and must not appear in a ledger filter as
    // though they could.
    expect(hasLedger('xdc')).toBe(false);
    expect(hasLedger('')).toBe(false);
  });

  it('does not answer yes for an inherited object property', () => {
    // `chain in LEDGER_CHAIN_META` would say true for 'toString' on a plain
    // object literal, which is exactly the sort of thing a chain id from a
    // database row could be.
    expect(hasLedger('toString')).toBe(false);
    expect(hasLedger('constructor')).toBe(false);
  });
});

describe('ledgerChainMeta', () => {
  it('returns null rather than undefined for an unknown chain', () => {
    expect(ledgerChainMeta('xdc')).toBeNull();
  });

  it('names the XRP Ledger in full', () => {
    expect(ledgerChainMeta('xrp')?.label).toBe('XRP Ledger');
  });
});

describe('explorerTxUrl', () => {
  it('builds a link for an ingested chain', () => {
    expect(explorerTxUrl('ethereum', '0xabc')).toBe(
      'https://eth.blockscout.com/tx/0xabc'
    );
    expect(explorerTxUrl('flare', '0xabc')).toBe(
      'https://flare-explorer.flare.network/tx/0xabc'
    );
    expect(explorerTxUrl('xrp', 'DEADBEEF')).toBe(
      'https://livenet.xrpl.org/transactions/DEADBEEF'
    );
  });

  it('returns null for a chain with no explorer, so callers must branch', () => {
    // The caller renders a spacer instead of an anchor. Returning a broken URL
    // would put a link on the page that leads nowhere.
    expect(explorerTxUrl('xdc', '0xabc')).toBeNull();
  });
});
