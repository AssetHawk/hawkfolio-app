/**
 * Two-factor authentication: enrolment, the challenge, and the gate.
 *
 * ## What this can and cannot enforce
 *
 * Modelence creates the session the moment the password checks out, and offers
 * no hook that runs *before* that — `onAfterLogin` fires once the session is
 * already linked. So this cannot make the second factor a condition of getting
 * a session. It makes it a condition of the session being **worth anything**:
 * `requireOwner` refuses every portfolio query and mutation until the session
 * has cleared the challenge.
 *
 * Stating the boundary honestly, because it is the part a reviewer should push
 * on: an attacker with a stolen password gets an authenticated session that can
 * read their own name and nothing else — no holdings, no wallets, no exchange
 * connections, no export, no deletion. What they can still do is occupy a
 * session and see that the account exists. That is a smaller surface than most
 * bolt-on 2FA, which typically guards the login form and leaves the API open.
 *
 * ## Why the gate lives in `requireOwner`
 *
 * Because it is already the single door every piece of user data goes through,
 * and it is enforced by a type nobody can forge. Putting the check anywhere
 * else would mean remembering it at ~40 call sites, which is exactly the class
 * of mistake `owner.ts` exists to make impossible. A new query added next year
 * gets the gate for free, without its author knowing 2FA exists.
 *
 * ## Storage
 *
 * The TOTP secret is sealed (AES-256-GCM, AAD-bound to the user) so a database
 * leak does not hand over a permanent second factor. Recovery codes are bcrypt
 * hashes, because they are only ever compared. Session verification stores a
 * keyed hash of the session token, never the token.
 */

import bcrypt from 'bcrypt';
import { AuthError } from 'modelence';
import { ObjectId, dbUsers } from 'modelence/server';
import { dbTwoFactor, dbTwoFactorSessions } from './db';
import { isEncryptionConfigured, keyedFingerprint, openForUser, sealForUser } from './secrets';
import {
  generateRecoveryCodes,
  generateTotpSecret,
  normalizeRecoveryCode,
  otpauthUri,
  verifyTotp,
} from './totp';

/** Domain separation for the sealed secret. See `sealForUser`. */
const TOTP_SCOPE = 'totp';

/** What the authenticator app shows above the code. */
const ISSUER = 'hawkfolio';

/**
 * Cost factor for recovery-code hashes.
 *
 * Lower than a password's would be, and deliberately: a check has to compare
 * the input against every unused code, so the cost is multiplied by ten on a
 * path a locked-out user is already anxious about. These are 49 bits of
 * generated randomness, not a human-chosen password — there is no dictionary to
 * defend against, so the slow-hash argument is much weaker here than it is for
 * passwords, and the rate limit does the real work.
 *
 * The rate limit that argument leans on has been **confirmed to exist**, not
 * assumed: `verifyTwoFactor` and `confirmTwoFactorEnrollment` in
 * `portfolio/index.ts` both call `consumeRateLimit` on the
 * `twoFactorChallenge` bucket before parsing their input, and the module
 * declares that bucket as 5 per 5 minutes and 20 per hour, keyed by **user id**
 * rather than IP — so it cannot be shed by rotating source addresses. Twenty
 * guesses an hour against 49 bits is not a threat model bcrypt rounds affect.
 *
 * Note that the framework contributes nothing here. Modelence's built-in auth
 * rate limiting covers `signin`, `signup`, `signupAttempt`, `verification`,
 * `passwordReset`, `magicLink` and `oneTimeCode`, and 2FA in this app is our
 * own code rather than a framework feature. If those `consumeRateLimit` calls
 * are ever removed, this constant is no longer defensible and the endpoint
 * becomes an offline-speed oracle over a small set of live codes.
 */
const RECOVERY_HASH_ROUNDS = 10;

export type TwoFactorStatus = {
  /** True once enrolment has been confirmed with a working code. */
  enabled: boolean;
  /** True when enrolment has started but no code has confirmed it yet. */
  pending: boolean;
  /** Whether *this* session has cleared the challenge. */
  sessionVerified: boolean;
  /** How many recovery codes are still unspent. */
  recoveryCodesRemaining: number;
  confirmedAt: Date | null;
  /**
   * Whether the environment has an encryption key configured.
   *
   * The TOTP secret is sealed with the same key as exchange credentials, so
   * enrolment simply cannot work without it. Surfaced here so the account page
   * can say why the button is disabled, rather than letting the user press it
   * and read a stack of jargon. Existing users are unaffected either way — the
   * gate returns early for anyone with no enrolment row, so a missing key never
   * touches a session that isn't using 2FA.
   */
  encryptionReady: boolean;
};

