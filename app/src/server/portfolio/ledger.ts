/**
 * Reading and editing the transaction ledger.
 *
 * Chain-agnostic on purpose. `flareLedger.ts` knows how to turn Flare's
 * explorer output into rows; this file knows nothing about any chain and only
 * deals in the stored shape. When XRPL ingestion lands it plugs in beside
 * Flare with no change here.
 *
 * ## Filtering happens in the database
 *
 * Thousands of rows for one account on one chain are normal. Every
 * filter the page offers is a Mongo predicate rather than a `.filter()` on a
 * fetched array, because the alternative degrades quietly: it works in
 * development and falls over for the first user with real history.
 *
 * ## The user's edits win
 *
 * `kindOverride` and `userLabel` are applied on read, not baked into the
 * stored classification, so a re-ingest can improve our guess without ever
 * overwriting a correction. The consequence to keep in mind: **filtering by
 * kind has to consider both fields**, since an entry the user reclassified as
 * a swap must appear under "Swap" and not under whatever we originally called
 * it. See `kindPredicate`.
 */

import { ObjectId } from 'modelence/server';
import {
  LEDGER_CHAIN_IDS,
  LEDGER_KINDS,
  type LedgerEntry,
  type LedgerKind,
  type LedgerPage,
} from '@/shared/ledger';
import { dbLedgerEntries, dbWallets } from './db';
import type { Owner } from './owner';

/**
 * Chains with an ingester today.
 *
 * Derived from `LEDGER_CHAIN_META` rather than written out again, so the server
 * and the pages cannot disagree about which chains have history. See the note on
 * that constant for what happened when they did.
 */
export const LEDGER_CHAINS = LEDGER_CHAIN_IDS;

export interface LedgerQuery {
  chain: string | null;
  walletId: string | null;
  kind: LedgerKind | null;
  search: string | null;
  from: string | null;
  to: string | null;
  limit: number;
  offset: number;
}

/**
 * Match an entry's *effective* kind — the user's override if they set one,
 * otherwise ours.
 *
 * Expressed as an `$or` rather than a computed field because Mongo cannot
 * index an expression: this form uses the `(userId, chain, kind, timestamp)`
 * index for the common branch, and overrides are rare enough that the second
 * branch scanning is fine.
 */
function kindPredicate(kind: LedgerKind) {
  return {
    $or: [
      { kindOverride: kind },
      { kind, kindOverride: { $in: [null, undefined] } },
    ],
  };
}

/**
 * Escape a user string before it reaches a `$regex`.
 *
 * Without this, a search for `(` is a syntax error and a search for `.*` scans
 * the collection — a denial of service handed to the client. Anchoring is
 * deliberately absent: substring search is what the box promises.
 */
function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildFilter(owner: Owner, query: LedgerQuery): Record<string, unknown> {
  const clauses: Record<string, unknown>[] = [{ ...owner.filter }];

  if (query.chain) clauses.push({ chain: query.chain });
  if (query.walletId) clauses.push({ walletId: query.walletId });
  if (query.kind) clauses.push(kindPredicate(query.kind));

  if (query.from || query.to) {
    const range: Record<string, Date> = {};
    if (query.from) range.$gte = new Date(query.from);
    if (query.to) {
      // The picker gives a date, and the user means the whole of that day.
      const end = new Date(query.to);
      end.setUTCHours(23, 59, 59, 999);
      range.$lte = end;
    }
    clauses.push({ timestamp: range });
  }

  if (query.search) {
    const pattern = escapeRegex(query.search.trim());
    if (pattern) {
      clauses.push({
        $or: [
          { autoLabel: { $regex: pattern, $options: 'i' } },
          { userLabel: { $regex: pattern, $options: 'i' } },
          { protocol: { $regex: pattern, $options: 'i' } },
          { txHash: { $regex: pattern, $options: 'i' } },
          { 'assets.symbol': { $regex: pattern, $options: 'i' } },
          /*
           * `methodId` holds a 4-byte selector on Flare and the transaction
           * type on XRPL — `AMMDeposit`, `TrustSet`, `EscrowCreate`. The XRPL
           * half is the reason this is here: the transaction type is the most
           * natural thing to search an XRPL history by, and a probe run found
           * "AMMDeposit" returning nothing while 70 such rows sat in the store.
           */
          { methodId: { $regex: pattern, $options: 'i' } },
          // The other side of the transaction, so pasting an address finds
          // everything that came from or went to it.
          { counterparty: { $regex: pattern, $options: 'i' } },
        ],
      });
    }
  }

  return clauses.length === 1 ? clauses[0] : { $and: clauses };
}

/**
 * One page of ledger entries, plus the counts the filter menu needs.
 *
 * The counts are computed over the filtered set *excluding* the kind filter —
 * otherwise selecting "Swap" would show `Swap 12` and zero for everything
 * else, and the menu would stop being a way to navigate.
 */
