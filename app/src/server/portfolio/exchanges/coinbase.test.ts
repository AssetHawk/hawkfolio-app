/**
 * Unit tests for the Coinbase adapter's pure layers.
 *
 * Deliberately scoped to normalization and token minting: those are where the
 * judgement calls live, and both run without a network, a key, or a database.
 * The fetch path is exercised through mock mode in the app instead.
 */

import { describe, expect, it } from 'vitest';
import { createPrivateKey, createVerify, generateKeyPairSync, randomBytes } from 'node:crypto';

import {
  buildCoinbaseJwt,
  normalizeCoinbaseAccounts,
  normalizeCoinbasePrivateKey,
  coinbaseAdapter,
  type CoinbaseAccount,
} from './coinbase';
import { COINBASE_ACCOUNTS_FIXTURE } from './fixtures';
import { coinbaseCredentialsFromPaste } from '../../../shared/exchanges';

const KEY_NAME = 'organizations/11111111-1111-1111-1111-111111111111/apiKeys/22222222-2222-2222-2222-222222222222';

function account(overrides: Partial<CoinbaseAccount>): CoinbaseAccount {
  return {
    uuid: 'acc-1',
    name: 'Test wallet',
    currency: 'BTC',
    available_balance: { value: '1', currency: 'BTC' },
    hold: { value: '0', currency: 'BTC' },
    type: 'ACCOUNT_TYPE_CRYPTO',
    active: true,
    deleted_at: null,
    ...overrides,
  };
}

describe('normalizeCoinbaseAccounts', () => {
  const result = normalizeCoinbaseAccounts(COINBASE_ACCOUNTS_FIXTURE.accounts as CoinbaseAccount[]);
  const bySymbol = new Map(result.balances.map((balance) => [balance.symbol, balance]));

  it('imports only the accounts that hold something', () => {
    // The fixture carries a zero-balance SOL wallet, which Coinbase auto-creates
    // for every listed asset. Importing those buries the real positions.
    expect([...bySymbol.keys()]).toEqual(['BTC', 'ETH', 'MATIC', 'USD']);
  });

  it('counts funds on hold as still owned', () => {
    // 0.4125 available + 0.05 locked in an open order. Reporting only the
    // available half makes a portfolio drop by the size of a pending sell.
    expect(bySymbol.get('BTC')?.quantity).toBeCloseTo(0.4625, 10);
  });

  it('treats USD as priced cash rather than a crypto position', () => {
    const usd = bySymbol.get('USD');
    expect(usd).toMatchObject({
      assetClass: 'other',
      priceMode: 'manual',
      unitPrice: 1,
    });
    expect(usd?.quantity).toBeCloseTo(1284.32, 10);
  });

  it('reports non-USD fiat as skipped instead of importing it at the wrong price', () => {
    expect(bySymbol.has('EUR')).toBe(false);
    expect(result.skipped.map((entry) => entry.assetKey)).toEqual(['EUR']);
    expect(result.skipped[0]?.reason).toContain('EUR');
  });

  it('keeps dust rather than rounding it away', () => {
    expect(bySymbol.get('MATIC')?.quantity).toBeCloseTo(0.00000042, 12);
  });

  it('prices crypto from the live feed, not from the exchange response', () => {
    expect(bySymbol.get('ETH')).toMatchObject({ assetClass: 'crypto', priceMode: 'live', unitPrice: null });
  });

  it('sorts deterministically so repeated syncs do not reorder the table', () => {
    const symbols = result.balances.map((balance) => balance.symbol);
    expect(symbols).toEqual([...symbols].sort());
  });

  it('collapses two accounts in the same currency into one row', () => {
    // Coinbase returns a separate account per retail portfolio, so the same
    // coins arrive twice. Keying on the uuid would double the position.
    const merged = normalizeCoinbaseAccounts([
      account({ uuid: 'a', available_balance: { value: '1.5' } }),
      account({ uuid: 'b', available_balance: { value: '2.25' } }),
    ]);
    expect(merged.balances).toHaveLength(1);
    expect(merged.balances[0]?.quantity).toBeCloseTo(3.75, 10);
  });

  it('ignores deleted accounts', () => {
    const deleted = normalizeCoinbaseAccounts([account({ deleted_at: '2024-01-01T00:00:00Z' })]);
    expect(deleted.balances).toHaveLength(0);
  });

  it('survives missing and malformed amounts without producing NaN', () => {
    const messy = normalizeCoinbaseAccounts([
      account({ uuid: 'a', currency: 'BTC', available_balance: null, hold: null }),
      account({ uuid: 'b', currency: 'ETH', available_balance: { value: 'not-a-number' } }),
      account({ uuid: 'c', currency: 'SOL', available_balance: { value: '2' }, hold: undefined }),
      account({ uuid: 'd', currency: '' }),
    ]);
    expect(messy.balances.map((balance) => balance.symbol)).toEqual(['SOL']);
    expect(messy.balances[0]?.quantity).toBe(2);
  });

  it('upper-cases the currency so the same asset never lands twice', () => {
    const mixed = normalizeCoinbaseAccounts([
      account({ uuid: 'a', currency: 'btc', available_balance: { value: '1' } }),
      account({ uuid: 'b', currency: 'BTC', available_balance: { value: '1' } }),
    ]);
    expect(mixed.balances).toHaveLength(1);
    expect(mixed.balances[0]?.assetKey).toBe('BTC');
  });
});

