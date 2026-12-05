/**
 * The claims and rewards view — reading income out of the ledger.
 *
 * No new ingestion happens here. Every row this file returns is already in
 * `ledgerEntries`, classified when the chain was read; what this adds is the
 * three things a reward needs before it can be used for anything: **a dollar
 * value at the moment of receipt, a clear line between automatic and manual
 * distributions, and an explicit account of what could not be valued.**
 *
 * ## Why the total is smaller than the row count suggests
 *
 * Of the income rows on a busy account, a share cannot contribute a
 * number, for three separate reasons that must not be blurred together:
 *
 * - **No amount.** Compound-style claims restake the reward inside the same
 *   call. No token transfer exists, so the chain records no quantity. The
 *   event is real and dated; its size is invisible.
 * - **No price.** rFLR and several Flare-native tokens are genuine but have no
 *   feed we trust. Amount shown, value blank.
 * - **Not a receipt.** A claim that burns rFLR to deliver WFLR is a conversion
 *   of income already counted, not new income. Counting it again would
 *   overstate the year.
 *
 * All three are surfaced as counts next to the total. A tax-prep tool whose
 * headline figure looks complete while quietly excluding rows is worse than
 * one that says "this covers 1,402 of 1,727 events, and here is why".
 *
 * ## Everything is computed from the user's *effective* classification
 *
 * If the user reclassified a row on the history page, that wins here too — the
 * same `$or` over `kindOverride` the ledger reader uses. Rows they marked as
 * internal transfers are excluded outright: moving your own tokens between
 * your own wallets is not income, and they are the only one who knows.
 */

import {
  type ClaimAsset,
  type ClaimAssetTotal,
  type ClaimGap,
  type ClaimMode,
  type ClaimRow,
  type ClaimSource,
  type ClaimsPage,
  type ClaimsSummary,
} from '@/shared/claims';
import { INCOME_KINDS, type LedgerKind } from '@/shared/ledger';
import { FMV_METHOD_NOTE, closeOn, loadDailyCloses, utcDay } from './dailyPrices';
import { dbLedgerEntries, dbWallets } from './db';
import { feedFor, shortAsset } from './ledgerAssets';
import type { Owner } from './owner';

/**
 * A hard ceiling on how many rows one request will pull into memory. Three
 * years of a heavy Flare account is ~1,700; 20,000 is roughly thirty years of
 * the same, and past that the answer is aggregation in the database rather
 * than a bigger number here.
 */
const MAX_ROWS = 20_000;

export interface ClaimsQuery {
  year: number | null;
  mode: ClaimMode | null;
  walletId: string | null;
  search: string | null;
  limit: number;
  offset: number;
}

/** Mirrors `escapeRegex` in `ledger.ts` — a raw `.*` from the client is a scan. */
function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Match the effective kind, so a user's override is what counts. */
function effectiveKindIn(kinds: readonly LedgerKind[]) {
  return {
    $or: [
      { kindOverride: { $in: kinds } },
      { kind: { $in: kinds }, kindOverride: { $in: [null, undefined] } },
    ],
  };
}

function baseFilter(owner: Owner): Record<string, unknown> {
  return {
    $and: [
      { ...owner.filter },
      effectiveKindIn(INCOME_KINDS),
      // The user's own money moving between their own wallets is not income.
      { internalTransfer: { $ne: true } },
    ],
  };
}

function buildFilter(owner: Owner, query: ClaimsQuery): Record<string, unknown> {
  const clauses: Record<string, unknown>[] = [baseFilter(owner)];

  if (query.mode) {
    clauses.push(effectiveKindIn([query.mode === 'automatic' ? 'reward_auto' : 'reward_claim']));
  }
  if (query.walletId) clauses.push({ walletId: query.walletId });

  if (query.year) {
    clauses.push({
      timestamp: {
        $gte: new Date(Date.UTC(query.year, 0, 1)),
        $lt: new Date(Date.UTC(query.year + 1, 0, 1)),
      },
    });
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
        ],
      });
    }
  }

  return { $and: clauses };
}

function priceAsset(
  raw: { address: string; symbol: string | null; amount: number; verified: boolean },
  chain: string,
  day: string,
  closes: Map<string, Map<string, number>>
): ClaimAsset {
  const feed = raw.verified ? feedFor(chain, raw.address) : null;
  const quote = closeOn(closes, feed, day);
  return {
    address: raw.address,
    symbol: raw.symbol,
    amount: raw.amount,
    priceUsd: quote?.price ?? null,
    valueUsd: quote ? quote.price * raw.amount : null,
    priceDate: quote?.date ?? null,
  };
}

