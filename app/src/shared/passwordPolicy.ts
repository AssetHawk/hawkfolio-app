/**
 * One password policy, shared by the signup form and the server.
 *
 * Shared rather than duplicated because the two copies would drift, and a
 * client rule stricter than the server's is merely annoying while a client rule
 * *looser* than the server's produces a rejection the user can't act on. The
 * client check is a courtesy — `validateSignup` in `app.ts` is the control.
 *
 * Length is the whole policy on purpose. Character-class rules ("must contain a
 * symbol") measurably push people toward `Password1!` and away from long
 * passphrases, so this asks for length and rejects the specific strings that
 * defeat it.
 */

/** Twelve, not eight. The framework's floor is 8; that admits every wordlist entry. */
export const MIN_PASSWORD_LENGTH = 12;

/** Shown under the password field so the requirement isn't a surprise on submit. */
export const PASSWORD_RULE = `At least ${MIN_PASSWORD_LENGTH} characters. A passphrase of a few words is stronger than a short password with symbols.`;

/**
 * Common passwords that are **long enough to pass the length check**.
 *
 * Deliberately not a generic top-100 list: `password` and `12345678` are
 * already excluded by the 12-character minimum, so listing them would pad this
 * without blocking anything. These are the 12+ character strings that actually
 * survive it — mostly keyboard walks and padded words.
 *
 * This is a floor, not a substitute for a breach corpus. The real upgrade is a
 * k-anonymity lookup against Have I Been Pwned's range API, which never sends
 * the password or its full hash; noted as the next step.
 */
const COMMON_PASSWORDS = new Set([
  'password1234',
  'passwordpassword',
  'password12345',
  'qwertyuiop12',
  'qwertyuiop123',
  'qwertyuiopasdfgh',
  '123456789012',
  '1234567890123',
  '123456789101',
  '111111111111',
  '000000000000',
  'iloveyou1234',
  'letmein12345',
  'welcome12345',
  'trustno1trustno1',
  'administrator',
  'abcd1234abcd',
  'zaq12wsxcde3',
  '1qaz2wsx3edc',
  'asdfghjkl123',
]);

/**
 * Returns a human-readable reason the password is unacceptable, or `null`.
 *
 * Returning the message rather than throwing lets the client render it inline
 * and the server throw it, from one implementation.
 */
export function checkPassword(password: string, email?: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  }

  const normalized = password.toLowerCase();
  if (COMMON_PASSWORDS.has(normalized)) {
    return 'That password is too common — please choose another';
  }

  // A single repeated character reaches any length while carrying almost no
  // entropy, and length alone would happily accept it.
  if (/^(.)\1+$/.test(password)) {
    return 'Password must not be a single repeated character';
  }

  if (email) {
    // The local part becomes the account handle, so it is effectively public.
    // Guarded on length so a two-letter local part can't ban half of English.
    const localPart = email.split('@')[0]?.toLowerCase() ?? '';
    if (localPart.length >= 4 && normalized.includes(localPart)) {
      return 'Password must not contain your email address';
    }
  }

  return null;
}