describe('buildCoinbaseJwt', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const token = buildCoinbaseJwt(KEY_NAME, privateKey, 'GET', '/api/v3/brokerage/accounts');
  const [rawHeader, rawPayload, rawSignature] = token.split('.');
  const header = JSON.parse(Buffer.from(rawHeader, 'base64url').toString());
  const payload = JSON.parse(Buffer.from(rawPayload, 'base64url').toString());

  it('declares ES256 and carries the key name as the key id', () => {
    // Ed25519 (EdDSA) authenticates fine against the CDP platform API and 401s
    // against the account API. The algorithm here is not interchangeable.
    expect(header.alg).toBe('ES256');
    expect(header.typ).toBe('JWT');
    expect(header.kid).toBe(KEY_NAME);
  });

  it('includes a per-token nonce', () => {
    const second = buildCoinbaseJwt(KEY_NAME, privateKey, 'GET', '/api/v3/brokerage/accounts');
    const secondHeader = JSON.parse(Buffer.from(second.split('.')[0], 'base64url').toString());
    expect(header.nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(secondHeader.nonce).not.toBe(header.nonce);
  });

  it('binds the token to one method and path', () => {
    expect(payload.iss).toBe('cdp');
    expect(payload.sub).toBe(KEY_NAME);
    expect(payload.uri).toBe('GET api.coinbase.com/api/v3/brokerage/accounts');
  });

  it('expires two minutes out', () => {
    expect(payload.exp - payload.nbf).toBe(120);
    expect(payload.nbf).toBeLessThanOrEqual(Math.floor(Date.now() / 1000));
  });

  it('signs in the raw r‖s form JOSE requires, not DER', () => {
    // 64 bytes exactly for P-256. A DER signature is variable-length and ~70
    // bytes, verifies locally with the default dsaEncoding, and is rejected by
    // every JOSE implementation — the failure mode this test exists to catch.
    const signature = Buffer.from(rawSignature, 'base64url');
    expect(signature).toHaveLength(64);

    const verified = createVerify('SHA256')
      .update(`${rawHeader}.${rawPayload}`)
      .verify({ key: publicKey, dsaEncoding: 'ieee-p1363' }, signature);
    expect(verified).toBe(true);
  });

  it('does not smuggle the query string into the signed uri', () => {
    const paged = buildCoinbaseJwt(KEY_NAME, privateKey, 'get', '/api/v3/brokerage/accounts');
    const pagedPayload = JSON.parse(Buffer.from(paged.split('.')[1], 'base64url').toString());
    expect(pagedPayload.uri).toBe('GET api.coinbase.com/api/v3/brokerage/accounts');
  });
});

/**
 * Coinbase hands the private key out in several shapes and only documents one
 * of them. Every case below is a real thing the portal or the downloaded key
 * file produces — the Ed25519 one most of all, because it is the portal's
 * default and it can never work against the account API.
 */