export async function readLedger(
  owner: Owner,
  query: LedgerQuery
): Promise<LedgerPage> {
  const filter = buildFilter(owner, query);
  const countFilter = buildFilter(owner, { ...query, kind: null });

  const [rows, total, counts, wallets] = await Promise.all([
    dbLedgerEntries.fetch(filter, {
      sort: { timestamp: -1 },
      limit: query.limit,
      skip: query.offset,
    }),
    dbLedgerEntries.countDocuments(filter),
    dbLedgerEntries
      .aggregate([
        { $match: countFilter },
        {
          $group: {
            _id: { $ifNull: ['$kindOverride', '$kind'] },
            n: { $sum: 1 },
          },
        },
      ])
      .toArray(),
    dbWallets.fetch({ ...owner.filter }, { limit: 50 }),
  ]);

  const labels = new Map(wallets.map((w) => [String(w._id), w.label]));

  const countsByKind: Record<string, number> = {};
  for (const row of counts as unknown as { _id: string; n: number }[]) {
    if (row._id) countsByKind[row._id] = row.n;
  }

  /**
   * Freshness is the newest ingest across the ledger, not the newest
   * transaction — the two differ, and the one the user needs to see is "when
   * did we last look", so a quiet explorer failure is visible as staleness.
   */
  const newest = await dbLedgerEntries.fetch(
    { ...owner.filter },
    { sort: { ingestedAt: -1 }, limit: 1 }
  );

  /** Wallets on an ingestable chain that have produced no rows yet. */
  const ingestable = wallets.filter((w) =>
    (LEDGER_CHAINS as readonly string[]).includes(w.chain)
  );
  const walletGroups = (await dbLedgerEntries
    .aggregate([{ $match: { ...owner.filter } }, { $group: { _id: '$walletId' } }])
    .toArray()) as unknown as { _id: string }[];
  const withRows = new Set(walletGroups.map((r) => r._id));

  return {
    entries: rows.map((row) => toEntry(row, labels)),
    total,
    countsByKind,
    lastSyncedAt: newest[0]?.ingestedAt?.toISOString() ?? null,
    unsyncedWallets: ingestable.filter((w) => !withRows.has(String(w._id))).length,
  };
}

/**
 * Calendar years (UTC) that contain at least one ledger row, newest first.
 *
 * Its own query rather than a field on a page: the export page needs nothing
 * else, and the alternative — reading the claims page to borrow its `years` —
 * would load twenty thousand rows to populate a dropdown.
 */
export async function readLedgerYears(owner: Owner): Promise<number[]> {
  const rows = (await dbLedgerEntries
    .aggregate([
      { $match: { ...owner.filter } },
      { $group: { _id: { $year: '$timestamp' } } },
      { $sort: { _id: -1 } },
    ])
    .toArray()) as unknown as { _id: number }[];
  return rows.map((row) => row._id).filter(Boolean);
}

function toEntry(row: any, walletLabels: Map<string, string>): LedgerEntry {
  const kind: LedgerKind = row.kindOverride ?? row.kind;
  return {
    id: String(row._id),
    chain: row.chain,
    walletId: row.walletId,
    walletLabel: walletLabels.get(row.walletId) ?? 'Unknown wallet',
    address: row.address,
    txHash: row.txHash,
    blockNumber: row.blockNumber,
    timestamp: row.timestamp.toISOString(),
    kind,
    confidence: row.confidence,
    protocol: row.protocol ?? null,
    counterparty: row.counterparty ?? null,
    assets: (row.assets ?? []).map((a: any) => ({
      address: a.address,
      symbol: a.symbol ?? null,
      amount: a.amount,
      direction: a.direction,
      verified: Boolean(a.verified),
    })),
    fee: row.fee ?? 0,
    autoLabel: row.autoLabel,
    userLabel: row.userLabel ?? null,
    internalTransfer: Boolean(row.internalTransfer),
    edited: Boolean(row.userLabel || row.kindOverride || row.internalTransfer),
  };
}

/**
 * Apply a user's correction to one entry.
 *
 * Ownership is enforced by putting `owner.filter` in the *update predicate*
 * rather than by reading the row first and comparing: a check-then-write has a
 * window between the two, and more importantly it is easy to forget the
 * comparison. Here a row belonging to someone else simply matches nothing.
 */
export async function updateLedgerEntry(
  owner: Owner,
  entryId: string,
  patch: {
    userLabel?: string | null;
    kindOverride?: LedgerKind | null;
    internalTransfer?: boolean;
  }
): Promise<void> {
  const changes: Record<string, unknown> = {};

  if (patch.userLabel !== undefined) {
    const trimmed = patch.userLabel?.trim();
    // Empty means "revert to ours", which is a different intent from "label
    // this as an empty string" — and the only one a text box can express.
    changes.userLabel = trimmed ? trimmed.slice(0, 120) : null;
  }
  if (patch.kindOverride !== undefined) {
    if (patch.kindOverride && !LEDGER_KINDS.includes(patch.kindOverride)) {
      throw new Error('Unknown transaction type');
    }
    changes.kindOverride = patch.kindOverride ?? null;
  }
  if (patch.internalTransfer !== undefined) {
    changes.internalTransfer = patch.internalTransfer;
  }

  if (Object.keys(changes).length === 0) return;

  await dbLedgerEntries.updateOne(
    { _id: new ObjectId(entryId), ...owner.filter },
    { $set: changes }
  );
}

/** Rows die with their wallet. Called from wallet deletion. */
export async function deleteLedgerForWallet(
  owner: Owner,
  walletId: string
): Promise<void> {
  await dbLedgerEntries.deleteMany({ ...owner.filter, walletId });
}
