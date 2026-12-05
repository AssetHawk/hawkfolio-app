/**
 * Encryption at rest for exchange API credentials.
 *
 * ## Threat model
 *
 * This protects against one specific, likely thing: someone reads the database.
 * A leaked backup, a misconfigured Atlas rule, a support engineer with a Mongo
 * shell, or this app's own GDPR export accidentally dumping a document. In all
 * of those the attacker sees stored bytes and nothing else, and sealed bytes
 * are useless to them.
 *
 * It does **not** protect against an attacker who is already running code in
 * this process — such an attacker can read the master key out of config and
 * decrypt everything. That's not a gap this layer can close; the only real
 * mitigations there are read-only exchange keys (enforced in the UI copy) and
 * an IP allowlist on the key itself. Being honest about that is the point:
 * "encrypted at rest" is a real control with a real boundary, not a magic word.
 *
 * ## Format
 *
 * `v1.<iv>.<tag>.<ciphertext>`, each part base64url. AES-256-GCM.
 *
 * The leading version tag exists so the master key can be rotated later without
 * a flag day: a future `v2` reader keeps `openSealed` working on old rows while
 * new writes use the new key. Adding a version *after* the fact means writing a
 * migration that has to guess which rows are which, so it costs three
 * characters now and is free forever.
 *
 * ## Master key
 *
 * There is no KMS here, so the key is a Modelence `secret` config value
 * (encrypted at rest by Modelence, masked in the dashboard, and per
 * environment — so sandbox credentials cannot be decrypted with a production
 * key or vice versa). Whatever the user pastes is run through HKDF-SHA256 to
 * get exactly 32 bytes, which means any sufficiently long high-entropy string
 * works — `openssl rand -base64 32` produces 44 characters and is the
 * recommended answer — instead of demanding a value of one exact length.
 */

import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { getConfig } from 'modelence/server';

const CONFIG_KEY = 'portfolio.exchangeEncryptionKey';
const CURRENT_VERSION = 'v1';
const MIN_MASTER_KEY_LENGTH = 32;

/**
 * Fixed HKDF salt. A salt's job here is domain separation between the two keys
 * we derive from the same master, which `info` already does; it is not a
 * per-record nonce (that's the IV) and it must be constant or nothing would
 * ever decrypt. Hardcoding it is correct, not an oversight.
 */
const HKDF_SALT = Buffer.from('hawkfolio.exchange-credentials');

export class MissingEncryptionKeyError extends Error {
  constructor() {
    super(
      'An encryption key is needed before secrets can be stored. Set "Exchange encryption key" in your Modelence dashboard configuration — it protects exchange credentials and two-factor secrets alike.',
    );
    this.name = 'MissingEncryptionKeyError';
  }
}

export class SealedDataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SealedDataError';
  }
}

function masterKey(): string {
  const raw = String(getConfig(CONFIG_KEY) ?? '').trim();
  if (raw.length < MIN_MASTER_KEY_LENGTH) {
    // Fail closed. The alternative — deriving from an empty string — would
    // "work" perfectly and store every customer's API keys under a key an
    // attacker can guess in one try.
    throw new MissingEncryptionKeyError();
  }
  return raw;
}

/**
 * Latches the warning below to one line per process.
 *
 * Reset once the key becomes usable, so a *later* removal warns again rather
 * than going quiet because an earlier boot already complained.
 */
let warnedMissingKey = false;

/** True when credentials can be stored at all. Lets the UI explain, not crash. */
export function isEncryptionConfigured(): boolean {
  try {
    masterKey();
    warnedMissingKey = false;
    return true;
  } catch {
    /*
     * One line, not silence — but never the value, and never per-request spam.
     * When this was diagnosed the symptom was "2FA keeps asking me to set a
     * key" with nothing in the log to say whether the key was missing, too
     * short, or set in a different environment. Length is enough to tell those
     * apart; the value never belongs in a log.
     */
    if (!warnedMissingKey) {
      warnedMissingKey = true;
      const length = String(getConfig(CONFIG_KEY) ?? '').trim().length;
      console.warn(
        `[secrets] ${CONFIG_KEY} is unusable (${length} chars, needs >= ${MIN_MASTER_KEY_LENGTH}). Exchange credentials and two-factor setup are disabled until it is set.`,
      );
    }
    return false;
  }
}

const derivedCache = new Map<string, Buffer>();

function derive(info: string): Buffer {
  const master = masterKey();
  // Cache on the master too, so rotating the config value in the dashboard
  // takes effect without a restart instead of silently using the stale key.
  const cacheKey = `${info}:${createHmac('sha256', HKDF_SALT).update(master).digest('base64')}`;
  const hit = derivedCache.get(cacheKey);
  if (hit) return hit;

  const key = Buffer.from(
    hkdfSync('sha256', Buffer.from(master, 'utf8'), HKDF_SALT, Buffer.from(info), 32),
  );
  derivedCache.set(cacheKey, key);
  return key;
}

function b64u(buf: Buffer): string {
  return buf.toString('base64url');
}

/**
 * Additional authenticated data, binding a sealed blob to one user and one
 * exchange. GCM verifies this on open without storing it, so a stolen
 * ciphertext copied into another user's row fails to decrypt rather than
 * quietly handing that user someone else's Coinbase key.
 */
function aad(userId: string, exchange: string): Buffer {
  return Buffer.from(`hawkfolio|exchange|${CURRENT_VERSION}|${userId}|${exchange}`, 'utf8');
}