/**
 * Why this row has no value. Order matters: "no amount" outranks the others
 * because when nothing moved there is nothing to price, and reporting it as a
 * pricing failure would send the user looking for a feed that would not help.
 */
function gapFor(received: ClaimAsset[], verifiedAll: boolean): ClaimGap | null {
  if (received.length === 0) return 'no_amount';
  if (!verifiedAll) return 'unverified';
  if (received.some((asset) => asset.valueUsd === null)) return 'no_price';
  return null;
}

function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/** The bucket a row's income is attributed to in the source breakdown. */
function sourceKey(row: ClaimRow): string {
  if (row.source) return row.source;
  if (row.counterparty) return `Unnamed contract ${shortAddress(row.counterparty)}`;
  return 'Unnamed source';
}

function toRow(
  doc: any,
  walletLabels: Map<string, string>,
  closes: Map<string, Map<string, number>>
): ClaimRow {
  const kind: LedgerKind = doc.kindOverride ?? doc.kind;
  const day = utcDay(doc.timestamp);
  const assets: any[] = doc.assets ?? [];

  const inbound = assets.filter((a) => a.direction === 'in');
  const outbound = assets.filter((a) => a.direction === 'out');

  const received = inbound.map((a) => priceAsset(a, doc.chain, day, closes));
  const given = outbound.map((a) => priceAsset(a, doc.chain, day, closes));

  const verifiedAll = inbound.every((a) => Boolean(a.verified));
  const gap = gapFor(received, verifiedAll);

  return {
    id: String(doc._id),
    chain: doc.chain,
    walletId: doc.walletId,
    walletLabel: walletLabels.get(doc.walletId) ?? 'Unknown wallet',
    timestamp: doc.timestamp.toISOString(),
    txHash: doc.txHash,
    mode: kind === 'reward_auto' ? 'automatic' : 'manual',
    source: doc.protocol ?? null,
    counterparty: doc.counterparty ?? null,
    label: doc.userLabel ?? doc.autoLabel,
    received,
    given,
    isConversion: received.length > 0 && given.length > 0,
    fmvUsd: gap ? null : received.reduce((sum, asset) => sum + (asset.valueUsd ?? 0), 0),
    gap,
    edited: Boolean(doc.userLabel || doc.kindOverride || doc.internalTransfer),
  };
}

