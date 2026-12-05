/**
 * Time-based one-time passwords (RFC 6238) and recovery codes.
 *
 * Pure functions only — no database, no config, no clock of its own. Everything
 * that varies (the time, the secret, the last step already spent) is passed in,
 * which is what makes the interesting cases testable: clock skew, replay of a
 * code that is still inside its window, and a code from the wrong minute.
 *
 * ## Why SHA-1 and 6 digits
 *
 * Not an oversight. RFC 6238 allows SHA-256, but Google Authenticator, Authy
 * and several password managers silently ignore the `algorithm` parameter in
 * the enrolment URI and compute SHA-1 regardless — so a "stronger" choice here
 * produces codes that never match, for a subset of users, with no error message
 * anyone can act on. The HMAC's preimage resistance is not the weak point of a
 * six-digit code that expires in thirty seconds; the rate limit on the endpoint
 * is. So: the interoperable defaults, and a hard limit on attempts.
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** RFC 4648 base32, which is what every authenticator app expects. */
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export const TOTP_DIGITS = 6;
export const TOTP_PERIOD_SECONDS = 30;

/**
 * How many steps either side of "now" are accepted.
 *
 * One step (±30s) is the usual compromise: phone clocks drift by a few seconds,
 * and a user who starts typing at second 29 should not be punished for it.
 * Widening this multiplies the number of codes valid at any instant, which
 * directly divides the work of a brute force — so it stays at 1 and the
 * tolerance for slow typing comes from the window boundary, not from a bigger
 * window.
 */
export const TOTP_WINDOW_STEPS = 1;

/** 160 bits, the RFC-recommended size and what every app handles cleanly. */
const SECRET_BYTES = 20;

const RECOVERY_CODE_COUNT = 10;
const RECOVERY_CODE_LENGTH = 10;

/**
 * Deliberately missing 0/O/1/I/L/U — the pairs people mistype when copying a
 * code off a printout, plus U because it turns codes into words. 30 symbols
 * over 10 characters is ~49 bits, which is far past guessable given these are
 * also behind the same rate limit as everything else.
 */
const RECOVERY_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

export function encodeBase32(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';

  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }

  // Trailing bits are left-aligned into a final character. No `=` padding:
  // authenticator apps accept it, but it survives copy/paste far less well.
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];

  return output;
}

export function decodeBase32(input: string): Buffer {
  // Accept what a human might paste: lowercase, spaces, and padding.
  const cleaned = input.toUpperCase().replace(/[\s=]/g, '');
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;

  for (const char of cleaned) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index === -1) throw new Error('Secret is not valid base32');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return Buffer.from(bytes);
}

/** A fresh shared secret, base32-encoded for display and for the QR. */
export function generateTotpSecret(): string {
  return encodeBase32(randomBytes(SECRET_BYTES));
}

/**
 * The `otpauth://` URI that goes into the QR code.
 *
 * The issuer appears both as a path prefix and as a parameter because different
 * apps read different ones, and getting it wrong means the entry shows up in
 * the user's authenticator as a bare email address next to their other
 * accounts.
 */
export function otpauthUri({
  secret,
  account,
  issuer,
}: {
  secret: string;
  account: string;
  issuer: string;
}): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/** Which 30-second step a moment in time falls in. */
export function stepFor(atMs: number): number {
  return Math.floor(atMs / 1000 / TOTP_PERIOD_SECONDS);
}

/** The code for one specific step. Exported for tests and for nothing else. */
export function codeForStep(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  // Big-endian 64-bit. Written as two 32-bit halves because a JS number cannot
  // hold the full range exactly — irrelevant until the year 10,000, but the
  // bit-shift version silently breaks at 2^31 steps, which is not.
  counter.writeUInt32BE(Math.floor(step / 2 ** 32), 0);
  counter.writeUInt32BE(step >>> 0, 4);

  const digest = createHmac('sha1', decodeBase32(secret)).update(counter).digest();

  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    (digest[offset + 1] << 16) |
    (digest[offset + 2] << 8) |
    digest[offset + 3];

  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0');
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export type TotpResult =
  | { ok: true; step: number }
  | { ok: false; reason: 'malformed' | 'mismatch' | 'replay' };

/**
 * Check a code, and say which step it belonged to.
 *
 * The step is returned so the caller can store it and reject that same code
 * again. Without that, a code stays usable for its whole window — which sounds
 * harmless until you picture it being read over someone's shoulder, or sitting
 * in a phishing proxy's log for the next twenty seconds. TOTP is only single-use
 * if something remembers.
 */
export function verifyTotp({
  secret,
  code,
  atMs,
  lastUsedStep,
}: {
  secret: string;
  code: string;
  atMs: number;
  lastUsedStep?: number | null;
}): TotpResult {
  const cleaned = code.replace(/\D/g, '');
  if (cleaned.length !== TOTP_DIGITS) return { ok: false, reason: 'malformed' };

  const current = stepFor(atMs);

  for (let offset = -TOTP_WINDOW_STEPS; offset <= TOTP_WINDOW_STEPS; offset++) {
    const step = current + offset;
    if (!constantTimeEquals(cleaned, codeForStep(secret, step))) continue;
    // The code is genuine; the only remaining question is whether it is spent.
    if (lastUsedStep != null && step <= lastUsedStep) return { ok: false, reason: 'replay' };
    return { ok: true, step };
  }

  return { ok: false, reason: 'mismatch' };
}

/** Ten single-use codes, grouped for legibility: `A1B2C-3D4E5`. */
export function generateRecoveryCodes(): string[] {
  const codes: string[] = [];

  for (let i = 0; i < RECOVERY_CODE_COUNT; i++) {
    // Rejection-free because the alphabet (30) divides evenly into 240, so
    // bytes 240–255 are the only bias source — dropped rather than folded.
    let code = '';
    while (code.length < RECOVERY_CODE_LENGTH) {
      for (const byte of randomBytes(RECOVERY_CODE_LENGTH)) {
        if (byte >= 240) continue;
        code += RECOVERY_ALPHABET[byte % RECOVERY_ALPHABET.length];
        if (code.length === RECOVERY_CODE_LENGTH) break;
      }
    }
    codes.push(`${code.slice(0, 5)}-${code.slice(5)}`);
  }

  return codes;
}

/**
 * Strip the formatting a person will inevitably type differently to how it was
 * printed — lowercase, missing dash, stray spaces — before comparing.
 */
export function normalizeRecoveryCode(raw: string): string {
  return raw.toUpperCase().replace(/[^0-9A-Z]/g, '');
}
