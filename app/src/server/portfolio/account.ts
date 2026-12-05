/**
 * Account self-service: take your data out, or take your account away.
 *
 * Both of these are legal obligations rather than features — GDPR Art. 15/20
 * (access and portability) and Art. 17 (erasure), plus CCPA's equivalents — and
 * they become obligations the moment the app charges a subscriber in the EU or
 * California. They are far cheaper to build before there is data to migrate
 * than after.
 *
 * The two operations share this file because they must share one definition of
 * "your data". If export and deletion ever disagree about which collections
 * belong to a user, one of them is lying: either the export is incomplete, or
 * the deletion leaves something behind. Keeping the list in a single place
 * (`OWNED_STORES`) means adding a per-user store to the app updates both.
 */

import bcrypt from 'bcrypt';
import { AuthError } from 'modelence';
import { ObjectId, Store, dbUsers, deleteUser } from 'modelence/server';
import { CONTACT_EMAIL } from '@/shared/legal';
import {
  dbExchanges,
  dbFlareSnapshots,
  dbHoldings,
  dbLiabilities,
  dbSnapshots,
  dbTwoFactor,
  dbTwoFactorSessions,
  dbWalletNfts,
  dbWallets,
} from './db';
import type { Owner } from './owner';

/**
 * Every store holding data that belongs to one user.
 *
 * `nftCollections` is deliberately absent. It caches what OpenSea publishes
 * about a public collection — artwork, name, supply — keyed by slug, with no
 * `userId`, no quantities and no valuations. It is not personal data, and
 * deleting a leaving user's cache entries would degrade the app for everyone
 * else still holding the same collection while erasing nothing about them.
 *
 * The label is what the user sees in their export file, so it is written for a
 * person reading a JSON dump, not for a developer reading the schema.
 */
const OWNED_STORES: ReadonlyArray<{
  key: string;
  label: string;
  store: Store<any, any>;
  /**
   * When set, **only** these fields are exported — everything else on the row
   * is dropped. Deletion ignores this; it removes the whole row either way.
   *
   * An allowlist rather than a list of things to strip, and the difference is
   * the whole point. A denylist is only correct until the next schema change:
   * add a field, forget to list it, and it ships in a file that lands in the
   * user's downloads folder and their cloud backup. With an allowlist a new
   * field is invisible until someone consciously adds it, so the failure mode
   * of forgetting is an incomplete export rather than a leaked secret.
   *
   * This is not hypothetical here — the planned Uphold adapter is OAuth2, so
   * the next credential field on this store is already on the roadmap.
   */
  exportFields?: string[];
  /**
   * Withheld fields that are still *named* in the file, so it shows something
   * was held back rather than looking as if the field never existed. Must be
   * disjoint from `exportFields`.
   */
  redact?: string[];
}> = [
  { key: 'holdings', label: 'Positions you hold', store: dbHoldings },
  { key: 'liabilities', label: 'Debts owed on your connected wallets', store: dbLiabilities },
  { key: 'wallets', label: 'Watch-only wallet addresses you added', store: dbWallets },
  { key: 'nftCollections', label: 'NFT collections found on your wallets', store: dbWalletNfts },
  { key: 'dailyHistory', label: 'Daily net worth history', store: dbSnapshots },
  {
    key: 'flareHistory',
    label: 'Daily Flare staking and FXRP history',
    store: dbFlareSnapshots,
  },
  {
    key: 'exchangeConnections',
    label: 'Exchange accounts you connected',
    store: dbExchanges,
    /**
     * The one place in this app where an export must *not* be complete.
     *
     * `credentials` is a sealed API key. Including it would write a live
     * credential — recoverable by anyone holding the environment's encryption
     * key — into a file that lands in the user's downloads folder, their email,
     * and their cloud backup. `credentialFingerprint` is a keyed hash of the key
     * id, of no use to the user and no reason to publish.
     *
     * This does not undermine the "export and deletion agree" rule the rest of
     * this file is built on: the row is still listed, still counted, and still
     * deleted. Two fields are withheld, and the readme says so — which is a
     * different thing from an export that quietly forgets a collection exists.
     * GDPR Art. 15 covers personal data; an encrypted secret whose disclosure
     * endangers the subject is exactly what the "rights of others / security"
     * carve-outs exist for. The user's own copy of the key is with the exchange.
     *
     * **Adding a field to `dbExchanges` means adding it here too, or it will
     * not be exported.** That is the intended direction to fail in.
     */
    exportFields: [
      '_id',
      'userId',
      'exchange',
      'label',
      'keyHint',
      'status',
      'lastSyncedAt',
      'lastSyncError',
      'skippedAssets',
      'createdAt',
    ],
    redact: ['credentials', 'credentialFingerprint'],
  },
  {
    key: 'twoFactor',
    label: 'Two-factor authentication setup',
    store: dbTwoFactor,
    /**
     * Same reasoning as the exchange credentials, and if anything more clear
     * cut. A TOTP secret in a downloadable file is a **permanent** second
     * factor for whoever else reads that file — it does not expire, and unlike
     * an exchange key the user cannot revoke it from somewhere else. The
     * recovery-code hashes are no better: ten bcrypt digests handed to an
     * attacker are ten offline targets, and each one is a full bypass.
     *
     * What is left is exactly what the user might reasonably want to know:
     * that 2FA is on, and since when.
     */
    exportFields: ['_id', 'userId', 'status', 'createdAt', 'confirmedAt'],
    redact: ['secret', 'recoveryCodes', 'lastUsedStep'],
  },
  {
    key: 'twoFactorSessions',
    label: 'Sessions that have passed two-factor verification',
    store: dbTwoFactorSessions,
    // The token hash is a lookup key for a live session, not information about
    // the user. Publishing it tells them nothing and widens the blast radius of
    // a leaked export file.
    exportFields: ['_id', 'userId', 'verifiedAt', 'expiresAt'],
    redact: ['tokenHash'],
  },
];

