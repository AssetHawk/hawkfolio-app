/**
 * Data export — shared vocabulary.
 *
 * The point of this feature is that the numbers on `/history`, `/claims` and
 * `/basis` can leave the app and be worked with somewhere else: a spreadsheet,
 * an accountant's inbox, or a tax package's importer. Two consequences shape
 * everything below.
 *
 * **No tax forms.** The user was explicit: no Form 8949, no Schedule D, no
 * jurisdiction-specific report. What ships is the *underlying data* in a shape
 * those things could be built from, by somebody qualified to build them. That
 * is why the datasets are named after what they contain rather than after a
 * form line, and why the summaries stop at "realised gain by year and asset".
 *
 * **A gap must survive the trip.** Every honesty device on the pages — the
 * blank instead of a zero, the flag that says a basis was estimated, the
 * amount that could not be priced — has to exist in the file too. An export
 * that renders `null` as `0` turns "we don't know" into "nothing", and the
 * spreadsheet that receives it has no way of telling the difference. So every
 * dataset carries its flag and gap columns, unknown numbers are written as
 * empty cells, and the disclaimer travels as a file of its own.
 */

/** The six datasets. Ordered as the page lists them: rows, then rollups. */
export const EXPORT_DATASETS = [
  'transactions',
  'claims',
  'lots',
  'disposals',
  'income_summary',
  'realized_summary',
] as const;
export type ExportDataset = (typeof EXPORT_DATASETS)[number];

export const EXPORT_DATASET_LABELS: Record<ExportDataset, string> = {
  transactions: 'Transaction history',
  claims: 'Claims and rewards',
  lots: 'Cost-basis lots',
  disposals: 'Disposals and realised gains',
  income_summary: 'Income summary',
  realized_summary: 'Realised gain summary',
};

/**
 * What each file is for, in the words the page shows. Written to answer "which
 * of these do I hand to my accountant" without needing to open them.
 */
export const EXPORT_DATASET_NOTES: Record<ExportDataset, string> = {
  transactions:
    'Every classified transaction, one row per asset movement. A swap becomes two rows — one for what went out, one for what came in — so nothing is truncated and the amounts still add up.',
  claims:
    'Every reward receipt with its amount, the daily close used, the fair market value at receipt, and the cost basis that value becomes. Conversions are included and marked, but excluded from income.',
  lots:
    'Open positions as lots: what was acquired, when, at what cost, and what it is worth now. A snapshot of today, not a period — so the year filter does not apply to it.',
  disposals:
    'Every closed lot, one row per lot consumed. Shows acquisition date, holding period, proceeds, basis and gain under the selected method.',
  income_summary:
    'Reward income totalled by year, token and whether you claimed it or it was distributed automatically.',
  realized_summary:
    'Realised gains totalled by year, token and holding period, under the selected method.',
};

/** The file stem, before the year suffix and extension. */
export const EXPORT_DATASET_STEMS: Record<ExportDataset, string> = {
  transactions: 'transactions',
  claims: 'claims',
  lots: 'cost-basis-lots',
  disposals: 'disposals',
  income_summary: 'income-summary',
  realized_summary: 'realized-gain-summary',
};

/**
 * Datasets a calendar-year filter means something for.
 *
 * `lots` is a snapshot of what is held *now*. Filtering it by year would
 * produce "lots acquired in 2024 that are still open", which is a real thing
 * but not what anyone asking for "my 2024 export" means, and would read as a
 * position statement for the end of 2024. So the filter does not touch it and
 * the page says so.
 */
export const EXPORT_DATED_DATASETS: readonly ExportDataset[] = [
  'transactions',
  'claims',
  'disposals',
  'income_summary',
  'realized_summary',
];