/**
 * Identifies a session without storing anything that could log in as it.
 *
 * Must be deterministic — this value is the lookup key — which is why it is a
 * keyed hash and not a sealed blob.
 */
function sessionTokenHash(authToken: string): string {
  return keyedFingerprint('two-factor/session', authToken);
}

/**
 * The slice of the framework's session object this module needs. Structural
 * rather than imported because `Session` is not re-exported from
 * `modelence/server`, and depending on only these two fields keeps the coupling
 * to the framework's internals as small as it can be.
 */
export type SessionRef = { authToken: string; expiresAt: Date };

/**
 * The only sanctioned way past the gate — and it deliberately does not return an
 * `Owner`.
 *
 * The 2FA endpoints have a bootstrapping problem: a session that has not yet
 * passed the challenge must still be able to *take* the challenge. If they went
 * through `requireOwner` they would be locked behind the very check they exist
 * to satisfy.
 *
 * Handing back a bare `ObjectId` rather than an `Owner` is what keeps that from
 * becoming a hole. `Owner` is the capability to read portfolio data, and this
 * function cannot mint one — `Owner`'s constructor is private to `owner.ts`. So
 * the worst an unverified session can do with this is operate on its own 2FA
 * row, which is exactly the intent.
 */
export function requireUserId(context: { user: { id: string } | null }): ObjectId {
  const id = context.user?.id;
  if (!id) throw new AuthError('Please sign in first');
  return new ObjectId(id);
}

export async function getTwoFactorStatus(
  userId: ObjectId,
  session: SessionRef | null,
): Promise<TwoFactorStatus> {
  const row = await dbTwoFactor.findOne({ userId });
  const encryptionReady = isEncryptionConfigured();

  if (!row) {
    return {
      enabled: false,
      pending: false,
      sessionVerified: false,
      recoveryCodesRemaining: 0,
      confirmedAt: null,
      encryptionReady,
    };
  }

  const enabled = row.status === 'active';

  return {
    enabled,
    pending: row.status === 'pending',
    sessionVerified: enabled ? await isSessionVerified(userId, session) : true,
    recoveryCodesRemaining: row.recoveryCodes.filter((code) => !code.usedAt).length,
    confirmedAt: row.confirmedAt ?? null,
    encryptionReady,
  };
}

/**
 * Has this session cleared the challenge?
 *
 * A missing session (in-process invocation, SSR) is treated as *not* verified.
 * Failing closed is the only safe reading: the alternative would make any code
 * path without an HTTP session an authentication bypass.
 */
export async function isSessionVerified(
  userId: ObjectId,
  session: SessionRef | null,
): Promise<boolean> {
  if (!session?.authToken) return false;
  const row = await dbTwoFactorSessions.findOne({
    userId,
    tokenHash: sessionTokenHash(session.authToken),
    // Belt and braces over the TTL index. Mongo's TTL monitor sweeps about once
    // a minute, so an expired row can linger — and "expired but not yet swept"
    // must not read as verified. The index is for cleanup; this is the check.
    expiresAt: { $gt: new Date() },
  });
  return Boolean(row);
}

/**
 * The check `requireOwner` runs. Returns nothing; throws when the gate is shut.
 *
 * The client normally never sees this — `TwoFactorGate` renders the challenge
 * before any gated query is issued. It carries a machine-readable code anyway,
 * so anything calling the API directly (a future mobile client, a script) gets
 * something it can branch on rather than prose it would have to pattern-match.
 */
export const TWO_FACTOR_REQUIRED_CODE = 'TWO_FACTOR_REQUIRED';

export class TwoFactorRequiredError extends AuthError {
  constructor() {
    // The machine-readable code is what the client branches on. Matching the
    // prose instead would break the redirect the first time someone reworded
    // an error message, and nothing would fail loudly when it did.
    super('Two-factor verification required', TWO_FACTOR_REQUIRED_CODE);
    this.name = 'TwoFactorRequiredError';
  }
}

export async function assertSessionPassedTwoFactor(
  userId: ObjectId,
  session: SessionRef | null,
): Promise<void> {
  const row = await dbTwoFactor.findOne({ userId });
  // No enrolment, or an unconfirmed one, gates nothing.
  if (!row || row.status !== 'active') return;
  if (await isSessionVerified(userId, session)) return;
  throw new TwoFactorRequiredError();
}

/**
 * Step one: mint a secret and show it.
 *
 * Overwrites any previous *pending* enrolment — someone who abandoned setup and
 * came back should get a clean QR rather than one tied to a secret they may
 * have half-scanned. It refuses to touch an **active** one, because silently
 * replacing a working secret is how people get locked out of their own account.
 */
