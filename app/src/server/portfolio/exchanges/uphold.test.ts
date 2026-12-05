/**
 * Unit tests for the Uphold adapter's pure layers, plus the signed OAuth state.
 *
 * Scoped to the parts where a wrong answer is silent: the classifier decides
 * whether a share is priced off a coin feed, the normalizer decides whether two
 * cards double-count, and the state signature decides whether one person's
 * exchange account can be grafted onto another person's portfolio. All three
 * run without a network, a token, or a database.
 */

import { describe, expect, it, vi } from 'vitest';

import {
  classifyUpholdAsset,
  normalizeUpholdCards,
  type UpholdAssetType,
  type UpholdCard,
} from './uphold';
import { UPHOLD_ASSETS_FIXTURE, UPHOLD_CARDS_FIXTURE } from './fixtures';

/*
 * `oauthState` reads the encryption master key through `getConfig`, which has
 * no app running underneath it in a unit test. One fixed key is enough — the
 * tests care that the signature is *checked*, not what it is.
 */
vi.mock('modelence/server', () => ({
  getConfig: (key: string) =>
    key === 'portfolio.exchangeEncryptionKey' ? 'test-master-key-for-unit-tests-0123456789' : undefined,
}));

const TYPES = new Map<string, UpholdAssetType>(
  UPHOLD_ASSETS_FIXTURE.map((asset) => [asset.code, asset.type as UpholdAssetType])
);
const NAMES = new Map<string, string>(UPHOLD_ASSETS_FIXTURE.map((asset) => [asset.code, asset.name]));

describe('classifyUpholdAsset', () => {
  it('prices every flavour of token live, as crypto', () => {
    for (const type of ['cryptocurrency', 'stablecoin', 'utility_token'] as const) {
      expect(classifyUpholdAsset('XYZ', type)).toEqual({ assetClass: 'crypto', priceMode: 'live' });
    }
  });

  it('files an equity as a stock so it reaches the stock feed, not a coin feed', () => {
    expect(classifyUpholdAsset('TSLA', 'equity')).toEqual({ assetClass: 'stock', priceMode: 'live' });
  });

  it('pins fiat and metals to Uphold’s own rate', () => {
    expect(classifyUpholdAsset('GBP', 'fiat')).toEqual({ assetClass: 'other', priceMode: 'manual' });
    expect(classifyUpholdAsset('XAU', 'commodity')).toEqual({ assetClass: 'other', priceMode: 'manual' });
  });

  it('treats USD as cash regardless of what the catalogue says', () => {
    expect(classifyUpholdAsset('USD', 'fiat')).toEqual({ assetClass: 'other', priceMode: 'manual' });
    expect(classifyUpholdAsset('USD', 'cryptocurrency' as UpholdAssetType)).toEqual({
      assetClass: 'other',
      priceMode: 'manual',
    });
  });

  it('falls back to Uphold’s valuation for an unknown type rather than guessing crypto', () => {
    // Guessing `crypto` here would look the ticker up and could match an
    // unrelated coin — confidently wrong beats visibly approximate.
    expect(classifyUpholdAsset('ZZZ', undefined)).toEqual({ assetClass: 'other', priceMode: 'manual' });
  });
});

describe('normalizeUpholdCards', () => {
  const result = normalizeUpholdCards(UPHOLD_CARDS_FIXTURE as UpholdCard[], TYPES, NAMES);
  const bySymbol = new Map(result.balances.map((balance) => [balance.symbol, balance]));

  it('collapses several cards in one currency into a single position', () => {
    const btc = bySymbol.get('BTC');
    expect(btc).toBeDefined();
    expect(result.balances.filter((balance) => balance.symbol === 'BTC')).toHaveLength(1);
    // 0.4125 settling-inclusive + 0.0875 savings.
    expect(btc?.quantity).toBeCloseTo(0.5, 8);
  });

  it('counts settling funds, not just what is spendable', () => {
    // `available` was 0.40 on the first card; using it would lose 0.0125 BTC.
    expect(bySymbol.get('BTC')?.quantity).toBeGreaterThan(0.4875);
  });

  it('leaves live-priced assets without a unit price', () => {
    expect(bySymbol.get('BTC')?.priceMode).toBe('live');
    expect(bySymbol.get('BTC')?.unitPrice).toBeNull();
    expect(bySymbol.get('TSLA')?.assetClass).toBe('stock');
    expect(bySymbol.get('TSLA')?.unitPrice).toBeNull();
  });

  it('derives one blended rate for manual-priced assets from summed value ÷ summed quantity', () => {
    const gbp = bySymbol.get('GBP');
    expect(gbp?.priceMode).toBe('manual');
    expect(gbp?.unitPrice).toBeCloseTo(186.32 / 146.38, 6);

    const gold = bySymbol.get('XAU');
    expect(gold?.unitPrice).toBeCloseTo(2500, 6);
  });

  it('values cash at exactly a dollar', () => {
    const usd = bySymbol.get('USD');
    expect(usd?.quantity).toBeCloseTo(412.9, 6);
    expect(usd?.unitPrice).toBeCloseTo(1, 8);
    expect(usd?.name).toBe('US dollars');
  });

  it('names assets from the catalogue and falls back to the code without one', () => {
    expect(bySymbol.get('BTC')?.name).toBe('Bitcoin');
    // Absent from the fixture catalogue entirely.
    expect(normalizeUpholdCards([{ currency: 'QQQ', balance: '1', normalized: [] }], TYPES, NAMES).skipped)
      .toHaveLength(1);
  });

  it('drops emptied cards silently — nothing lost, nothing to report', () => {
    expect(bySymbol.has('BAT')).toBe(false);
    expect(result.skipped.some((entry) => entry.assetKey === 'BAT')).toBe(false);
  });

  it('reports the one asset it cannot value instead of zeroing it', () => {
    expect(bySymbol.has('ZZZ')).toBe(false);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]?.assetKey).toBe('ZZZ');
    expect(result.skipped[0]?.reason).toMatch(/US dollar value/);
  });

  it('uses the currency code as the sync key, so a relabelled card keeps its row', () => {
    for (const balance of result.balances) expect(balance.assetKey).toBe(balance.symbol);
  });

  it('sorts by symbol so the imported order is stable across syncs', () => {
    const symbols = result.balances.map((balance) => balance.symbol);
    expect(symbols).toEqual([...symbols].sort((a, b) => a.localeCompare(b)));
  });

  it('survives a missing asset catalogue by valuing everything from Uphold', () => {
    const blind = normalizeUpholdCards(UPHOLD_CARDS_FIXTURE as UpholdCard[], new Map());
    // No types means nothing is priced live — but no balance is lost either.
    expect(blind.balances.every((balance) => balance.priceMode === 'manual')).toBe(true);
    expect(blind.balances.map((b) => b.symbol)).toContain('BTC');
    expect(blind.balances.find((b) => b.symbol === 'BTC')?.unitPrice).toBeCloseTo(30000 / 0.5, 4);
  });

  it('ignores cards with no currency at all', () => {
    expect(normalizeUpholdCards([{ balance: '5' }], TYPES).balances).toHaveLength(0);
  });
});

