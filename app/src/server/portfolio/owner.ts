/**
 * Who the data belongs to.
 *
 * This file exists because of one specific failure mode: in a multi-tenant app,
 * a forgotten `userId` filter **does not throw, does not fail a type check, and
 * does not look wrong in review**. It just quietly returns another customer's
 * net worth. There are ~39 store call sites here; relying on remembering the
 * filter at every one of them is not a security model.
 *
 * So ownership is a *value you have to be given*, not a field you have to
 * remember. `Owner` cannot be constructed from outside this module, and every
 * data-layer function takes one as its first argument. Forgetting to scope a
 * query is therefore a **compile error**, not a data leak — the whole point.
 *
 * The rule for anything reading or writing per-user data:
 *   1. take `owner: Owner` as the first parameter,
 *   2. spread `owner.filter` into every selector,
 *   3. spread `owner.stamp` into every inserted document.
 */

import { AuthError } from 'modelence';
import { ObjectId, type UserInfo } from 'modelence/server';
import { assertSessionPassedTwoFactor, type SessionRef } from './twoFactor';

/** Blocks structural typing — `{ userId }` is not assignable to `Owner`. */
declare const ownerBrand: unique symbol;

export class Owner {
  private declare readonly [ownerBrand]: true;

  /**
   * Private so an `Owner` can only come from `requireOwner` (a real request) or
   * `Owner.forBackgroundJob` (a cron that has enumerated real users). If you
   * find yourself wanting a third way in, you are probably about to widen a
   * hole rather than fix one.
   */
  private constructor(readonly userId: ObjectId) {}

  /**
   * For scheduled work, which has no session but still must not operate across
   * everyone at once. Deliberately verbose and greppable: every call site is
   * something a reviewer should look at.
   */
  static forBackgroundJob(userId: ObjectId) {
    return new Owner(userId);
  }

  /** @internal Only `requireOwner` should reach for this. */
  static fromAuthenticatedUser(userId: ObjectId) {
    return new Owner(userId);
  }

  /** Spread into **every** query selector touching per-user data. */
  get filter() {
    return { userId: this.userId };
  }

  /** Spread into **every** document inserted into a per-user store. */
  get stamp() {
    return { userId: this.userId };
  }

  equals(other: Owner) {
    return this.userId.equals(other.userId);
  }

  toString() {
    return this.userId.toString();
  }
}

/**
 * The single door from "a request happened" to "this data may be touched".
 *
 * Throws rather than returning null: a caller that forgets to null-check would
 * otherwise fall through to unscoped access, which is exactly the bug this
 * whole file exists to prevent. Failing loudly is the safe default.
 *
 * ## Why this is `async`, and why the second factor is checked here
 *
 * Being signed in is no longer sufficient on an account that has turned on
 * two-factor authentication — the session must also have cleared the challenge.
 * That check needs the database, hence the promise, and every caller already
 * sits inside an `async` handler so the cost is a keystroke.
 *
 * It lives *here* rather than in the individual handlers for the same reason
 * the `Owner` brand does: this is the one place all ~40 of them pass through,
 * so the gate cannot be forgotten by someone adding query number 41. Putting it
 * anywhere else would turn "did you remember 2FA?" into a review checklist
 * item, and review checklists are what this file exists to replace.
 *
 * The framework creates a session as soon as the password matches and gives no
 * hook to prevent that, so this is where 2FA becomes real: the session exists,
 * and it can read nothing.
 */
export async function requireOwner(context: {
  user: UserInfo | null;
  session?: SessionRef | null;
}): Promise<Owner> {
  const id = context.user?.id;
  if (!id) {
    throw new AuthError('Please sign in to view your portfolio');
  }

  const userId = new ObjectId(id);
  await assertSessionPassedTwoFactor(userId, context.session ?? null);

  return Owner.fromAuthenticatedUser(userId);
}
