/**
 * The cost-basis lot engine — replaying the ledger to work out what is held,
 * what it cost, and what a sale of it would realise.
 *
 * Nothing here reads a chain. It walks `ledgerEntries` in time order, oldest
 * first, and maintains a pool of open lots per asset. Every row either opens
 * lots, closes lots, moves basis from one asset to another, or is none of the
 * three. That is the whole model — the difficulty is entirely in deciding which
 * of the four a given DeFi event is.
 *
 * ## Lots are per taxpayer, not per wallet
 *
 * The obvious design is one lot pool per (wallet, asset). It is wrong for this
 * purpose: moving your own tokens between your own wallets is not a taxable
 * event, so a per-wallet model has to *transfer* lots on internal moves, which
 * means matching an outbound row in one wallet to an inbound row in another by
 * amount and time — guesswork that silently produces phantom disposals when it
 * misses. Basis belongs to the person, so the pool is per asset and the wallet
 * is recorded on the lot as *where it was acquired*. Internal transfers then
 * need no handling at all: they are skipped, and nothing about the holding
 * changes. Filtering by wallet filters by acquisition wallet, which is stated
 * on the page so it is not mistaken for a balance.
 *
 * ## The four treatments, and why each event gets the one it does
 *
 * **Acquire** — tokens arrive and a new lot opens. Rewards open lots at the
 * daily-close FMV of the day received, which is the same number reported as
 * income on `/claims`: income and basis are two uses of one measurement, and
 * computing them separately is how the two end up disagreeing. A `transfer_in`
 * from outside our view has no knowable purchase price, so its lot is valued at
 * the market on the day it arrived and flagged `basis_estimated` — an explicit
 * stand-in the user can correct, not a fact. What it is never given is a basis
 * of **zero**, which is a number that looks like data and overstates every
 * future gain by whatever was actually paid.
 *
 * **Dispose** — tokens leave and lots are consumed, oldest/newest/dearest first
 * depending on the method. Proceeds come from the FMV of what was received
 * where there is a counter-asset (a swap), or of what left where there is not
 * (a transfer out).
 *
 * **Carry** — the holding changes shape without changing hands. Wrapping FLR
 * into WFLR, staking into sFLR, converting rFLR into WFLR inside a claim: the
 * outbound lots are consumed and re-opened against the inbound asset with the
 * **same basis and the same acquisition date**. Preserving the date is the part
 * that matters and the part naive implementations get wrong — resetting it on
 * every wrap would restart the holding-period clock and turn long-term gains
 * into short-term ones.
 *
 * **Ignore** — the row moves no verified asset, or moves it without changing
 * ownership. Delegating to an FTSO provider, approving a spender, staking to a
 * validator where nothing is received back: all leave the user holding exactly
 * what they held before.
 *
 * ## Where this is honestly uncertain
 *
 * Whether adding to a liquidity pool disposes of the deposited tokens is not
 * settled, and neither is minting an FAsset. This engine treats every such
 * restructuring as a **carry** — the conservative reading, which realises no
 * gain on entry — and flags every affected lot `contested_treatment` with the
 * count surfaced on the page. That is a position, not an answer, and it is
 * labelled as one.
 *
 * A non-internal `transfer_out` is treated as a sale, because on-chain it is
 * indistinguishable from one. Those lots' disposals carry `assumed_disposal`,
 * and marking the row internal on `/history` removes the gain.
 *
 * ## Only verified tokens produce lots
 *
 * The same rule the rest of this app runs on. An unverified token's symbol is
 * chosen by whoever deployed it, and real wallet histories contain
 * airdropped counterfeits including a fake FXRP. Giving one a lot, a basis and
 * a place in a total would put an attacker's number into a tax figure.
 */

import {
  COMPUTED_BASIS_METHODS,
  type BasisAssetGroup,
  type BasisDisposal,
  type BasisFlag,
  type BasisFlagCount,
  type BasisLot,
  type BasisMethod,
  type BasisMethodResult,
  type BasisPage,
  type BasisSummary,
} from '@/shared/costBasis';
import type { LedgerKind } from '@/shared/ledger';
import { FMV_METHOD_NOTE, closeOn, latestClose, loadDailyCloses, utcDay } from './dailyPrices';
import { dbLedgerEntries, dbWallets } from './db';
import { FLARE_TOKENS } from './flareTokens';
import { feedFor, normalizeAssetId, symbolFor } from './ledgerAssets';
import { readSflrRate } from './flarePools';
import type { Owner } from './owner';
/*
 * The replay itself lives in `basisEngine.ts` — pure, dependency-free and
 * therefore testable. Everything left in this file is the part that reads the
 * world: ledger rows, daily closes, the sFLR rate, and the shaping of results
 * for the page.
 */