export async function beginTwoFactorEnrollment(
  userId: ObjectId,
): Promise<{ secret: string; uri: string }> {
  const existing = await dbTwoFactor.findOne({ userId });
  if (existing?.status === 'active') {
    throw new Error('Two-factor authentication is already on for this account. Turn it off first.');
  }

  const secret = generateTotpSecret();
  const user = await dbUsers.findOne({ _id: userId });
  const account =
    (user as { emails?: Array<{ address?: string }> } | null)?.emails?.[0]?.address ?? 'account';

  // Sealed before it is stored, so the row is useless on its own.
  const sealed = sealForUser(TOTP_SCOPE, secret, userId.toString());

  await dbTwoFactor.upsertOne(
    { userId },
    {
      $set: {
        status: 'pending',
        secret: sealed,
        recoveryCodes: [],
        createdAt: new Date(),
      },
      $unset: { lastUsedStep: '', confirmedAt: '' },
      $setOnInsert: { userId },
    },
  );

  return { secret, uri: otpauthUri({ secret, account, issuer: ISSUER }) };
}

/**
 * Step two: prove the secret actually reached the authenticator.
 *
 * Requiring a working code before switching the gate on is the difference
 * between 2FA and a lockout. A mistyped secret, a QR that never rendered, a
 * phone with a badly wrong clock — all of them fail here, harmlessly, instead
 * of at the next sign-in when there is no way back in.
 *
 * Returns the recovery codes. This is the **only** time they exist in plaintext
 * anywhere; only their hashes are stored.
 */
export async function confirmTwoFactorEnrollment(
  userId: ObjectId,
  code: string,
  session: SessionRef | null,
): Promise<string[]> {
  const row = await dbTwoFactor.findOne({ userId });
  if (!row || row.status !== 'pending') {
    throw new Error('Start setting up two-factor authentication before confirming it.');
  }

  const secret = openForUser(TOTP_SCOPE, row.secret, userId.toString());
  const result = verifyTotp({ secret, code, atMs: Date.now(), lastUsedStep: row.lastUsedStep });
  if (!result.ok) {
    throw new AuthError(
      result.reason === 'malformed'
        ? 'Enter the 6-digit code from your authenticator app.'
        : 'That code is not right. Check your phone’s clock is set automatically, then try the current code.',
    );
  }

  const codes = generateRecoveryCodes();
  const hashed = await Promise.all(
    codes.map(async (plain) => ({
      hash: await bcrypt.hash(normalizeRecoveryCode(plain), RECOVERY_HASH_ROUNDS),
    })),
  );

  await dbTwoFactor.updateOne(
    { userId },
    {
      $set: {
        status: 'active',
        confirmedAt: new Date(),
        lastUsedStep: result.step,
        recoveryCodes: hashed,
      },
    },
  );

  // The session that just proved possession is verified without re-asking.
  // Anything else would bounce the user straight to a challenge they have
  // demonstrably passed one second earlier.
  if (session) await markSessionVerified(userId, session);

  return codes;
}

async function markSessionVerified(userId: ObjectId, session: SessionRef): Promise<void> {
  await dbTwoFactorSessions.upsertOne(
    { tokenHash: sessionTokenHash(session.authToken) },
    {
      $set: {
        userId,
        verifiedAt: new Date(),
        /*
         * Tied to the session's expiry as it stands *now*, never longer. A
         * verification that outlived its session would be a token nobody can
         * revoke.
         *
         * Note the framework slides a session's expiry forward on every request
         * while this row's stays fixed, so someone who never signs out is
         * re-challenged about once a week. That is deliberate rather than an
         * oversight: a stolen laptop with a live session should not stay past
         * the second factor indefinitely, and re-entering a code every seven
         * days is a cost worth the bound. Refreshing this alongside the session
         * would remove the bound entirely.
         */
        expiresAt: session.expiresAt,
      },
    },
  );
}

export type ChallengeOutcome = { method: 'totp' } | { method: 'recovery'; remaining: number };

/**
 * The challenge itself: a TOTP code, or one recovery code.
 *
 * Both are accepted at the same entry point so the UI is one field rather than
 * a mode switch — the two formats cannot be confused (six digits versus ten
 * letters), and a user who has lost their phone should not have to find a
 * different button while stressed.
 */
