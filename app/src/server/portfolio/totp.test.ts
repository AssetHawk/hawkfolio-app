import { describe, expect, it } from 'vitest';
import {
  TOTP_PERIOD_SECONDS,
  codeForStep,
  decodeBase32,
  encodeBase32,
  generateRecoveryCodes,
  generateTotpSecret,
  normalizeRecoveryCode,
  otpauthUri,
  stepFor,
  verifyTotp,
} from './totp';

/**
 * The RFC 6238 reference secret, "12345678901234567890" in ASCII. Testing
 * against the published vectors rather than against our own output is the whole
 * point: an implementation that is self-consistent but wrong produces codes no
 * authenticator app will ever agree with, and that failure looks identical to
 * "the user typed it wrong".
 */
const RFC_SECRET = encodeBase32(Buffer.from('12345678901234567890', 'ascii'));

describe('base32', () => {
  it('round-trips arbitrary bytes', () => {
    const bytes = Buffer.from([0x00, 0xff, 0x10, 0x7a, 0x93, 0x41]);
    expect(decodeBase32(encodeBase32(bytes))).toEqual(bytes);
  });

  it('matches the RFC 4648 vectors', () => {
    expect(encodeBase32(Buffer.from('foobar', 'ascii'))).toBe('MZXW6YTBOI');
    expect(encodeBase32(Buffer.from('f', 'ascii'))).toBe('MY');
  });

  it('accepts what a person might paste', () => {
    const canonical = decodeBase32('MZXW6YTBOI');
    expect(decodeBase32('mzxw 6ytb oi')).toEqual(canonical);
    expect(decodeBase32('MZXW6YTBOI======')).toEqual(canonical);
  });

  it('rejects characters outside the alphabet', () => {
    // 0, 1 and 8 are not base32 — a secret containing them is a typo, and
    // treating it as valid would produce codes that never match.
    expect(() => decodeBase32('ABC0')).toThrow();
  });
});

describe('codeForStep', () => {
  /*
   * From RFC 6238 Appendix B, the SHA-1 column. If these drift, every existing
   * enrolled authenticator stops working.
   */
  const vectors: Array<[epochSeconds: number, code: string]> = [
    [59, '287082'],
    [1_111_111_109, '081804'],
    [1_111_111_111, '050471'],
    [1_234_567_890, '005924'],
    [2_000_000_000, '279037'],
  ];

  for (const [seconds, expected] of vectors) {
    it(`matches the RFC vector at t=${seconds}`, () => {
      expect(codeForStep(RFC_SECRET, Math.floor(seconds / TOTP_PERIOD_SECONDS))).toBe(expected);
    });
  }

  it('always returns six digits, zero-padded', () => {
    const secret = generateTotpSecret();
    for (let step = 0; step < 200; step++) {
      expect(codeForStep(secret, step)).toMatch(/^\d{6}$/);
    }
  });
});

describe('verifyTotp', () => {
  const secret = generateTotpSecret();
  const now = 1_800_000_000_000;
  const step = stepFor(now);

  it('accepts the current code', () => {
    const result = verifyTotp({ secret, code: codeForStep(secret, step), atMs: now });
    expect(result).toEqual({ ok: true, step });
  });

  it('tolerates a phone clock one step out, in either direction', () => {
    expect(verifyTotp({ secret, code: codeForStep(secret, step - 1), atMs: now }).ok).toBe(true);
    expect(verifyTotp({ secret, code: codeForStep(secret, step + 1), atMs: now }).ok).toBe(true);
  });

  it('rejects a code two steps out', () => {
    expect(verifyTotp({ secret, code: codeForStep(secret, step + 2), atMs: now })).toEqual({
      ok: false,
      reason: 'mismatch',
    });
  });

  it('rejects a code that was already spent', () => {
    const code = codeForStep(secret, step);
    expect(verifyTotp({ secret, code, atMs: now, lastUsedStep: step })).toEqual({
      ok: false,
      reason: 'replay',
    });
  });

  it('rejects a still-valid code from a step already spent', () => {
    // The window covers step-1, but if step has been used, step-1 is older
    // still — replaying it must not work either.
    const code = codeForStep(secret, step - 1);
    expect(verifyTotp({ secret, code, atMs: now, lastUsedStep: step }).ok).toBe(false);
  });

  it('still accepts the next code after one is spent', () => {
    const result = verifyTotp({
      secret,
      code: codeForStep(secret, step + 1),
      atMs: now,
      lastUsedStep: step,
    });
    expect(result).toEqual({ ok: true, step: step + 1 });
  });

  it('ignores spaces the way authenticator apps display them', () => {
    const code = codeForStep(secret, step);
    const spaced = `${code.slice(0, 3)} ${code.slice(3)}`;
    expect(verifyTotp({ secret, code: spaced, atMs: now }).ok).toBe(true);
  });

  it('reports a short or empty code as malformed rather than wrong', () => {
    expect(verifyTotp({ secret, code: '', atMs: now }).ok).toBe(false);
    expect(verifyTotp({ secret, code: '12345', atMs: now })).toEqual({
      ok: false,
      reason: 'malformed',
    });
  });

  it('rejects a code generated from a different secret', () => {
    const other = generateTotpSecret();
    expect(verifyTotp({ secret, code: codeForStep(other, step), atMs: now }).ok).toBe(false);
  });
});

describe('otpauthUri', () => {
  it('is parseable and carries the parameters apps read', () => {
    const uri = otpauthUri({ secret: 'ABCD', account: 'user@example.com', issuer: 'hawkfolio' });
    const parsed = new URL(uri);
    expect(parsed.protocol).toBe('otpauth:');
    expect(parsed.searchParams.get('secret')).toBe('ABCD');
    expect(parsed.searchParams.get('issuer')).toBe('hawkfolio');
    expect(parsed.searchParams.get('digits')).toBe('6');
  });

  it('escapes an account name containing a colon', () => {
    // A raw colon would split the label and corrupt the issuer in most apps.
    const uri = otpauthUri({ secret: 'ABCD', account: 'a:b@example.com', issuer: 'hawkfolio' });
    expect(uri).toContain('hawkfolio:a%3Ab%40example.com');
  });
});

describe('recovery codes', () => {
  it('issues ten distinct codes', () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
  });

  it('uses only unambiguous characters', () => {
    for (const code of generateRecoveryCodes()) {
      expect(code).toMatch(/^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{5}-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{5}$/);
      expect(code).not.toMatch(/[01OILU]/);
    }
  });

  it('normalizes the ways a person will retype one', () => {
    const [code] = generateRecoveryCodes();
    const bare = code.replace('-', '');
    expect(normalizeRecoveryCode(code.toLowerCase())).toBe(bare);
    expect(normalizeRecoveryCode(` ${code} `)).toBe(bare);
    expect(normalizeRecoveryCode(bare)).toBe(bare);
  });
});