export const EXPORT_FORMATS = ['csv', 'json'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** One file in a download. Content is already serialised; the client just saves it. */
export interface ExportFile {
  name: string;
  mime: string;
  content: string;
  /** Data rows, excluding the header. Shown on the page after a download.  */
  rowCount: number;
  /** Column names in order — lets the page describe a file before it is fetched. */
  columns: string[];
}

export interface ExportResult {
  files: ExportFile[];
  /** ISO. Stamped into every file so two exports can be told apart. */
  generatedAt: string;
  /** Verbatim `LEDGER_DISCLAIMER`. */
  disclaimer: string;
  /** Verbatim `FMV_METHOD_NOTE` — how every dollar figure was arrived at. */
  fmvNote: string;
  /** The cost-basis method the lot and gain figures were computed under. */
  method: string;
  /** Null when the export covers all time. */
  year: number | null;
  /** Newest ledger ingest, so a file can say how current the data was. */
  lastSyncedAt: string | null;
}

/**
 * Column headers, in file order.
 *
 * Kept here rather than in the server module so the page can list a file's
 * columns before the user commits to downloading it — the difference between
 * "try it and see" and knowing whether the importer will accept it.
 */
export const EXPORT_COLUMNS: Record<ExportDataset, readonly string[]> = {
  transactions: [
    'timestamp_utc',
    'chain',
    'tx_hash',
    'block',
    'wallet',
    'wallet_address',
    'event_type',
    'event_type_label',
    'protocol',
    'counterparty',
    'label',
    'label_source',
    'direction',
    'asset_symbol',
    'asset_address',
    'amount',
    'asset_verified',
    'fee_native',
    'fee_asset',
    'internal_transfer',
    'classification_confidence',
    'user_edited',
  ],
  claims: [
    'received_at_utc',
    'chain',
    'tx_hash',
    'wallet',
    'reward_type',
    'claim_mode',
    'label',
    'asset_symbol',
    'asset_address',
    'amount',
    'price_usd',
    'price_date',
    'fmv_usd',
    'cost_basis_usd',
    'counted_as_income',
    'excluded_reason',
    'value_gap',
    'user_edited',
  ],
  lots: [
    'asset_symbol',
    'asset_address',
    'chain',
    'quantity',
    'acquired_at_utc',
    'holding_days',
    'term',
    'cost_basis_usd',
    'cost_per_unit_usd',
    'value_now_usd',
    'price_now_usd',
    'unrealized_gain_usd',
    'origin_event',
    'origin_label',
    'origin_tx_hash',
    'acquired_in_wallet',
    'basis_method',
    'flags',
  ],
  disposals: [
    'disposed_at_utc',
    'asset_symbol',
    'asset_address',
    'chain',
    'quantity',
    'proceeds_usd',
    'cost_basis_usd',
    'gain_usd',
    'acquired_at_utc',
    'holding_days',
    'term',
    'disposal_event',
    'label',
    'tx_hash',
    'basis_method',
    'flags',
  ],
  income_summary: [
    'year',
    'asset_symbol',
    'claim_mode',
    'events',
    'amount_received',
    'income_usd',
    'amount_without_value',
  ],
  realized_summary: [
    'year',
    'asset_symbol',
    'term',
    'disposals',
    'quantity',
    'proceeds_usd',
    'cost_basis_usd',
    'gain_usd',
    'basis_method',
  ],
};

/**
 * The text of the README that ships alongside every download.
 *
 * It exists because the alternative is a comment row at the top of the CSV,
 * and a comment row breaks every importer that reads line one as the header —
 * which is all of them. A separate file carries the same warning without
 * making the data unusable, and a `.txt` opens everywhere.
 */
export function exportReadme(result: Omit<ExportResult, 'files'>, datasets: ExportDataset[]): string {
  const lines = [
    'hawkfolio — data export',
    '',
    'IMPORTANT',
    result.disclaimer,
    '',
    'This export contains raw data only. It is not a tax form and is not a',
    'substitute for one. No Form 8949, Schedule D, or jurisdiction-specific',
    'report is produced, by design. Figures here are inputs for you or your',
    'tax professional to review, correct and use.',
    '',
    `Generated: ${result.generatedAt}`,
    `Period: ${result.year === null ? 'all time' : String(result.year)}`,
    `Cost-basis method: ${result.method}`,
    `Data last synced from chain: ${result.lastSyncedAt ?? 'never'}`,
    '',
    'HOW VALUES WERE CALCULATED',
    result.fmvNote,
    '',
    'READING THE FILES',
    'An empty cell means the value is unknown, not zero. This matters: a blank',
    'cost basis is missing information, while a zero cost basis asserts that',
    'nothing was paid. Do not fill blanks with zeros before reviewing them.',
    '',
    'The "flags" and "value_gap" columns name the specific reason a figure is',
    'incomplete. Rows carrying them need checking before they are relied on.',
    '',
    'FILES',
    ...datasets.map(
      (dataset) => `  ${EXPORT_DATASET_STEMS[dataset]} — ${EXPORT_DATASET_NOTES[dataset]}`
    ),
    '',
  ];
  return lines.join('\r\n');
}
