/**
 * Building the export files.
 *
 * Nothing here computes anything. Every figure is read back from the same three
 * readers the pages use — `readLedger`, `readClaims`, `readBasisReplay` — for
 * the reason the basis engine was refactored to make that possible: an export
 * whose numbers differ from the screen the user was looking at is a bug they
 * cannot see until an accountant asks about it. This module's whole job is
 * serialisation, and the interesting decisions are all about how a spreadsheet
 * will misread things.
 *
 * ## Why CSV needs this much care
 *
 * **Unknown must not become zero.** A `null` is written as an empty cell, never
 * `0`. This is the single most important rule in the file: an empty cost basis
 * says "we don't know what you paid", a zero says "you paid nothing", and the
 * second one overstates a gain by the entire purchase price. Every number that
 * can be absent flows through `round()`, which passes `null` straight to blank.
 *
 * **Exponential notation is not data.** `1e-7` in a CSV cell is read as text by
 * some importers and as `1` by at least one spreadsheet's paste handler. Small
 * token amounts hit this constantly, so numbers are written in plain decimal.
 *
 * **The formula-injection guard applies to text only.** A cell beginning `=`,
 * `+`, `-`, `@`, tab or CR is executed as a formula by Excel and Sheets, which
 * makes a token symbol an attack surface — and a busy wallet can hold
 * airdropped tokens whose names are attacker-controlled strings. The guard
 * prefixes an apostrophe. Applying it to numbers as well would turn every
 * negative dollar figure into the text `'-12.34`, so it is keyed on the *type*
 * of the value: numbers are emitted by `plain()` and never touched.
 *
 * **A BOM, because of one token.** This account holds `USD₮0`. Excel on Windows
 * reads a CSV without a byte-order mark as the system code page and renders
 * that as mojibake, which then looks like a data-integrity problem in the
 * export rather than an encoding default. Three bytes avoid the whole
 * conversation. Parsers that predate it are rarer than Excel users.
 *
 * **CRLF, per RFC 4180.** Cheap, and the one thing every importer agrees on.
 *
 * ## Where the disclaimer goes
 *
 * Not in the CSV. A comment row above the header breaks every importer that
 * reads line one as the column names, which is all of them, so the warning
 * ships as `README.txt` in the same download set. That file also carries the
 * FMV method, the period, the basis method and an explanation of what a blank
 * cell means — the things someone opening the folder six months later needs.
 */

import { BASIS_METHOD_LABELS, type BasisMethod } from '@/shared/costBasis';
import { LEDGER_DISCLAIMER, LEDGER_KIND_LABELS, type LedgerKind } from '@/shared/ledger';
import {
  EXPORT_COLUMNS,
  EXPORT_DATASET_STEMS,
  EXPORT_DATED_DATASETS,
  exportReadme,
  type ExportDataset,
  type ExportFile,
  type ExportFormat,
  type ExportResult,
} from '@/shared/ledgerExport';
import { CLAIM_GAP_LABELS, CLAIM_MODE_LABELS, type ClaimRow } from '@/shared/claims';

import { readClaims } from './claims';
import { readBasisReplay } from './costBasis';
import { FMV_METHOD_NOTE } from './dailyPrices';
import { readLedger } from './ledger';
import type { Owner } from './owner';

/**
 * The ceiling on an export. Higher than the pages' own limits because a partial
 * export is worse than a slow one — but still bounded, because a request that
 * cannot complete produces no file at all.
 */
const MAX_ROWS = 50_000;

/** The native coin whose units a fee is denominated in. */
const NATIVE_FEE_ASSET: Record<string, string> = { flare: 'FLR' };

/* ------------------------------------------------------------------- CSV --- */

/** A cell. Numbers are formatted as numbers; strings are guarded as text. */
type Cell = string | number | null;

/**
 * Round for output, preserving `null`.
 *
 * Rounding happens here rather than in the CSV writer so each column can choose
 * its own precision: a dollar figure wants 2 places, a token amount wants
 * enough to represent a wei-scale dust balance, and a unit price for a token
 * trading at $0.006 wants more than either.
 */