import {
  type BasisEvent,
  type EventAsset,
  type ReplayResult,
  type WorkingLot,
  replay,
  treatmentFor,
} from './basisEngine';

/**
 * Ceiling on the events one replay will read. The engine has to see the whole
 * history to get lots right — you cannot page a running balance — so this is a
 * memory guard, not a display limit. A heavy three-year Flare account is a few thousand
 * rows; 40,000 is decades of the same.
 */
const MAX_EVENTS = 40_000;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface CostBasisQuery {
  method: BasisMethod;
  walletId: string | null;
  symbol: string | null;
  search: string | null;
  term: 'long' | 'short' | null;
  limit: number;
  offset: number;
}


/* ----------------------------------------------------------------- pricing --- */

/**
 * sFLR is a share, not a token balance: one share is worth more than one FLR
 * and the gap widens as staking rewards accrue. Historical share rates are not
 * recorded anywhere we can read, so the live rate is applied at every date.
 * That is only acceptable because sFLR almost always enters a lot by *carry*
 * from staked FLR, which brings its own basis and never consults this — the
 * rate matters for current value, where it is correct, and for the rare direct
 * transfer in of sFLR, where the basis is flagged unknown anyway.
 */
function rateFor(chain: string, address: string, sflrRate: number): number {
  if (chain !== 'flare') return 1;
  return FLARE_TOKENS[address]?.rate === 'sflr' ? sflrRate : 1;
}


/* --------------------------------------------------------------- assembling --- */

function buildEvents(
  docs: any[],
  closes: Map<string, Map<string, number>>,
  sflrRate: number
): { events: BasisEvent[]; ignored: number } {
  const events: BasisEvent[] = [];
  let ignored = 0;

  for (const doc of docs) {
    const kind: LedgerKind = doc.kindOverride ?? doc.kind;
    const day = utcDay(doc.timestamp);
    const raw: any[] = doc.assets ?? [];

    const toAsset = (asset: any): EventAsset | null => {
      // Unverified tokens never become lots. See the file header.
      if (!asset.verified) return null;
      const address = normalizeAssetId(doc.chain, asset.address);
      if (!address) return null;
      const rate = rateFor(doc.chain, address, sflrRate);
      const quote = closeOn(closes, feedFor(doc.chain, address), day);
      return {
        key: `${doc.chain}:${address}`,
        chain: doc.chain,
        address,
        symbol: symbolFor(doc.chain, address, asset.symbol ?? null),
        amount: Number(asset.amount) || 0,
        priceUsd: quote ? quote.price * rate : null,
        priceDate: quote?.date ?? null,
      };
    };

    const received = raw
      .filter((asset) => asset.direction === 'in')
      .map(toAsset)
      .filter((asset): asset is EventAsset => asset !== null && asset.amount > 0);
    const given = raw
      .filter((asset) => asset.direction === 'out')
      .map(toAsset)
      .filter((asset): asset is EventAsset => asset !== null && asset.amount > 0);

    const { treatment, flags } = treatmentFor(kind, received.length > 0, given.length > 0);
    if (treatment === 'ignore') {
      ignored++;
      continue;
    }

    events.push({
      id: String(doc._id),
      chain: doc.chain,
      walletId: doc.walletId,
      txHash: doc.txHash,
      at: doc.timestamp,
      day,
      kind,
      label: doc.protocol ?? doc.userLabel ?? doc.autoLabel ?? kind,
      treatment,
      received,
      given,
      flags,
    });
  }

  return { events, ignored };
}

