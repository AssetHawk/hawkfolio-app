/**
 * Makes the database safe for more than one customer.
 *
 * Two jobs, both of which have to happen in Mongo rather than in code:
 *
 * 1. **Drop the stale unique indexes.** Left in place, `{chain, address}` would
 *    stop a second customer ever adding an address someone else already tracks,
 *    and `{day}` would make every customer's daily net worth point overwrite
 *    everyone else's. Both fail only once a second user exists, which is
 *    exactly when nobody is watching.
 *
 *    Verified on this environment: Modelence's store provisioning already
 *    reconciles `_modelence_`-prefixed indexes against the Store definition and
 *    had dropped both before this ran. Kept anyway — it is cheap, idempotent,
 *    and this is not a constraint worth assuming holds on every environment
 *    and every framework version.
 *
 * 2. **Remove the scaffold's demo account.** The project template seeds
 *    `demo@modelence.dev` with the password `12345678`, which is published in
 *    Modelence's own starter. Harmless on a private workspace; an open door on
 *    an app that is about to hold people's net worth and wallet addresses.
 */

import { dbUsers } from 'modelence/server';
import { dbSnapshots, dbWallets } from '@/server/portfolio/db';

const DEMO_HANDLE = 'demo@modelence.dev';

/**
 * Drops an index by key shape, tolerating its absence.
 *
 * Matched on the key rather than the name because the name is generated and
 * differs between the old and new definitions. Missing is a success: a fresh
 * environment never had the bad index in the first place.
 */
async function dropIndexByKey(
  collection: { indexes(): Promise<unknown[]>; dropIndex(name: string): Promise<unknown> },
  key: Record<string, number>,
  label: string
) {
  const wanted = JSON.stringify(key);
  const existing = (await collection.indexes()) as Array<{ name?: string; key?: unknown }>;

  for (const index of existing) {
    if (!index.name || JSON.stringify(index.key) !== wanted) continue;
    await collection.dropIndex(index.name);
    console.log(`[migration] dropped stale unique index ${label} (${index.name})`);
  }
}

export async function scopeDataToUsers() {
  await dropIndexByKey(
    dbWallets.requireCollection(),
    { chain: 1, address: 1 },
    'wallets.chain_address'
  );
  await dropIndexByKey(
    dbSnapshots.requireCollection(),
    { day: 1 },
    'portfolioSnapshots.day'
  );

  const { deletedCount } = await dbUsers.deleteMany({ handle: DEMO_HANDLE });
  if (deletedCount) {
    console.log(`[migration] removed ${deletedCount} scaffold demo account(s)`);
  }
}

/**
 * Deletes the throwaway accounts created while probing the auth flow during the
 * security review.
 *
 * Matched on the exact handles rather than anything broader: a filter like
 * "every unverified account" would look tidier and would delete real customers
 * who simply haven't clicked their verification link yet.
 *
 * These accounts never held portfolio data — the probe stopped at the login
 * wall — so there is nothing to re-orphan by removing them.
 */
const PROBE_HANDLES = ['sec-probe-1', 'sec-probe-2', 'sec-probe-3'];

export async function removeSecurityProbeAccounts() {
  const { deletedCount } = await dbUsers.deleteMany({ handle: { $in: PROBE_HANDLES } });
  if (deletedCount) {
    console.log(`[migration] removed ${deletedCount} security-review probe account(s)`);
  }
}

/**
 * Deletes the throwaway account used to prove the password-reset flow end to
 * end. Its reset token is left to expire on its own — the store is internal to
 * the framework, the row lives one hour, and it now points at a user id that no
 * longer resolves.
 *
 * A complete account was the only honest way to check it. `sendResetPasswordToken`
 * returns the same "if an account exists" message whether or not it did
 * anything, so a request for an unregistered address exercises none of the code
 * that can actually fail — the email-provider check, the token write, and the
 * `_system.site.url` lookup that builds the link all sit *after* the early
 * return. Firing it at a real user's account would have consumed that account's
 * hourly quota and mailed its owner.
 */
const RESET_PROBE_HANDLE = 'pwreset-probe-1';

export async function removePasswordResetProbeAccount() {
  const probe = await dbUsers.findOne({ handle: RESET_PROBE_HANDLE });
  if (!probe) return;

  await dbUsers.deleteOne({ _id: probe._id });
  console.log('[migration] removed the password-reset probe account');
}