/* ----------------------------------------------------------------- export --- */

export type DataExport = {
  /** Bumped if the shape changes, so an old file is still interpretable. */
  formatVersion: number;
  exportedAt: string;
  account: {
    id: string;
    handle: string;
    emails: string[];
    createdAt: string | null;
  };
  /** Plain-language notes shipped inside the file, for whoever opens it. */
  readme: string[];
  data: Record<string, unknown[]>;
  counts: Record<string, number>;
};

/**
 * Everything we hold about one user, as a single JSON document.
 *
 * Exports the **stored** rows rather than the computed dashboard view. A
 * portability export should be the raw record — live prices, gains and
 * allocation percentages are all derived at read time from third-party feeds,
 * so freezing them into an export would ship numbers that were never stored and
 * are stale the moment the file is written. Quantities and cost basis are what
 * the user actually entered, and those are what another tool can import.
 *
 * `_id` is preserved: it is the only stable join key between the collections
 * (a holding's `walletId` points at a wallet's `_id`), so stripping it would
 * make the export internally unreadable.
 */
export async function buildDataExport(owner: Owner): Promise<DataExport> {
  const user = await dbUsers.findOne({ _id: owner.userId });

  const data: Record<string, unknown[]> = {};
  const counts: Record<string, number> = {};

  for (const { key, store, exportFields, redact } of OWNED_STORES) {
    // Scoped by `owner.filter` like every other read in the app. An export is
    // the one place where a missing filter would hand over the whole platform.
    const rows = await store.fetch(owner.filter, { limit: 100_000 });
    data[key] = rows.map((row) => serializeRow(row, { exportFields, redact }));
    counts[key] = rows.length;
  }

  return {
    formatVersion: 1,
    exportedAt: new Date().toISOString(),
    account: {
      id: owner.userId.toString(),
      handle: user?.handle ?? '',
      emails: (user?.emails ?? []).map((e: { address: string }) => e.address),
      createdAt: toIso(user?.createdAt),
    },
    readme: [
      'This is a complete copy of the data hawkfolio stores for your account.',
      'Prices, gains and allocation are not included: they are calculated fresh from live market feeds every time you open the app and are never stored. Quantities and cost basis — what you actually entered — are all here.',
      'The "_id" values are internal identifiers. They are kept because they link the files together: a holding\'s "walletId" matches the "_id" of the wallet it came from.',
      'Wallet addresses are watch-only. hawkfolio never held a key, seed phrase or anything else that could move funds.',
      'Exchange API keys are deliberately left out of this file. They are stored encrypted and are the one thing here that could be used against you if the file were ever seen by someone else — your own copy is in the exchange\'s own settings. The connection itself is listed so you can see what was linked.',
    ],
    data,
    counts,
  };
}