describe('normalizeCoinbasePrivateKey', () => {
  const { privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    privateKeyEncoding: { type: 'sec1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  }) as unknown as { privateKey: string };

  const pkcs8 = createPrivateKey(privateKey).export({ type: 'pkcs8', format: 'pem' }).toString();
  const sec1Base64 = privateKey
    .replace(/-----(BEGIN|END) EC PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');

  /** Parses, and is the same key we started with. */
  function expectSameKey(input: string) {
    const normalized = normalizeCoinbasePrivateKey(input);
    const parsed = createPrivateKey(normalized);
    expect(parsed.asymmetricKeyType).toBe('ec');
    expect(parsed.export({ type: 'pkcs8', format: 'pem' }).toString()).toBe(pkcs8);
  }

  it('accepts a PEM block with real newlines', () => {
    expectSameKey(privateKey);
  });

  it('accepts a PEM flattened to one line with escaped newlines', () => {
    // What you get from a JSON key file, an env var, or a single-line input.
    expectSameKey(privateKey.replace(/\n/g, '\\n'));
  });

  it('accepts a PKCS#8 PEM as well as SEC1', () => {
    expectSameKey(pkcs8);
  });

  it('re-armors a bare base64 key with no BEGIN/END lines', () => {
    expectSameKey(sec1Base64);
  });

  it('accepts a bare base64 key that arrived pre-wrapped across lines', () => {
    expectSameKey(sec1Base64.match(/.{1,40}/g)!.join('\n'));
  });

  it('strips quotes left over from copying a JSON value', () => {
    expectSameKey(`"${privateKey.replace(/\n/g, '\\n')}"`);
  });

  it('names Ed25519 as the problem instead of saying "invalid key"', () => {
    // A CDP Ed25519 secret is 64 raw bytes of base64 and looks exactly like any
    // other unarmored key. Diagnosing it here is the difference between "make a
    // new key with ECDSA" and an unexplained 401 later.
    expect(() => normalizeCoinbasePrivateKey(randomBytes(64).toString('base64'))).toThrow(/Ed25519/);
    expect(() => normalizeCoinbasePrivateKey(randomBytes(64).toString('base64'))).toThrow(/ECDSA/);
    expect(() => normalizeCoinbasePrivateKey(randomBytes(32).toString('base64'))).toThrow(/Ed25519/);
  });

  it('rejects prose without pretending it might be base64', () => {
    expect(() => normalizeCoinbasePrivateKey('my key is in the email.')).toThrow(/does not look like/);
    // Punctuation-free prose survives the character check (it is, technically,
    // base64) and gets caught one step later by failing to parse.
    expect(() => normalizeCoinbasePrivateKey('my key is in the email')).toThrow(/could not be read/);
  });

  it('rejects an empty paste', () => {
    expect(() => normalizeCoinbasePrivateKey('   ')).toThrow(/Missing/);
  });

  it('rejects base64 that decodes to nothing usable', () => {
    expect(() => normalizeCoinbasePrivateKey(randomBytes(100).toString('base64'))).toThrow(
      /could not be read/
    );
  });
});

describe('coinbaseCredentialsFromPaste', () => {
  it('unpacks the downloaded key file into both fields', () => {
    const file = JSON.stringify({
      name: KEY_NAME,
      privateKey: '-----BEGIN EC PRIVATE KEY-----\\nMHcCAQ==\\n-----END EC PRIVATE KEY-----\\n',
    });
    // The trailing `\n` is two literal characters inside a JSON string, so it
    // survives trimming — and `normalizeCoinbasePrivateKey` turns it into a real
    // newline downstream.
    expect(coinbaseCredentialsFromPaste(file)).toEqual({
      keyName: KEY_NAME,
      privateKey: '-----BEGIN EC PRIVATE KEY-----\\nMHcCAQ==\\n-----END EC PRIVATE KEY-----\\n',
    });
  });

  it('accepts the alternate key spellings Coinbase has shipped', () => {
    const file = JSON.stringify({ id: KEY_NAME, private_key: 'abc' });
    expect(coinbaseCredentialsFromPaste(file)).toEqual({ keyName: KEY_NAME, privateKey: 'abc' });
  });

  it('returns the key alone when the file carries no name', () => {
    expect(coinbaseCredentialsFromPaste(JSON.stringify({ privateKey: 'abc' }))).toEqual({
      privateKey: 'abc',
    });
  });

  it('leaves anything that is not a key file alone', () => {
    expect(coinbaseCredentialsFromPaste('-----BEGIN EC PRIVATE KEY-----')).toBeNull();
    expect(coinbaseCredentialsFromPaste('{ not json')).toBeNull();
    expect(coinbaseCredentialsFromPaste(JSON.stringify({ name: KEY_NAME }))).toBeNull();
    expect(coinbaseCredentialsFromPaste('')).toBeNull();
  });
});

describe('coinbaseAdapter.normalizeCredentials', () => {
  const { privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    privateKeyEncoding: { type: 'sec1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  }) as unknown as { privateKey: string };

  const normalize = (credentials: Record<string, string>) =>
    coinbaseAdapter.normalizeCredentials!(credentials);

  it('collapses every accepted paste format to one stored record', () => {
    // The point of normalizing at connect time: the same key pasted three ways
    // must produce one identical record, or it fingerprints as three different
    // keys and imports the same balances three times.
    const canonical = normalize({ keyName: KEY_NAME, privateKey });
    expect(normalize({ keyName: KEY_NAME, privateKey: privateKey.replace(/\n/g, '\\n') })).toEqual(canonical);
    expect(
      normalize({
        keyName: '',
        privateKey: JSON.stringify({ name: KEY_NAME, privateKey: privateKey.replace(/\n/g, '\\n') }),
      })
    ).toEqual(canonical);
  });

  it('recovers the key name from a pasted key file', () => {
    const file = JSON.stringify({ name: KEY_NAME, privateKey });
    expect(normalize({ privateKey: file }).keyName).toBe(KEY_NAME);
  });

  it('refuses an Ed25519 key before any network call', () => {
    expect(() => normalize({ keyName: KEY_NAME, privateKey: randomBytes(64).toString('base64') })).toThrow(
      /Ed25519/
    );
  });

  it('still requires a key name', () => {
    expect(() => normalize({ privateKey })).toThrow(/key name/);
  });
});