function methodResult(method: BasisMethod, run: ReplayResult | null): BasisMethodResult {
  if (!run) {
    return {
      method,
      realizedUsd: null,
      proceedsUsd: null,
      unmatchedProceedsUsd: null,
      costUsd: null,
      shortTermUsd: null,
      longTermUsd: null,
      disposalCount: 0,
      unmatchedCount: 0,
      available: false,
    };
  }

  let proceeds = 0;
  let cost = 0;
  let shortTerm = 0;
  let longTerm = 0;
  for (const entry of run.realized) {
    proceeds += entry.proceedsUsd;
    cost += entry.costUsd;
    const gain = entry.proceedsUsd - entry.costUsd;
    if (entry.longTerm) longTerm += gain;
    else shortTerm += gain;
  }

  return {
    method,
    realizedUsd: proceeds - cost,
    proceedsUsd: proceeds,
    unmatchedProceedsUsd: run.unmatchedProceedsUsd,
    costUsd: cost,
    shortTermUsd: shortTerm,
    longTermUsd: longTerm,
    disposalCount: run.disposals,
    unmatchedCount: run.unmatched,
    available: true,
  };
}

function toLot(
  lot: WorkingLot,
  walletLabels: Map<string, string>,
  closes: Map<string, Map<string, number>>,
  sflrRate: number,
  now: number
): BasisLot {
  const rate = rateFor(lot.chain, lot.address, sflrRate);
  const current = latestClose(closes, feedFor(lot.chain, lot.address));
  const currentPriceUsd = current ? current.price * rate : null;
  const currentValueUsd = currentPriceUsd === null ? null : currentPriceUsd * lot.quantity;
  const costUsd = lot.costPerUnit === null ? null : lot.costPerUnit * lot.quantity;
  const holdingDays = Math.max(0, Math.floor((now - lot.acquiredAt.getTime()) / DAY_MS));

  return {
    id: lot.id,
    chain: lot.chain,
    walletId: lot.walletId,
    walletLabel: walletLabels.get(lot.walletId) ?? 'Unknown wallet',
    symbol: lot.symbol,
    address: lot.address,
    acquiredAt: lot.acquiredAt.toISOString(),
    txHash: lot.txHash,
    origin: lot.origin,
    originLabel: lot.originLabel,
    originalQuantity: lot.originalQuantity,
    quantity: lot.quantity,
    costPerUnit: lot.costPerUnit,
    costUsd,
    priceDate: lot.priceDate,
    holdingDays,
    longTerm: holdingDays > 365,
    currentPriceUsd,
    currentValueUsd,
    unrealizedUsd:
      currentValueUsd === null || costUsd === null ? null : currentValueUsd - costUsd,
    flags: [...lot.flags],
    carriedFrom: lot.carriedFrom,
  };
}

/**
 * Open lots collapsed to one row per token.
 *
 * Exported because `/pnl` shows open positions too, and re-deriving them there
 * would mean two implementations of the "state no unrealised figure unless both
 * sides are known" rule below — the rule that stops an unpriced position from
 * reporting its whole market value as profit. One of the two would eventually
 * lose it.
 */
export function groupLots(lots: BasisLot[]): BasisAssetGroup[] {
  const groups = new Map<string, BasisAssetGroup>();

  for (const lot of lots) {
    const key = `${lot.chain}:${lot.address}`;
    const group =
      groups.get(key) ??
      ({
        symbol: lot.symbol,
        address: lot.address,
        chain: lot.chain,
        quantity: 0,
        costUsd: 0,
        quantityWithoutBasis: 0,
        currentPriceUsd: lot.currentPriceUsd,
        currentValueUsd: null,
        unrealizedUsd: null,
        lotCount: 0,
        firstAcquiredAt: lot.acquiredAt,
        longTermQuantity: 0,
      } satisfies BasisAssetGroup);

    group.quantity += lot.quantity;
    group.lotCount++;
    if (lot.costUsd === null) group.quantityWithoutBasis += lot.quantity;
    else group.costUsd += lot.costUsd;
    if (lot.currentValueUsd !== null) {
      group.currentValueUsd = (group.currentValueUsd ?? 0) + lot.currentValueUsd;
    }
    if (lot.longTerm) group.longTermQuantity += lot.quantity;
    if (lot.acquiredAt < group.firstAcquiredAt) group.firstAcquiredAt = lot.acquiredAt;

    groups.set(key, group);
  }

  for (const group of groups.values()) {
    /*
     * Unrealized gain is only stated when the whole position can be valued on
     * both sides. A group where half the lots have no basis would otherwise
     * report the unpriced half's entire market value as profit.
     */
    group.unrealizedUsd =
      group.currentValueUsd === null || group.quantityWithoutBasis > 1e-12
        ? null
        : group.currentValueUsd - group.costUsd;
  }

  return [...groups.values()].sort(
    (a, b) => (b.currentValueUsd ?? 0) - (a.currentValueUsd ?? 0) || b.quantity - a.quantity
  );
}