function summarize(rows: ClaimRow[]): ClaimsSummary {
  const summary: ClaimsSummary = {
    totalUsd: 0,
    manualUsd: 0,
    automaticUsd: 0,
    manualCount: 0,
    automaticCount: 0,
    valuedCount: 0,
    missingAmount: 0,
    missingPrice: 0,
    conversions: 0,
    months: [],
    bySource: [],
    byAsset: [],
  };

  const months = new Map<string, ClaimMonthAcc>();
  const sources = new Map<string, ClaimSourceAcc>();
  const assets = new Map<string, ClaimAssetTotal>();

  for (const row of rows) {
    if (row.mode === 'automatic') summary.automaticCount++;
    else summary.manualCount++;

    /*
     * A conversion is counted and shown, but never added to income. The tokens
     * it delivers were already income when the reward it consumes was granted,
     * and adding both is the single easiest way to overstate a year's rewards.
     *
     * It is counted here and *only* here, ahead of the gap buckets, so that
     * the four outcome counts stay disjoint and add up to the row count. A row
     * that is both a conversion and unpriced would otherwise appear twice and
     * make the page's own arithmetic unverifiable.
     */
    if (row.isConversion) {
      summary.conversions++;
      continue;
    }

    if (row.gap === 'no_amount') summary.missingAmount++;
    if (row.gap === 'no_price' || row.gap === 'unverified') summary.missingPrice++;

    const counted = row.fmvUsd !== null;
    const usd = row.fmvUsd ?? 0;
    if (counted) {
      summary.valuedCount++;
      summary.totalUsd += usd;
      if (row.mode === 'automatic') summary.automaticUsd += usd;
      else summary.manualUsd += usd;
    }

    const month = row.timestamp.slice(0, 7);
    const monthAcc = months.get(month) ?? { usd: 0, count: 0 };
    monthAcc.usd += usd;
    monthAcc.count++;
    months.set(month, monthAcc);

    const key = sourceKey(row);
    const sourceAcc = sources.get(key) ?? { usd: 0, count: 0, mode: row.mode as ClaimMode | null };
    sourceAcc.usd += usd;
    sourceAcc.count++;
    // A source that pays both ways loses its badge rather than claiming one.
    if (sourceAcc.mode !== row.mode) sourceAcc.mode = null;
    sources.set(key, sourceAcc);

    for (const asset of row.received) {
      // Chain-aware: an XRPL asset id is `currency.issuer`, and chopping the
      // middle out of one would hide both halves.
      const symbol = asset.symbol ?? shortAsset(row.chain, asset.address);
      const acc =
        assets.get(symbol) ?? { symbol, amount: 0, usd: 0, count: 0, priced: false, unvaluedAmount: 0 };
      acc.amount += asset.amount;
      acc.count++;
      /*
       * Dollars follow the *row's* verdict, not the asset's. A claim that
       * delivers WFLR alongside an unpriceable farm token contributes no value
       * at all — we will not state a partial figure as if it were the whole —
       * so the WFLR in it belongs in `unvaluedAmount`, not in `usd`. This is
       * what makes the asset breakdown sum back to `totalUsd` exactly.
       */
      if (counted) {
        acc.usd += asset.valueUsd ?? 0;
        acc.priced = true;
      } else {
        acc.unvaluedAmount += asset.amount;
      }
      assets.set(symbol, acc);
    }
  }

  summary.months = [...months.entries()]
    .map(([month, acc]) => ({ month, usd: acc.usd, count: acc.count }))
    .sort((a, b) => a.month.localeCompare(b.month));

  summary.bySource = [...sources.entries()]
    .map(([source, acc]): ClaimSource => ({ source, usd: acc.usd, count: acc.count, mode: acc.mode }))
    .sort((a, b) => b.usd - a.usd || b.count - a.count);

  summary.byAsset = [...assets.values()].sort((a, b) => b.usd - a.usd || b.amount - a.amount);

  return summary;
}

interface ClaimMonthAcc {
  usd: number;
  count: number;
}
interface ClaimSourceAcc {
  usd: number;
  count: number;
  mode: ClaimMode | null;
}

/**
 * One page of claims, plus a summary computed over the **whole filtered set**.
 *
 * The summary deliberately does not follow pagination: a total that changed
 * when you clicked "next page" would be worse than useless. That is why rows
 * are loaded in full and sliced afterwards rather than being paged in the
 * database — with the `MAX_ROWS` ceiling as the backstop.
 */
export async function readClaims(owner: Owner, query: ClaimsQuery): Promise<ClaimsPage> {
  const filter = buildFilter(owner, query);

  const [docs, wallets, yearRows, newest] = await Promise.all([
    dbLedgerEntries.fetch(filter, { sort: { timestamp: -1 }, limit: MAX_ROWS }),
    dbWallets.fetch({ ...owner.filter }, { limit: 50 }),
    dbLedgerEntries
      .aggregate([
        { $match: baseFilter(owner) },
        { $group: { _id: { $year: '$timestamp' } } },
        { $sort: { _id: -1 } },
      ])
      .toArray(),
    dbLedgerEntries.fetch({ ...owner.filter }, { sort: { ingestedAt: -1 }, limit: 1 }),
  ]);

  /*
   * Which price series are needed is decided by the rows themselves, so a
   * chain or token added later starts being valued without touching this
   * function — and an account holding nothing priceable makes no requests.
   */
  const feeds = new Set<string>();
  for (const doc of docs) {
    for (const asset of doc.assets ?? []) {
      if (!asset.verified) continue;
      const feed = feedFor(doc.chain, asset.address);
      if (feed) feeds.add(feed);
    }
  }
  const closes = await loadDailyCloses(feeds);

  const labels = new Map(wallets.map((w) => [String(w._id), w.label]));
  const rows = docs.map((doc) => toRow(doc, labels, closes));

  return {
    rows: rows.slice(query.offset, query.offset + query.limit),
    summary: summarize(rows),
    total: rows.length,
    years: (yearRows as unknown as { _id: number }[]).map((r) => r._id).filter(Boolean),
    fmvNote: FMV_METHOD_NOTE,
    lastSyncedAt: newest[0]?.ingestedAt?.toISOString() ?? null,
  };
}
