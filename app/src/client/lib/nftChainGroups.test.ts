import { describe, expect, it } from 'vitest';
import { chainBadge, chainGroups, groupOf } from './nftChainGroups';
import type { GalleryItem, WalletChain } from '@/shared/portfolio';

function item(overrides: {
  id: string;
  quantity: number;
  chain?: WalletChain;
}): GalleryItem {
  const { id, quantity, chain } = overrides;
  return {
    id,
    source: chain ? 'wallet' : 'manual',
    symbol: id,
    slug: id,
    name: id,
    quantity,
    price: null,
    value: null,
    priceNote: null,
    gain: null,
    gainPct: null,
    share: 0,
    art: null,
    floor: null,
    priceSource: null,
    wallet: chain
      ? {
          walletId: 'w1',
          chain,
          label: 'Wallet',
          address: 'r1',
          issuer: 'r1',
          taxon: 0,
        }
      : null,
    inNetWorth: !chain,
    hidden: false,
  };
}

describe('groupOf', () => {
  it('files a synced tile under its chain and a hand-added tile under manual', () => {
    expect(groupOf(item({ id: 'a', quantity: 1, chain: 'xrp' }))).toBe('xrp');
    expect(groupOf(item({ id: 'b', quantity: 1 }))).toBe('manual');
  });
});

describe('chainGroups', () => {
  it('counts collections and pieces separately', () => {
    const groups = chainGroups([
      item({ id: 'a', quantity: 7, chain: 'xrp' }),
      item({ id: 'b', quantity: 3, chain: 'xrp' }),
      item({ id: 'c', quantity: 2, chain: 'xpr' }),
    ]);

    const xrp = groups.find((group) => group.key === 'xrp');
    expect(xrp).toMatchObject({ collections: 2, pieces: 10, label: 'XRP Ledger' });
    expect(groups.find((group) => group.key === 'xpr')).toMatchObject({
      collections: 1,
      pieces: 2,
    });
  });

  it('leads with "all chains" totalling every group', () => {
    const groups = chainGroups([
      item({ id: 'a', quantity: 7, chain: 'xrp' }),
      item({ id: 'c', quantity: 2, chain: 'xpr' }),
    ]);

    expect(groups[0]).toMatchObject({ key: 'all', collections: 2, pieces: 9 });
  });

  it('omits the filter entirely when everything is on one chain', () => {
    // A single-chain gallery has nothing to filter. Offering "all chains" next
    // to one chain tab implies a second chain exists somewhere.
    const groups = chainGroups([
      item({ id: 'a', quantity: 7, chain: 'xrp' }),
      item({ id: 'b', quantity: 1, chain: 'xrp' }),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0].key).toBe('xrp');
  });

  it('returns nothing for an empty gallery', () => {
    expect(chainGroups([])).toEqual([]);
  });

  it('orders chains by pieces held and keeps hand-added last', () => {
    const groups = chainGroups([
      item({ id: 'a', quantity: 2, chain: 'xpr' }),
      item({ id: 'b', quantity: 9, chain: 'xrp' }),
      // Biggest group of the three, and still last: it is not a chain.
      item({ id: 'c', quantity: 40 }),
    ]);

    expect(groups.map((group) => group.key)).toEqual(['all', 'xrp', 'xpr', 'manual']);
  });

  it('breaks a tie on label so the bar does not reshuffle', () => {
    const groups = chainGroups([
      item({ id: 'a', quantity: 4, chain: 'xpr' }),
      item({ id: 'b', quantity: 4, chain: 'xrp' }),
    ]);

    // 'XPR Network' before 'XRP Ledger' alphabetically.
    expect(groups.map((group) => group.key)).toEqual(['all', 'xpr', 'xrp']);
  });
});

describe('chainBadge', () => {
  it('names the chain, or says the tile was typed in', () => {
    expect(chainBadge(item({ id: 'a', quantity: 1, chain: 'xpr' }))).toBe('XPR Network');
    expect(chainBadge(item({ id: 'b', quantity: 1 }))).toBe('Added by hand');
  });
});
