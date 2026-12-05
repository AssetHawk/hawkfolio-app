/**
 * Unit tests for the pure layers of the Coinbase OAuth path.
 *
 * Three things are worth testing without a network: the `/v2/accounts`
 * normalizer, because every judgement about what counts as a balance lives
 * there; the PKCE pair, because a `plain`-shaped or out-of-range verifier fails
 * only at the token endpoint, in production; and the refresh predicate, because
 * getting it wrong either wastes a request every sync or bricks a connection an
 * hour after it was made.
 *
 * The fetch path is exercised through mock mode in the app instead.
 */

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import {
  coinbaseTokenNeedsRefresh,
  createPkcePair,
  isCoinbaseOAuthCredentials,
  normalizeCoinbaseV2Accounts,
} from './coinbaseOAuth';
import { COINBASE_V2_ACCOUNTS_FIXTURE } from './fixtures';

type V2Account = Parameters<typeof normalizeCoinbaseV2Accounts>[0][number];

const ACCOUNTS = COINBASE_V2_ACCOUNTS_FIXTURE.data as V2Account[];

describe('normalizeCoinbaseV2Accounts', () => {
  const result = normalizeCoinbaseV2Accounts(ACCOUNTS);
  const bySymbol = new Map(result.balances.map((balance) => [balance.symbol, balance]));

  it('imports only the accounts that hold something', () => {
    // The fixture has a zero-balance SOL wallet — Coinbase creates one of those
    // for every listed asset, and importing them buries the real positions.
    expect([...bySymbol.keys()]).toEqual(['BTC', 'ETH', 'MATIC', 'USD']);
  });

  it('collapses two wallets in the same currency into one position', () => {
    // 0.4625 in the BTC wallet plus 0.1 in the BTC vault. Two rows here would
    // mean the same coins counted twice everywhere downstream.
    expect(bySymbol.get('BTC')?.quantity).toBeCloseTo(0.5625, 10);
    expect(result.balances.filter((balance) => balance.symbol === 'BTC')).toHaveLength(1);
  });

  it('reads the older bare-string currency shape', () => {
    // MATIC's account carries `currency: 'MATIC'` rather than an object. Older
    // API dates return this, and a connection made against one must not lose a
    // position to a shape change.
    expect(bySymbol.get('MATIC')?.quantity).toBeCloseTo(0.00000042, 12);
  });

  it('files USD cash as its own class at exactly one dollar', () => {
    const usd = bySymbol.get('USD');
    expect(usd?.assetClass).toBe('other');
    expect(usd?.priceMode).toBe('manual');
    expect(usd?.unitPrice).toBe(1);
    expect(usd?.quantity).toBeCloseTo(412.55, 10);
  });

  it('skips non-USD fiat by name instead of inventing a rate', () => {
    expect(result.skipped.map((entry) => entry.assetKey)).toEqual(['EUR']);
    expect(result.skipped[0].reason).toContain('EUR');
  });

  it('does not report the dropped zero balance as skipped', () => {
    // Skipped is the honesty channel for money the user has that isn't shown.
    // An empty wallet is not money, so listing it would be noise.
    expect(result.skipped.map((entry) => entry.assetKey)).not.toContain('SOL');
  });

  it('takes the single balance figure as the whole balance', () => {
    // `/v2` has no hold field. Nothing to add, and nothing missing.
    expect(bySymbol.get('ETH')?.quantity).toBeCloseTo(3.755, 10);
  });

  it('survives an account with no currency at all', () => {
    const result = normalizeCoinbaseV2Accounts([
      { id: 'x', balance: { amount: '5', currency: '' } } as unknown as V2Account,
      ...ACCOUNTS,
    ]);
    expect(result.balances.map((balance) => balance.symbol)).toEqual(['BTC', 'ETH', 'MATIC', 'USD']);
  });
});

describe('createPkcePair', () => {
  it('produces a verifier inside Coinbase\'s length range', () => {
    const { verifier } = createPkcePair();
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(verifier.length).toBeLessThanOrEqual(128);
  });

  it('uses only unreserved characters, so nothing is mangled in a form body', () => {
    const { verifier, challenge } = createPkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9\-._~]+$/);
    expect(challenge).toMatch(/^[A-Za-z0-9\-._~]+$/);
  });

  it('derives the challenge as base64url(sha256(verifier))', () => {
    // The whole point of S256: the authorize URL carries a hash, not the secret.
    // If this drifts to `plain` the flow still works, which is why it is tested.
    const { verifier, challenge } = createPkcePair();
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'));
    expect(challenge).not.toBe(verifier);
  });

  it('is different every time', () => {
    expect(createPkcePair().verifier).not.toBe(createPkcePair().verifier);
  });
});

describe('coinbaseTokenNeedsRefresh', () => {
  const now = Date.parse('2026-08-10T12:00:00Z');
  const at = (iso: string) => ({
    accessToken: 'a',
    refreshToken: 'r',
    expiresAt: iso,
    accountId: 'acc',
  });

  it('says no while the token has more than the skew left', () => {
    expect(coinbaseTokenNeedsRefresh(at('2026-08-10T12:59:00Z'), now)).toBe(false);
  });

  it('says yes inside the skew window, before the token actually expires', () => {
    // Refreshing at the last second means a sync that starts one second later
    // fails; the skew is what makes the renewal invisible.
    expect(coinbaseTokenNeedsRefresh(at('2026-08-10T12:03:00Z'), now)).toBe(true);
  });

  it('says yes for an already expired token', () => {
    expect(coinbaseTokenNeedsRefresh(at('2026-08-10T11:00:00Z'), now)).toBe(true);
  });

  it('says yes when the expiry cannot be read', () => {
    // "We do not know" reads as "refresh": a wasted refresh costs one request,
    // a missed one costs the user a failed sync.
    expect(coinbaseTokenNeedsRefresh(at('not a date'), now)).toBe(true);
    expect(coinbaseTokenNeedsRefresh({ accessToken: 'a', refreshToken: 'r' }, now)).toBe(true);
  });

  it('says no when there is no refresh token to spend', () => {
    // Nothing to renew with. Reporting `true` here would send the sync into a
    // refresh that can only fail, hiding the real reason behind a second error.
    expect(coinbaseTokenNeedsRefresh({ accessToken: 'a', expiresAt: '2020-01-01T00:00:00Z' }, now)).toBe(
      false
    );
  });
});

describe('isCoinbaseOAuthCredentials', () => {
  it('recognises an OAuth credential by the token it carries', () => {
    expect(isCoinbaseOAuthCredentials({ accessToken: 'a', refreshToken: 'r' })).toBe(true);
  });

  it('leaves a legacy key credential on the key path', () => {
    // The dispatch is on the credential rather than a stored flag: a flag can
    // disagree with reality, this cannot.
    expect(isCoinbaseOAuthCredentials({ keyName: 'organizations/…', privateKey: '-----BEGIN' })).toBe(
      false
    );
    expect(isCoinbaseOAuthCredentials({ accessToken: '   ' })).toBe(false);
  });
});
