/**
 * The `state` parameter for an exchange OAuth round-trip.
 *
 * ## What this is defending against
 *
 * OAuth's redirect step hands control to a third party and takes it back via
 * the user's browser, which means the callback is an endpoint an attacker can
 * make someone else's browser visit. Without `state`, an attacker completes
 * an Uphold authorization themselves, keeps the resulting `code`, and then
 * tricks a signed-in victim into loading `/exchanges/callback/uphold?code=…`.
 * The victim's Hawkfolio account silently gains a connection to the
 * *attacker's* Uphold account.
 *
 * That sounds harmless — attacker donates their balances — until you notice it
 * is a write into the victim's portfolio that the victim did not make, and that
 * everything downstream (net worth, history, exports) now contains data the
 * attacker controls and can change at will. It is the account-linking twin of
 * login CSRF, and the fix is the same: the callback must only accept a round
 * trip that *this* server started for *this* user.
 *
 * ## Why it is signed rather than stored
 *
 * A `pendingOAuth` collection would work, and would also need a TTL index, a
 * cleanup story, and a read on every callback. An HMAC over a payload that
 * already contains the user id gives the same guarantee with no state at all:
 * an attacker cannot mint a token naming the victim without the key, and the
 * callback re-checks the signed user id against the live session, so a token
 * minted for one account is useless in another.
 *
 * Replay inside the window is not a gap worth closing here. The OAuth `code` a
 * replayed state would accompany is single-use and expires in five minutes at
 * Uphold's end, so a second use buys nothing.
 *
 * The HMAC key is derived from the same master as the credential encryption
 * (see `secrets.ts`), so rotating that key invalidates in-flight authorizations
 * — a ten-minute inconvenience, and the correct direction to fail.
 */

import { randomBytes } from 'node:crypto';

import { keyedFingerprint, openForUser, safeEquals, sealForUser } from '../secrets';

/**
 * Ten minutes: long enough to read Uphold's consent screen, log in, and clear
 * a 2FA prompt; short enough that a state token found in a browser history or
 * a proxy log later is already dead.
 */
const TTL_MS = 10 * 60 * 1000;

/** Labels are user input that survives a round trip through a URL. Bound. */
const MAX_LABEL_LENGTH = 60;

const HMAC_DOMAIN = 'exchange-oauth-state';

/**
 * Sealing domain for the PKCE verifier. Distinct from every other `sealForUser`
 * scope so a blob minted here can never be opened as a TOTP secret or vice
 * versa — the AAD is the boundary, see `secrets.ts`.
 */
const PKCE_SCOPE = 'oauth-pkce';

interface StatePayload {
  /** Owner id. Re-checked against the live session on the way back. */
  u: string;
  /** Exchange id, so a state for one exchange can't complete another. */
  e: string;
  /** The label the user typed before being redirected. */
  l: string;
  /** Random, so two authorizations by the same user differ. */
  n: string;
  /** Expiry, epoch ms. */
  x: number;
  /**
   * The PKCE code verifier, sealed. Absent on exchanges that don't do PKCE.
   *
   * ## Why the verifier travels in the state at all
   *
   * PKCE needs the verifier at token exchange, and the only thing that survives
   * the redirect to the exchange and back is the state parameter. The
   * alternatives are a `pendingOAuth` collection (a row, a TTL index, a read on
   * every callback) or a cookie (which a cross-site redirect may not return).
   *
   * ## Why putting it here does not defeat PKCE
   *
   * The verifier must stay unknown to anyone who can see the authorization code.
   * Signing the state would not achieve that — the payload is base64, not
   * encryption, and anyone holding the redirect can read it. So it is *sealed*
   * with AES-256-GCM under the server's master key and bound to this user. An
   * attacker who intercepts `?code=…&state=…` has the code and an opaque blob,
   * which is exactly the position PKCE is designed to leave them in. Replaying
   * both at our own callback fails on the session check.
   */
  v?: string;
}

export class OAuthStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OAuthStateError';
  }
}

/**
 * Mint a state token. Opaque to the client, and safe to put in a URL.
 *
 * The token as a whole is signed rather than encrypted, because integrity is
 * the requirement for a user id and a label. The one field that *is* secret —
 * the PKCE verifier — is sealed individually before it goes in, so the payload
 * being readable costs nothing. See the note on `v` above.
 */
export function issueOAuthState(params: {
  userId: string;
  exchange: string;
  label: string;
  /** PKCE verifier, plaintext. Sealed here; never stored or logged in the clear. */
  codeVerifier?: string | null;
}): string {
  const payload: StatePayload = {
    u: params.userId,
    e: params.exchange,
    l: params.label.slice(0, MAX_LABEL_LENGTH),
    n: randomBytes(9).toString('base64url'),
    x: Date.now() + TTL_MS,
    ...(params.codeVerifier
      ? { v: sealForUser(PKCE_SCOPE, params.codeVerifier, params.userId) }
      : {}),
  };

  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${body}.${keyedFingerprint(HMAC_DOMAIN, body)}`;
}

/**
 * Verify a returned state token and recover what it carried.
 *
 * Order matters: the signature is checked before the payload is trusted for
 * anything, including its own expiry. Reading `x` off an unverified payload and
 * then validating would let an attacker choose their own deadline.
 *
 * The caller must still compare the returned `userId` against the session —
 * this function proves the token is one we issued, not that it belongs to
 * whoever is currently holding it.
 */
export function readOAuthState(state: string): {
  userId: string;
  exchange: string;
  label: string;
  /** Unsealed PKCE verifier, or null on an exchange that doesn't use PKCE. */
  codeVerifier: string | null;
} {
  const parts = state.split('.');
  if (parts.length !== 2) throw new OAuthStateError('That sign-in link is malformed. Start the connection again.');

  const [body, signature] = parts;
  if (!safeEquals(keyedFingerprint(HMAC_DOMAIN, body), signature)) {
    throw new OAuthStateError('That sign-in link could not be verified. Start the connection again.');
  }

  let payload: StatePayload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as StatePayload;
  } catch {
    throw new OAuthStateError('That sign-in link could not be read. Start the connection again.');
  }

  if (!payload?.u || !payload?.e || typeof payload.x !== 'number') {
    throw new OAuthStateError('That sign-in link is incomplete. Start the connection again.');
  }

  if (Date.now() > payload.x) {
    throw new OAuthStateError('That sign-in link expired. Start the connection again.');
  }

  /*
   * Unsealed only after the signature and the expiry have both passed, so a
   * forged blob never reaches the cipher. A failure here means the master key
   * changed mid-flight (see the header note) — the same advice applies as for a
   * bad signature, so it gets the same message rather than a cryptographic one.
   */
  let codeVerifier: string | null = null;
  if (payload.v) {
    try {
      codeVerifier = openForUser(PKCE_SCOPE, payload.v, payload.u);
    } catch {
      throw new OAuthStateError('That sign-in link could not be verified. Start the connection again.');
    }
  }

  return { userId: payload.u, exchange: payload.e, label: payload.l ?? '', codeVerifier };
}