export async function verifyTwoFactorChallenge(
  userId: ObjectId,
  rawCode: string,
  session: SessionRef | null,
): Promise<ChallengeOutcome> {
  if (!session) throw new AuthError('No active session to verify.');

  const row = await dbTwoFactor.findOne({ userId });
  if (!row || row.status !== 'active') {
    throw new Error('Two-factor authentication is not on for this account.');
  }

  const looksLikeRecovery = normalizeRecoveryCode(rawCode).length > 6;

  if (!looksLikeRecovery) {
    const secret = openForUser(TOTP_SCOPE, row.secret, userId.toString());
    const result = verifyTotp({
      secret,
      code: rawCode,
      atMs: Date.now(),
      lastUsedStep: row.lastUsedStep,
    });

    if (result.ok) {
      await dbTwoFactor.updateOne({ userId }, { $set: { lastUsedStep: result.step } });
      await markSessionVerified(userId, session);
      return { method: 'totp' };
    }

    throw new AuthError(
      result.reason === 'replay'
        ? 'That code has already been used. Wait for the next one.'
        : 'That code is not right.',
    );
  }

  const candidate = normalizeRecoveryCode(rawCode);
  const unused = row.recoveryCodes.filter((entry) => !entry.usedAt);

  for (const entry of unused) {
    if (!(await bcrypt.compare(candidate, entry.hash))) continue;

    // Burn it. Matching on the hash rather than an index means a concurrent
    // request cannot spend a different code by accident.
    await dbTwoFactor.updateOne(
      { userId, 'recoveryCodes.hash': entry.hash },
      { $set: { 'recoveryCodes.$.usedAt': new Date() } },
    );
    await markSessionVerified(userId, session);
    return { method: 'recovery', remaining: unused.length - 1 };
  }

  throw new AuthError('That code is not right.');
}

/**
 * Both factors, for the two actions that change what it takes to get in.
 *
 * The password alone is **not** enough here, and getting that wrong would have
 * quietly cancelled the entire feature: an attacker who has stolen a password
 * holds a live session and the password, so a password-only "turn off 2FA"
 * button hands them the account in one click. The second factor has to guard
 * its own removal or it guards nothing.
 *
 * The password is still required on top, because a verified session left open
 * on a borrowed laptop is not proof that the person at the keyboard is the
 * account holder.
 *
 * The cost is that someone who has lost both their phone and their recovery
 * codes cannot turn 2FA off. That is the intended answer — the alternative is a
 * bypass, and recovery codes exist precisely so this is a situation the user
 * chose rather than one the design imposed.
 */
async function requireBothFactors(
  userId: ObjectId,
  password: string,
  session: SessionRef | null,
): Promise<void> {
  await requirePassword(userId, password);
  if (!(await isSessionVerified(userId, session))) {
    throw new TwoFactorRequiredError();
  }
}

/**
 * Turn it off.
 *
 * Every session's verification is dropped too — leaving them behind would mean
 * a later re-enrolment silently trusted sessions that had never seen the new
 * secret.
 */
export async function disableTwoFactor(
  userId: ObjectId,
  password: string,
  session: SessionRef | null,
): Promise<void> {
  await requireBothFactors(userId, password, session);
  await dbTwoFactor.deleteMany({ userId });
  await dbTwoFactorSessions.deleteMany({ userId });
}

/**
 * Issue a fresh set of recovery codes, invalidating the old ones.
 *
 * Needed after someone spends a code, or prints the list and loses the paper.
 * Gated exactly like `disableTwoFactor`: a fresh sheet of codes is a fresh set
 * of ways in, so minting one must cost as much as removing the factor entirely.
 */
export async function regenerateTwoFactorRecoveryCodes(
  userId: ObjectId,
  password: string,
  session: SessionRef | null,
): Promise<string[]> {
  await requireBothFactors(userId, password, session);

  const row = await dbTwoFactor.findOne({ userId });
  if (!row || row.status !== 'active') {
    throw new Error('Two-factor authentication is not on for this account.');
  }

  const codes = generateRecoveryCodes();
  const hashed = await Promise.all(
    codes.map(async (plain) => ({
      hash: await bcrypt.hash(normalizeRecoveryCode(plain), RECOVERY_HASH_ROUNDS),
    })),
  );

  await dbTwoFactor.updateOne({ userId }, { $set: { recoveryCodes: hashed } });
  return codes;
}

/**
 * Same check `account.ts` runs before deletion, against the same stored hash
 * the framework's own login uses. Duplicated rather than shared because the two
 * modules give different advice on failure, and merging them would mean one
 * module importing the other's error copy.
 */
async function requirePassword(userId: ObjectId, password: string): Promise<void> {
  const user = await dbUsers.findOne({ _id: userId });
  const hash = (user as { authMethods?: { password?: { hash?: string } } } | null)?.authMethods
    ?.password?.hash;

  if (!hash) {
    throw new AuthError(
      'This account has no password set, so this change cannot be confirmed here.',
    );
  }
  if (!(await bcrypt.compare(password, hash))) {
    throw new AuthError('That password is not correct');
  }
}