describe('oauth state', () => {
  it('round-trips the user, exchange and label', async () => {
    const { issueOAuthState, readOAuthState } = await import('./oauthState');
    const state = issueOAuthState({ userId: 'user-1', exchange: 'uphold', label: 'Main account' });
    expect(readOAuthState(state)).toEqual({
      userId: 'user-1',
      exchange: 'uphold',
      label: 'Main account',
      // Null rather than absent: Uphold's authorize endpoint takes no PKCE
      // parameters, so there is no verifier to carry back. Coinbase's state
      // carries a sealed one in the same field.
      codeVerifier: null,
    });
  });

  it('rejects a payload whose signature does not match it', async () => {
    const { issueOAuthState, readOAuthState } = await import('./oauthState');
    const state = issueOAuthState({ userId: 'user-1', exchange: 'uphold', label: '' });
    const [body, signature] = state.split('.');

    // Swap in a different user id, keeping the original signature — this is the
    // account-linking attack the signature exists to stop.
    const forged = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString('utf8')), u: 'user-2' }),
      'utf8'
    ).toString('base64url');

    expect(() => readOAuthState(`${forged}.${signature}`)).toThrow(/could not be verified/);
  });

  it('rejects malformed and unsigned states', async () => {
    const { readOAuthState } = await import('./oauthState');
    expect(() => readOAuthState('nonsense')).toThrow();
    expect(() => readOAuthState('a.b.c')).toThrow();
    expect(() => readOAuthState('')).toThrow();
  });

  it('carries a PKCE verifier back without exposing it in the state', async () => {
    const { issueOAuthState, readOAuthState } = await import('./oauthState');
    const verifier = 'a'.repeat(86);
    const state = issueOAuthState({
      userId: 'user-1',
      exchange: 'coinbase',
      label: '',
      codeVerifier: verifier,
    });

    // The verifier is the whole of PKCE's protection, and `state` travels
    // through the exchange and the browser's address bar. Signing alone would
    // not do: the payload is base64, which is not encryption.
    expect(state).not.toContain(verifier);
    expect(Buffer.from(state.split('.')[0], 'base64url').toString('utf8')).not.toContain(verifier);

    expect(readOAuthState(state).codeVerifier).toBe(verifier);
  });

  it('binds the sealed verifier to the user who started the flow', async () => {
    const { issueOAuthState } = await import('./oauthState');
    const { openForUser } = await import('../secrets');

    const state = issueOAuthState({
      userId: 'user-1',
      exchange: 'coinbase',
      label: '',
      codeVerifier: 'v'.repeat(86),
    });
    const body = JSON.parse(Buffer.from(state.split('.')[0], 'base64url').toString('utf8'));

    // The user id is associated data on the seal, so the same blob lifted into
    // another user's state cannot be opened — the belt to the signature's
    // braces, since the signature already covers the whole payload.
    expect(openForUser('oauth-pkce', body.v, 'user-1')).toBe('v'.repeat(86));
    expect(() => openForUser('oauth-pkce', body.v, 'user-2')).toThrow();
  });

  it('leaves the verifier field absent for an exchange with no PKCE', async () => {
    const { issueOAuthState } = await import('./oauthState');
    // Uphold's authorize endpoint accepts `scope` and `state` and nothing else,
    // so a verifier here would imply a protection the flow does not have.
    const state = issueOAuthState({ userId: 'user-1', exchange: 'uphold', label: '' });
    const body = JSON.parse(Buffer.from(state.split('.')[0], 'base64url').toString('utf8'));
    expect(body.v).toBeUndefined();
  });

  it('expires', async () => {
    const { issueOAuthState, readOAuthState } = await import('./oauthState');
    const state = issueOAuthState({ userId: 'user-1', exchange: 'uphold', label: '' });

    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.now() + 11 * 60 * 1000);
      expect(() => readOAuthState(state)).toThrow(/expired/);
    } finally {
      vi.useRealTimers();
    }
  });
});