function countFlags(lots: BasisLot[]): BasisFlagCount[] {
  const counts = new Map<BasisFlag, number>();
  for (const lot of lots) {
    for (const flag of lot.flags) counts.set(flag, (counts.get(flag) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([flag, count]) => ({ flag, count }))
    .sort((a, b) => b.count - a.count);
}

/* ------------------------------------------------------------------ reading --- */

/**
 * Everything one replay of the ledger produces, before any filtering or
 * pagination.
 *
 * Shared by the page and the export rather than each loading its own copy: two
 * code paths that both read the ledger and both decide what a wrap means would
 * eventually disagree, and the export exists precisely so someone can act on
 * the numbers the page showed them.
 */
interface BasisContext {
  runs: Map<BasisMethod, ReplayResult>;
  closes: Map<string, Map<string, number>>;
  sflrRate: number;
  walletLabels: Map<string, string>;
  eventsRead: number;
  eventsIgnored: number;
  lastSyncedAt: string | null;
  now: number;
}

async function loadBasisContext(owner: Owner): Promise<BasisContext> {
  const [docs, wallets, newest, sflrRate] = await Promise.all([
    dbLedgerEntries.fetch({ ...owner.filter }, { sort: { timestamp: 1 }, limit: MAX_EVENTS }),
    dbWallets.fetch({ ...owner.filter }, { limit: 50 }),
    dbLedgerEntries.fetch({ ...owner.filter }, { sort: { ingestedAt: -1 }, limit: 1 }),
    readSflrRate(),
  ]);

  /*
   * Internal transfers are dropped before anything else. They move the user's
   * own tokens between the user's own wallets: no acquisition, no disposal, no
   * change of basis. Because lots are pooled per taxpayer rather than per
   * wallet, skipping them needs no compensating bookkeeping.
   */
  const relevant = docs.filter((doc) => doc.internalTransfer !== true);

  const feeds = new Set<string>();
  for (const doc of relevant) {
    for (const asset of doc.assets ?? []) {
      if (!asset.verified) continue;
      const feed = feedFor(doc.chain, normalizeAssetId(doc.chain, asset.address));
      if (feed) feeds.add(feed);
    }
  }
  const closes = await loadDailyCloses(feeds);

  const { events, ignored } = buildEvents(relevant, closes, sflrRate ?? 1);

  const runs = new Map<BasisMethod, ReplayResult>();
  for (const method of COMPUTED_BASIS_METHODS) runs.set(method, replay(events, method));

  return {
    runs,
    closes,
    sflrRate: sflrRate ?? 1,
    walletLabels: new Map(wallets.map((wallet) => [String(wallet._id), wallet.label])),
    eventsRead: relevant.length,
    // Rows the treatment table skipped, plus the internal transfers dropped
    // above — from the reader's point of view both are "not a basis event".
    eventsIgnored: ignored + (docs.length - relevant.length),
    lastSyncedAt: newest[0]?.ingestedAt?.toISOString() ?? null,
    now: Date.now(),
  };
}

/** The method to use, falling back rather than throwing on `specific`. */
function activeMethod(method: BasisMethod): BasisMethod {
  return COMPUTED_BASIS_METHODS.includes(method) ? method : 'fifo';
}

function methodResults(context: BasisContext): BasisMethodResult[] {
  return [
    ...COMPUTED_BASIS_METHODS.map((method) => methodResult(method, context.runs.get(method) ?? null)),
    methodResult('specific', null),
  ];
}

/** Open lots under one method, valued and sorted by what they are worth now. */
function lotsFor(context: BasisContext, method: BasisMethod): BasisLot[] {
  const run = context.runs.get(activeMethod(method));
  if (!run) return [];
  return run.lots
    .map((lot) => toLot(lot, context.walletLabels, context.closes, context.sflrRate, context.now))
    .sort((a, b) => (b.currentValueUsd ?? 0) - (a.currentValueUsd ?? 0) || b.quantity - a.quantity);
}

/** Matched disposals under one method, oldest first — the order a return wants. */
function disposalsFor(context: BasisContext, method: BasisMethod): BasisDisposal[] {
  const active = activeMethod(method);
  const run = context.runs.get(active);
  if (!run) return [];
  return run.realized
    .map((entry) => ({
      method: active,
      chain: entry.chain,
      symbol: entry.symbol,
      address: entry.address,
      quantity: entry.quantity,
      disposedAt: entry.at.toISOString(),
      txHash: entry.txHash,
      kind: entry.kind,
      label: entry.label,
      acquiredAt: entry.acquiredAt.toISOString(),
      holdingDays: entry.holdingDays,
      longTerm: entry.longTerm,
      proceedsUsd: entry.proceedsUsd,
      costUsd: entry.costUsd,
      gainUsd: entry.proceedsUsd - entry.costUsd,
      flags: entry.flags,
    }))
    .sort((a, b) => a.disposedAt.localeCompare(b.disposedAt));
}

/**
 * Open lots under the chosen method, plus what every method would have
 * realised.
 *
 * The whole ledger is replayed on every request. That is deliberate: the
 * alternative is storing computed lots, which then have to be invalidated
 * whenever the user reclassifies a single row on `/history` — and a stale lot
 * table that looks authoritative is the worst possible failure here. Three
 * replays over a few thousand events costs milliseconds.
 */
export async function readCostBasis(owner: Owner, query: CostBasisQuery): Promise<BasisPage> {
  const context = await loadBasisContext(owner);
  const active = activeMethod(query.method);
  const allLots = lotsFor(context, active);
  const groups = groupLots(allLots);

  const needle = query.search?.trim().toLowerCase() ?? '';
  const filtered = allLots.filter((lot) => {
    if (query.walletId && lot.walletId !== query.walletId) return false;
    if (query.symbol && lot.symbol !== query.symbol) return false;
    if (query.term === 'long' && !lot.longTerm) return false;
    if (query.term === 'short' && lot.longTerm) return false;
    if (needle) {
      const haystack = `${lot.symbol} ${lot.walletLabel} ${lot.originLabel} ${lot.origin}`.toLowerCase();
      if (!haystack.includes(needle)) return false;
    }
    return true;
  });

  const summary: BasisSummary = {
    totalCostUsd: filtered.reduce((sum, lot) => sum + (lot.costUsd ?? 0), 0),
    totalValueUsd: filtered.reduce((sum, lot) => sum + (lot.currentValueUsd ?? 0), 0),
    unrealizedUsd: 0,
    lotCount: filtered.length,
    assetCount: new Set(filtered.map((lot) => `${lot.chain}:${lot.address}`)).size,
    lotsWithoutBasis: filtered.filter((lot) => lot.costUsd === null).length,
    lotsWithoutPrice: filtered.filter((lot) => lot.currentValueUsd === null).length,
    methods: methodResults(context),
    flags: countFlags(filtered),
    eventsRead: context.eventsRead,
    eventsIgnored: context.eventsIgnored,
  };
  /*
   * Unrealized is summed only over lots complete on both sides, for the same
   * reason as the per-group figure: a lot with a market value and no basis
   * contributes its whole value as fictional profit otherwise.
   */
  summary.unrealizedUsd = filtered.reduce(
    (sum, lot) => sum + (lot.unrealizedUsd ?? 0),
    0
  );

  return {
    method: active,
    lots: filtered.slice(query.offset, query.offset + query.limit),
    groups,
    summary,
    total: filtered.length,
    symbols: [...new Set(allLots.map((lot) => lot.symbol))].sort(),
    fmvNote: FMV_METHOD_NOTE,
    lastSyncedAt: context.lastSyncedAt,
  };
}

/**
 * One unfiltered, unpaginated replay — what the export writes out.
 *
 * The page returns a slice because a browser cannot usefully render 504 rows at
 * once; an export must return every row or it is worse than nothing, so this
 * deliberately has no `limit`. `MAX_EVENTS` still bounds the read.
 */
export interface BasisReplayResult {
  method: BasisMethod;
  lots: BasisLot[];
  disposals: BasisDisposal[];
  methods: BasisMethodResult[];
  eventsRead: number;
  eventsIgnored: number;
  lastSyncedAt: string | null;
}

export async function readBasisReplay(owner: Owner, method: BasisMethod): Promise<BasisReplayResult> {
  const context = await loadBasisContext(owner);
  const active = activeMethod(method);
  return {
    method: active,
    lots: lotsFor(context, active),
    disposals: disposalsFor(context, active),
    methods: methodResults(context),
    eventsRead: context.eventsRead,
    eventsIgnored: context.eventsIgnored,
    lastSyncedAt: context.lastSyncedAt,
  };
}