function round(value: number | null | undefined, places: number): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const scaled = Number(value.toFixed(places));
  return Number.isFinite(scaled) ? scaled : null;
}

/**
 * Dollars at two places — except when that would write a real figure as `0`.
 *
 * Testing caught this on lots of a low-priced token, trading at well under a
 * cent: a genuine basis of $0.0004 rounds to `0.00`, and a zero basis is not a
 * rounding of a small basis — it is the assertion that nothing was paid, which
 * is the same falsehood as filling a blank with a zero. So a non-zero value that
 * would collapse to zero keeps going to more places until it survives.
 */
function usd(value: number | null | undefined): number | null {
  const cents = round(value, 2);
  if (cents === null || cents !== 0 || value === 0) return cents;
  return round(value, 6) || round(value, 12);
}

const amount = (value: number | null | undefined) => round(value, 12);
const unit = (value: number | null | undefined) => round(value, 12);

/** Plain decimal, never exponential. */
function plain(value: number): string {
  const text = String(value);
  if (!text.includes('e') && !text.includes('E')) return text;
  // `toFixed` caps at 100 places, which covers anything a token amount can be.
  return value.toFixed(20).replace(/0+$/, '').replace(/\.$/, '');
}

/** Quote and escape one cell. */
function cell(value: Cell): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    // Numbers never need quoting or guarding: no commas, no quotes, no leading
    // operator that a spreadsheet would treat as a formula.
    return plain(value);
  }

  let text = value;
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function toCsv(columns: readonly string[], rows: Cell[][]): string {
  const lines = [columns.join(','), ...rows.map((row) => row.map(cell).join(','))];
  // The BOM is part of the payload, not the encoding: it has to be in the
  // string so it survives being handed to a Blob on the client.
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/** `yes`/`no` rather than `true`/`false`: the column is read by a person. */
const yesNo = (value: boolean) => (value ? 'yes' : 'no');

const utcYear = (iso: string) => Number(iso.slice(0, 4));

function kindLabel(kind: string): string {
  return LEDGER_KIND_LABELS[kind as LedgerKind] ?? kind;
}

/* -------------------------------------------------------------- datasets --- */

interface Window {
  from: string | null;
  to: string | null;
  year: number | null;
}

function windowFor(year: number | null): Window {
  if (year === null) return { from: null, to: null, year: null };
  return { from: `${year}-01-01`, to: `${year}-12-31`, year };
}

/**
 * Rows plus the freshness stamp the reader happened to know.
 *
 * Every reader reports the newest chain sync independently, and the README has
 * to state one. Threading it out of whichever reader ran means an export of
 * transactions alone still says how current it is, instead of "never".
 */
interface Dated {
  rows: Cell[][];
  lastSyncedAt: string | null;
}

async function transactionRows(owner: Owner, window: Window): Promise<Dated> {
  const page = await readLedger(owner, {
    chain: null,
    walletId: null,
    kind: null,
    search: null,
    from: window.from,
    to: window.to,
    limit: MAX_ROWS,
    offset: 0,
  });

  const rows: Cell[][] = [];
  for (const entry of page.entries) {
    const base = [
      entry.timestamp,
      entry.chain,
      entry.txHash,
      entry.blockNumber,
      entry.walletLabel,
      entry.address,
      entry.kind,
      kindLabel(entry.kind),
      entry.protocol,
      entry.counterparty,
      entry.userLabel ?? entry.autoLabel,
      entry.userLabel ? 'user' : 'auto',
    ];
    const tail = (first: boolean) => [
      /*
       * The fee sits on the first leg only. Repeating it on every leg of a swap
       * would make the column sum to twice the gas actually paid, and someone
       * will sum that column.
       */
      first ? amount(entry.fee) : null,
      first ? (NATIVE_FEE_ASSET[entry.chain] ?? null) : null,
      yesNo(entry.internalTransfer),
      entry.confidence,
      yesNo(entry.edited),
    ];

    if (entry.assets.length === 0) {
      // Approvals and other no-movement rows still belong in the history: the
      // absence of a transfer is part of the record, and the fee was real.
      rows.push([...base, null, null, null, null, null, ...tail(true)]);
      continue;
    }

    entry.assets.forEach((asset, index) => {
      rows.push([
        ...base,
        asset.direction,
        asset.symbol,
        asset.address,
        amount(asset.amount),
        yesNo(asset.verified),
        ...tail(index === 0),
      ]);
    });
  }
  return { rows, lastSyncedAt: page.lastSyncedAt };
}

async function loadClaims(
  owner: Owner,
  window: Window
): Promise<{ rows: ClaimRow[]; lastSyncedAt: string | null }> {
  const page = await readClaims(owner, {
    year: window.year,
    mode: null,
    walletId: null,
    search: null,
    limit: MAX_ROWS,
    offset: 0,
  });
  return {
    // The page shows newest first; a file wants oldest first, which is the order
    // every importer and every human reading a year of history expects.
    rows: [...page.rows].sort((a, b) => a.timestamp.localeCompare(b.timestamp)),
    lastSyncedAt: page.lastSyncedAt,
  };
}

const CONVERSION_REASON =
  'converted from a reward already counted as income when it was granted';

function claimRows(claims: ClaimRow[]): Cell[][] {
  const rows: Cell[][] = [];
  for (const claim of claims) {
    const base = [
      claim.timestamp,
      claim.chain,
      claim.txHash,
      claim.walletLabel,
      claim.source,
      CLAIM_MODE_LABELS[claim.mode],
      claim.label,
    ];
    const gap = claim.gap ? CLAIM_GAP_LABELS[claim.gap] : null;

    if (claim.received.length === 0) {
      /*
       * A reward that restaked inside the claim moves no tokens. The event is
       * real and dated; only its size is invisible. Dropping it would make the
       * file disagree with the page, which reports 254 of these.
       */
      rows.push([...base, null, null, null, null, null, null, null, 'no', null, gap, yesNo(claim.edited)]);
      continue;
    }

    for (const asset of claim.received) {
      /*
       * The verdict is the *row's*, not the leg's — the partial-pricing trap.
       *
       * A claim delivering one priced token and one unpriced token gets no
       * row-level value on the claims page, because stating the priced half as
       * the row's income would understate it by the other half. Testing caught
       * this file counting that half anyway, which put the export above
       * the page it is supposed to be a copy of. The leg's own value is still
       * written — it is a real measurement — but it is marked as not counted, and
       * the income summary follows the same verdict.
       */
      const counted = !claim.isConversion && claim.fmvUsd !== null;
      rows.push([
        ...base,
        asset.symbol,
        asset.address,
        amount(asset.amount),
        unit(asset.priceUsd),
        asset.priceDate,
        usd(asset.valueUsd),
        // The FMV at receipt *is* the basis of what was received — one
        // measurement, two uses. A conversion is the exception: its basis
        // carries from the token that was burned, so stating one here would
        // double-count it.
        claim.isConversion ? null : usd(asset.valueUsd),
        yesNo(counted),
        claim.isConversion
          ? CONVERSION_REASON
          : counted
            ? null
            : asset.valueUsd === null
              ? gap
              : // This leg was priced and still is not income, because another
                // leg of the same claim was not. Said explicitly, or a row with
                // a value and a "no" reads as a mistake.
                gap
                ? `${gap} elsewhere in this claim`
                : null,
        asset.valueUsd === null ? gap : null,
        yesNo(claim.edited),
      ]);
    }
  }
  return rows;
}

interface IncomeKey {
  year: number;
  symbol: string;
  mode: string;
  events: Set<string>;
  amount: number;
  usd: number;
  unvalued: number;
}

function incomeSummaryRows(claims: ClaimRow[]): Cell[][] {
  const groups = new Map<string, IncomeKey>();
  for (const claim of claims) {
    if (claim.isConversion) continue;
    /*
     * The row's verdict, not the leg's.
     *
     * A claim that delivers one priced and one unpriced token has no honest
     * dollar figure at all, so the claims page holds the whole row out of its
     * total. If this summed the priced leg anyway it would total higher than
     * the page it summarises — testing found a gap — and a
     * user reconciling the two would have no way to find out which was right.
     */
    const counted = claim.fmvUsd !== null;
    for (const asset of claim.received) {
      const symbol = asset.symbol ?? asset.address;
      const key = `${utcYear(claim.timestamp)}|${symbol}|${claim.mode}`;
      const group =
        groups.get(key) ??
        {
          year: utcYear(claim.timestamp),
          symbol,
          mode: CLAIM_MODE_LABELS[claim.mode],
          events: new Set<string>(),
          amount: 0,
          usd: 0,
          unvalued: 0,
        };
      group.events.add(claim.id);
      group.amount += asset.amount;
      // Amounts and dollars are tracked separately on purpose: the difference
      // is how much could not be priced, and folding it away would leave a row
      // reading `10,000 rFLR · $0` with nothing to explain it.
      if (counted) group.usd += asset.valueUsd ?? 0;
      else group.unvalued += asset.amount;
      groups.set(key, group);
    }
  }

  return [...groups.values()]
    .sort((a, b) => a.year - b.year || a.symbol.localeCompare(b.symbol) || a.mode.localeCompare(b.mode))
    .map((group) => [
      group.year,
      group.symbol,
      group.mode,
      group.events.size,
      amount(group.amount),
      usd(group.usd),
      group.unvalued > 0 ? amount(group.unvalued) : null,
    ]);
}

/* ------------------------------------------------------------------ build --- */

/** What a caller asks for. */
export interface ExportQuery {
  datasets: ExportDataset[];
  format: ExportFormat;
  method: BasisMethod;
  year: number | null;
}

export async function buildExport(owner: Owner, query: ExportQuery): Promise<ExportResult> {
  const window = windowFor(query.year);
  const wanted = new Set(query.datasets);

  const needsClaims = wanted.has('claims') || wanted.has('income_summary');
  const needsBasis =
    wanted.has('lots') || wanted.has('disposals') || wanted.has('realized_summary');

  const [claimsResult, replay] = await Promise.all([
    needsClaims ? loadClaims(owner, window) : Promise.resolve(null),
    needsBasis ? readBasisReplay(owner, query.method) : Promise.resolve(null),
  ]);
  const claims = claimsResult?.rows ?? [];
  let lastSyncedAt = replay?.lastSyncedAt ?? claimsResult?.lastSyncedAt ?? null;

  /*
   * Lots and disposals come from one replay, not two. Beyond the wasted work,
   * two replays could in principle disagree — and "your open lots and your
   * closed lots were computed from different passes" is not a sentence anyone
   * wants to read in a tax context.
   */
  const method = replay?.method ?? query.method;
  const lots = replay?.lots ?? [];
  const disposals = (replay?.disposals ?? []).filter(
    (row) => window.year === null || utcYear(row.disposedAt) === window.year
  );

  const rowsFor = async (dataset: ExportDataset): Promise<Cell[][]> => {
    switch (dataset) {
      case 'transactions': {
        const result = await transactionRows(owner, window);
        lastSyncedAt = lastSyncedAt ?? result.lastSyncedAt;
        return result.rows;
      }
      case 'claims':
        return claimRows(claims);
      case 'income_summary':
        return incomeSummaryRows(claims);
      case 'lots':
        return lots.map((lot) => [
          lot.symbol,
          lot.address,
          lot.chain,
          amount(lot.quantity),
          lot.acquiredAt,
          lot.holdingDays,
          lot.longTerm ? 'long' : 'short',
          usd(lot.costUsd),
          unit(lot.costPerUnit),
          usd(lot.currentValueUsd),
          unit(lot.currentPriceUsd),
          usd(lot.unrealizedUsd),
          lot.origin,
          lot.originLabel,
          lot.txHash,
          lot.walletLabel,
          BASIS_METHOD_LABELS[method],
          lot.flags.join('; ') || null,
        ]);
      case 'disposals':
        return disposals.map((row) => [
          row.disposedAt,
          row.symbol,
          row.address,
          row.chain,
          amount(row.quantity),
          usd(row.proceedsUsd),
          usd(row.costUsd),
          usd(row.gainUsd),
          row.acquiredAt,
          row.holdingDays,
          row.longTerm ? 'long' : 'short',
          row.kind,
          row.label,
          row.txHash,
          BASIS_METHOD_LABELS[method],
          row.flags.join('; ') || null,
        ]);
      case 'realized_summary': {
        interface Bucket {
          year: number;
          symbol: string;
          term: string;
          count: number;
          quantity: number;
          proceeds: number;
          cost: number;
        }
        const groups = new Map<string, Bucket>();
        for (const row of disposals) {
          const term = row.longTerm ? 'long' : 'short';
          const year = utcYear(row.disposedAt);
          const key = `${year}|${row.symbol}|${term}`;
          const bucket =
            groups.get(key) ??
            { year, symbol: row.symbol, term, count: 0, quantity: 0, proceeds: 0, cost: 0 };
          bucket.count += 1;
          bucket.quantity += row.quantity;
          bucket.proceeds += row.proceedsUsd;
          bucket.cost += row.costUsd;
          groups.set(key, bucket);
        }
        return [...groups.values()]
          .sort(
            (a, b) => a.year - b.year || a.symbol.localeCompare(b.symbol) || a.term.localeCompare(b.term)
          )
          .map((bucket) => [
            bucket.year,
            bucket.symbol,
            bucket.term,
            bucket.count,
            amount(bucket.quantity),
            usd(bucket.proceeds),
            usd(bucket.cost),
            usd(bucket.proceeds - bucket.cost),
            BASIS_METHOD_LABELS[method],
          ]);
      }
    }
  };

  const suffix = window.year === null ? 'all-time' : String(window.year);
  const files: ExportFile[] = [];
  const jsonPayload: Record<string, unknown> = {};

  for (const dataset of query.datasets) {
    const columns = EXPORT_COLUMNS[dataset];
    const rows = await rowsFor(dataset);
    /*
     * A snapshot dataset keeps the plain stem: naming today's open lots
     * `cost-basis-lots-2024.csv` would tell whoever opens it next year that it
     * describes the end of 2024, which it does not.
     */
    const dated = EXPORT_DATED_DATASETS.includes(dataset);
    const stem = dated ? `${EXPORT_DATASET_STEMS[dataset]}-${suffix}` : EXPORT_DATASET_STEMS[dataset];

    if (query.format === 'csv') {
      files.push({
        name: `${stem}.csv`,
        mime: 'text/csv;charset=utf-8',
        content: toCsv(columns, rows),
        rowCount: rows.length,
        columns: [...columns],
      });
    } else {
      // JSON keys objects by column name so a consumer does not have to know
      // the column order, and keeps `null` as `null` — the one format where the
      // unknown-versus-zero distinction survives without explanation.
      jsonPayload[dataset] = rows.map((row) =>
        Object.fromEntries(columns.map((column, index) => [column, row[index] ?? null]))
      );
      files.push({
        name: `${stem}.json`,
        mime: 'application/json',
        content: '',
        rowCount: rows.length,
        columns: [...columns],
      });
    }
  }

  const meta = {
    generatedAt: new Date().toISOString(),
    disclaimer: LEDGER_DISCLAIMER,
    fmvNote: FMV_METHOD_NOTE,
    method: BASIS_METHOD_LABELS[method],
    year: window.year,
    lastSyncedAt,
  };

  if (query.format === 'json') {
    /*
     * One JSON file, not several. JSON's reason for existing here is that a
     * script consumes it, and a script wants the disclaimer, the method and
     * every dataset in one object it can load in a single read.
     */
    const bundle = {
      ...meta,
      notice:
        'Raw data only. Not a tax form and not a substitute for one. An absent value is null, meaning unknown — never zero.',
      datasets: jsonPayload,
    };
    return {
      ...meta,
      files: [
        {
          name: `hawkfolio-export-${suffix}.json`,
          mime: 'application/json',
          content: JSON.stringify(bundle, null, 2),
          rowCount: files.reduce((sum, file) => sum + file.rowCount, 0),
          columns: query.datasets.map((dataset) => dataset),
        },
      ],
    };
  }

  files.push({
    name: 'README.txt',
    mime: 'text/plain;charset=utf-8',
    content: exportReadme(meta, query.datasets),
    rowCount: 0,
    columns: [],
  });

  return { ...meta, files };
}