/**
 * Encrypt a credential blob. `plaintext` is normally `JSON.stringify(fields)`.
 *
 * Callers must never log the input or the return value together with anything
 * that identifies the row — and must never log the input at all.
 */
export function seal(plaintext: string, userId: string, exchange: string): string {
  const key = derive('aes-256-gcm/credentials');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad(userId, exchange));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [CURRENT_VERSION, b64u(iv), b64u(tag), b64u(ciphertext)].join('.');
}

/**
 * Decrypt a blob sealed by {@link seal}, for the same user and exchange.
 *
 * Throws on any tampering, on the wrong master key, and on a blob that belongs
 * to a different row. Every one of those is the same error to the caller on
 * purpose: distinguishing "wrong key" from "wrong owner" tells an attacker
 * which of the two they got right.
 */
export function openSealed(sealed: string, userId: string, exchange: string): string {
  const parts = sealed.split('.');
  if (parts.length !== 4) throw new SealedDataError('Stored credential is malformed');

  const [version, ivPart, tagPart, ctPart] = parts;
  if (version !== CURRENT_VERSION) {
    throw new SealedDataError(`Stored credential uses unsupported format "${version}"`);
  }

  try {
    const key = derive('aes-256-gcm/credentials');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivPart, 'base64url'));
    decipher.setAAD(aad(userId, exchange));
    decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(ctPart, 'base64url')),
      decipher.final(),
    ]);
    return plaintext.toString('utf8');
  } catch {
    throw new SealedDataError(
      'Stored credential could not be decrypted. If the exchange encryption key changed, reconnect this exchange.',
    );
  }
}

/**
 * The same sealing, for a secret that belongs to a user rather than to one of
 * their exchange connections — currently the TOTP shared secret.
 *
 * A separate pair of functions rather than a magic `exchange` value, because
 * the AAD is the security boundary: `hawkfolio|user/totp|v1|<id>` can never
 * collide with `hawkfolio|exchange|v1|<id>|<exchange>`, so a blob sealed for
 * one purpose cannot be replayed into the other. Same master key, same
 * derivation, different domain.
 */
function userAad(scope: string, userId: string): Buffer {
  return Buffer.from(`hawkfolio|user/${scope}|${CURRENT_VERSION}|${userId}`, 'utf8');
}

export function sealForUser(scope: string, plaintext: string, userId: string): string {
  const key = derive('aes-256-gcm/credentials');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(userAad(scope, userId));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return [CURRENT_VERSION, b64u(iv), b64u(cipher.getAuthTag()), b64u(ciphertext)].join('.');
}

export function openForUser(scope: string, sealed: string, userId: string): string {
  const parts = sealed.split('.');
  if (parts.length !== 4) throw new SealedDataError('Stored secret is malformed');

  const [version, ivPart, tagPart, ctPart] = parts;
  if (version !== CURRENT_VERSION) {
    throw new SealedDataError(`Stored secret uses unsupported format "${version}"`);
  }

  try {
    const key = derive('aes-256-gcm/credentials');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivPart, 'base64url'));
    decipher.setAAD(userAad(scope, userId));
    decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(ctPart, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    throw new SealedDataError(
      'Stored secret could not be decrypted. If the encryption key changed, this will need to be set up again.',
    );
  }
}

/**
 * A stable, non-reversible identifier for a credential.
 *
 * Used to stop the same API key being connected twice to one account, which
 * would double-count every balance on it. It has to be deterministic — a hash,
 * not the ciphertext, since GCM's random IV makes two seals of the same key
 * look unrelated — and it must reveal nothing, since it lands in an index.
 *
 * Keyed HMAC rather than a bare hash so it can't be dictionary-attacked against
 * a leaked table of key ids, and derived under a different `info` string so it
 * is cryptographically unrelated to the encryption key.
 *
 * Known limitation, worth stating in the UI: rotating the master key changes
 * every fingerprint, so duplicate detection resets. That is strictly better
 * than the alternative of an unkeyed hash.
 */
export function credentialFingerprint(exchange: string, keyId: string): string {
  return createHmac('sha256', derive('hmac-sha256/fingerprint'))
    .update(`${exchange}|${keyId.trim()}`)
    .digest('hex');
}

/**
 * A keyed, deterministic hash of an opaque token, for storing "which token"
 * without storing the token.
 *
 * Used for session auth tokens in the two-factor tables. Deterministic is the
 * whole requirement — a sealed blob would be useless here, since GCM's random
 * IV means the same token seals differently every time and could never be
 * looked up. Keyed rather than a bare SHA-256 so that possession of the
 * database alone does not let someone confirm a guessed token offline.
 *
 * `domain` keeps unrelated uses from producing the same digest for the same
 * input; it is not a secret.
 */
export function keyedFingerprint(domain: string, value: string): string {
  return createHmac('sha256', derive('hmac-sha256/fingerprint'))
    .update(`${domain}\u0000${value}`)
    .digest('hex');
}

/** Constant-time compare for fingerprints and other opaque tokens. */
export function safeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Everything but the last 4 characters, masked. For showing *which* key is
 * connected without showing the key. Only ever applied to non-secret
 * identifiers (see `displayable` in `src/shared/exchanges.ts`) — masking is a
 * display convenience, not a substitute for not sending the secret.
 */
export function keyHint(keyId: string): string {
  const trimmed = keyId.trim();
  if (trimmed.length <= 8) return '••••';
  return `••••${trimmed.slice(-8)}`;
}