/** ObjectIds and Dates are not JSON. Convert them rather than let them stringify oddly. */
function serializeRow(
  row: Record<string, unknown>,
  { exportFields, redact }: { exportFields?: string[]; redact?: string[] } = {}
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    // Replaced with a marker rather than dropped, so the file shows that
    // something was withheld instead of looking like the field never existed.
    if (redact?.includes(key)) {
      out[key] = '[withheld — encrypted credential, not included in exports]';
      continue;
    }
    // Fail closed: on a store with an allowlist, anything unlisted is a field
    // nobody has reviewed for export yet, so it does not go in the file.
    if (exportFields && !exportFields.includes(key)) continue;

    if (value instanceof ObjectId) out[key] = value.toString();
    else if (value instanceof Date) out[key] = value.toISOString();
    else out[key] = value;
  }
  return out;
}

function toIso(value: unknown): string | null {
  return value instanceof Date ? value.toISOString() : null;
}

/* --------------------------------------------------------------- deletion --- */

export type DeletionReceipt = {
  deletedAt: string;
  /** Rows removed per collection — the evidence the erasure actually happened. */
  removed: Record<string, number>;
};

/**
 * Confirms the person pressing the button is the account holder, not whoever
 * happens to be holding the session.
 *
 * Re-authentication matters specifically here: this action is irreversible and
 * destroys financial records. A borrowed laptop, a stolen session cookie or a
 * CSRF-shaped mistake should not be enough. Typing your own email address —
 * the usual pattern — proves only that you can read the screen.
 *
 * Compares with `bcrypt` against `authMethods.password.hash`, which is the
 * same library and the same stored hash the framework's own login uses. No
 * hashing is reimplemented here; nothing about the password is logged.
 */
async function verifyPassword(owner: Owner, password: string): Promise<void> {
  const user = await dbUsers.findOne({ _id: owner.userId });
  const hash = (user as { authMethods?: { password?: { hash?: string } } } | null)
    ?.authMethods?.password?.hash;

  if (!hash) {
    /**
     * No password on the account — it was created through a social provider.
     * Refuse rather than wave the deletion through: there is no second factor
     * to check, so the honest answer is that this path cannot verify identity
     * yet. (Only password auth is enabled today, so this is defensive.)
     */
    throw new AuthError(
      `This account has no password set, so deletion cannot be confirmed here. Please contact ${CONTACT_EMAIL}.`
    );
  }

  const matches = await bcrypt.compare(password, hash);
  if (!matches) {
    throw new AuthError('That password is not correct');
  }
}

/**
 * Erases the user's data, then the user.
 *
 * **Order is deliberate: app data first, account last.** If a delete fails
 * partway, the account still exists and the user can retry — a recoverable
 * state. Reversed, a failure would leave rows owned by an account that can no
 * longer sign in to remove them: invisible to everyone (the `Owner` type makes
 * unscoped reads a compile error) but undeniably still stored, which is
 * precisely what erasure is supposed to prevent.
 *
 * `deleteUser` from the framework tombstones the user document rather than
 * dropping it — it clears `emails` and `authMethods`, randomises the handle to
 * `deleted-<id>-<uuid>`, sets `status: 'deleted'`, and deletes the sessions and
 * pending email tokens. That is the right behaviour and worth stating plainly:
 * the row survives, but it holds no personal data and cannot be logged into,
 * and the email address is released so the person can sign up again later.
 */
export async function deleteAccount(owner: Owner, password: string): Promise<DeletionReceipt> {
  await verifyPassword(owner, password);

  const removed: Record<string, number> = {};
  for (const { key, store } of OWNED_STORES) {
    const { deletedCount } = await store.deleteMany(owner.filter);
    removed[key] = deletedCount ?? 0;
  }

  await deleteUser(owner.userId);

  /**
   * Logged without the email address, which `deleteUser` has just erased —
   * writing it here would quietly re-create the identifier we were asked to
   * destroy, in a log with a different retention policy. The opaque id is
   * enough to reconcile an "did my deletion run?" support question.
   */
  console.log(
    `[account] deleted ${owner.userId.toString()} — ${JSON.stringify(removed)}`
  );

  return { deletedAt: new Date().toISOString(), removed };
}
