/**
 * Export — getting the data out.
 *
 * This is the last of the tax-prep views and the only one whose output leaves
 * the app, which changes what the page has to do. The other three can rely on a
 * tooltip to qualify a number; a file cannot, because whoever opens it next
 * will not have this page in front of them. So everything the pages say in
 * passing — how values were derived, what a blank means, that this is not a tax
 * form — is written into the download itself, and this page's job is mostly to
 * make the choices that shape it legible before the user commits.
 *
 * Three decisions drove the layout.
 *
 * **One card per file, with its columns visible.** The question someone has
 * before downloading is not "what is a lot" but "will my tax software accept
 * this, and which file do I give my accountant". Column names answer that, so
 * they are on the card rather than discoverable only by opening the file.
 *
 * **The period and the method sit above everything, once.** Both change the
 * contents of most files, and a per-card control would let someone export
 * disposals under HIFO and the summary under FIFO in the same sitting and never
 * notice. Lots are exempt from the period — a snapshot of what is held now
 * cannot honestly be filtered by year — and the card says so rather than the
 * control silently not applying.
 *
 * **CSV per file, JSON as one bundle.** They have different readers. A CSV goes
 * into a spreadsheet or an importer, which wants one table per file. JSON is
 * read by a script, which wants the disclaimer, the method, the period and
 * every dataset in a single object it can load in one read.
 */

import { useCallback, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { modelenceQuery } from '@modelence/react-query';
import {
  Braces,
  CircleHelp,
  Download,
  FileSpreadsheet,
  Info,
  ShieldAlert,
} from 'lucide-react';
import Page from '@/client/components/Page';
import { Button } from '@/client/components/ui/Button';
import { Label } from '@/client/components/ui/Label';
import { Select } from '@/client/components/ui/Select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/client/components/ui/Tooltip';
import { formatAgo } from '@/client/lib/format';
import {
  BASIS_METHOD_LABELS,
  BASIS_METHOD_NOTES,
  COMPUTED_BASIS_METHODS,
  type BasisMethod,
} from '@/shared/costBasis';
import { LEDGER_DISCLAIMER, LEDGER_DISCLAIMER_SHORT } from '@/shared/ledger';
import {
  EXPORT_COLUMNS,
  EXPORT_DATASETS,
  EXPORT_DATASET_LABELS,
  EXPORT_DATASET_NOTES,
  EXPORT_DATED_DATASETS,
  type ExportDataset,
  type ExportFormat,
  type ExportResult,
} from '@/shared/ledgerExport';

/** See `HistoryPage` — Base UI's select shows the placeholder for falsy values. */
const ALL_TIME = '__all__';

/** Which datasets depend on the cost-basis method, so the card can say so. */
const METHOD_BOUND: readonly ExportDataset[] = ['lots', 'disposals', 'realized_summary'];

/**
 * Save one file the browser has already been handed as a string.
 *
 * The anchor is in the DOM before `.click()` and the blob URL is revoked on a
 * later tick. Both matter: Firefox ignores `.click()` on a detached anchor, and
 * the download starts asynchronously, so revoking in the same tick can cancel
 * it — which shows up as an empty file rather than as an error. Skipping the
 * revoke instead leaks the whole export until the tab closes.
 */
function save(name: string, mime: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function Disclaimer() {
  return (
    <div
      role="note"
      className="animate-fade-in flex items-start gap-2.5 rounded-lg border border-line bg-navy-light/40 px-3.5 py-3"
    >
      <ShieldAlert className="mt-0.5 size-4 shrink-0 text-mute" aria-hidden />
      <p className="text-[13px] leading-relaxed text-mute">
        {LEDGER_DISCLAIMER}
      </p>
    </div>
  );
}

function Hint({ text }: { text: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label="What this means"
            className="inline-flex align-middle text-faint transition-colors hover:text-mute"
          >
            <CircleHelp className="size-3.5" aria-hidden />
          </button>
        }
      />
      <TooltipContent className="max-w-xs text-[12px] leading-relaxed">{text}</TooltipContent>
    </Tooltip>
  );
}

interface CardProps {
  dataset: ExportDataset;
  year: number | null;
  method: BasisMethod;
  busy: ExportDataset | 'json' | null;
  onDownload: (dataset: ExportDataset) => void;
  result: { rows: number; name: string } | undefined;
}

function DatasetCard({ dataset, year, method, busy, onDownload, result }: CardProps) {
  const [showColumns, setShowColumns] = useState(false);
  const columns = EXPORT_COLUMNS[dataset];
  const dated = EXPORT_DATED_DATASETS.includes(dataset);
  const methodBound = METHOD_BOUND.includes(dataset);

  return (
    <div className="animate-tile-in flex flex-col gap-3 rounded-xl border border-line bg-navy p-4 transition-colors hover:border-line-bright">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-semibold text-bone">
            {EXPORT_DATASET_LABELS[dataset]}
          </h2>
          <p className="mt-1 text-[12px] leading-relaxed text-mute">
            {EXPORT_DATASET_NOTES[dataset]}
          </p>
        </div>
        <FileSpreadsheet className="mt-0.5 size-4 shrink-0 text-faint" aria-hidden />
      </div>

      <div className="flex flex-wrap items-center gap-2 text-[11px] text-faint">
        <span className="rounded-pill border border-line px-2 py-0.5">
          {columns.length} columns
        </span>
        {/*
          Stated per card rather than assumed: the period control is above and
          applies to most files, so the one it cannot apply to has to say why or
          it looks like the filter was ignored.
        */}
        <span className="rounded-pill border border-line px-2 py-0.5">
          {dated ? (year === null ? 'All time' : year) : 'Snapshot — today'}
        </span>
        {methodBound && (
          <span className="rounded-pill border border-line px-2 py-0.5">
            {BASIS_METHOD_LABELS[method]}
          </span>
        )}
        {!dated && (
          <Hint text="This file describes what you hold right now, so a calendar year does not apply to it. Filtering it by year would produce something that reads like a year-end position statement but is not one." />
        )}
      </div>

      <button
        type="button"
        onClick={() => setShowColumns((open) => !open)}
        className="self-start text-[11px] text-mute underline decoration-line underline-offset-2 transition-colors hover:text-bone"
      >
        {showColumns ? 'Hide columns' : 'Show columns'}
      </button>
      {showColumns && (
        <p className="animate-slide-down num rounded-lg border border-line bg-navy-deep/60 px-2.5 py-2 text-[11px] leading-relaxed text-faint">
          {columns.join(', ')}
        </p>
      )}

      <div className="mt-auto flex items-center gap-3 pt-1">
        <Button
          variant="outline"
          onClick={() => onDownload(dataset)}
          loading={busy === dataset}
          disabled={busy !== null && busy !== dataset}
        >
          <Download className="size-3.5" aria-hidden />
          CSV
        </Button>
        {result && (
          <span className="animate-fade-in text-[11px] text-mute">
            {result.rows.toLocaleString()} rows · {result.name}
          </span>
        )}
      </div>
    </div>
  );
}

export default function ExportPage() {
  const queryClient = useQueryClient();
  const [year, setYear] = useState<number | null>(null);
  const [method, setMethod] = useState<BasisMethod>('fifo');
  const [busy, setBusy] = useState<ExportDataset | 'json' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Record<string, { rows: number; name: string }>>({});
  const [meta, setMeta] = useState<{ generatedAt: string; lastSyncedAt: string | null } | null>(
    null
  );

  const { data: years } = useQuery(modelenceQuery<number[]>('portfolio.getLedgerYears', {}));

  /**
   * Fetched imperatively, like the account export: pressing a download button is
   * an action, not a subscription. A `useQuery` here would build every file on
   * page load and rebuild them on window focus, which is a full ledger read and
   * three basis replays for nothing.
   */
  const run = useCallback(
    async (datasets: ExportDataset[], format: ExportFormat, key: ExportDataset | 'json') => {
      setBusy(key);
      setError(null);
      try {
        const result = await queryClient.fetchQuery({
          ...modelenceQuery<ExportResult>('portfolio.exportLedger', {
            datasets,
            format,
            method,
            year,
          }),
          // Never serve a cached copy: the point of pressing this is to get the
          // data as it stands now, including any labels just corrected.
          staleTime: 0,
          gcTime: 0,
        });

        for (const file of result.files) save(file.name, file.mime, file.content);

        setMeta({ generatedAt: result.generatedAt, lastSyncedAt: result.lastSyncedAt });
        setDone((current) => {
          const next = { ...current };
          if (key === 'json') {
            next.json = {
              rows: result.files.reduce((sum, file) => sum + file.rowCount, 0),
              name: result.files[0]?.name ?? 'export.json',
            };
          } else {
            // The README is in the same download but is not the dataset, so the
            // count shown is the data file's.
            const data = result.files.find((file) => file.name !== 'README.txt');
            next[key] = { rows: data?.rowCount ?? 0, name: data?.name ?? '' };
          }
          return next;
        });
      } catch (caught) {
        setError((caught as Error).message);
      } finally {
        setBusy(null);
      }
    },
    [method, queryClient, year]
  );

  const yearOptions = useMemo(() => years ?? [], [years]);

  return (
    <Page seo={{ title: 'Export data' }}>
      <div className="flex flex-col gap-5">
        <div className="animate-rise flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-bone sm:text-[28px]">Export data</h1>
            <p className="mt-1 max-w-2xl text-sm text-mute">
              Your classified history, reward income, cost-basis lots and disposals as files you can
              open in a spreadsheet or import into tax software.
            </p>
          </div>
          {meta && (
            <p className="animate-fade-in text-right text-[11px] text-faint">
              Last export {formatAgo(meta.generatedAt)}
              {meta.lastSyncedAt && (
                <>
                  <br />
                  Chain data synced {formatAgo(meta.lastSyncedAt)}
                </>
              )}
            </p>
          )}
        </div>

        <Disclaimer />

        {/*
          Said plainly and near the top, because it is the most likely wrong
          expectation someone arrives with — and the user was explicit that this
          feature must not produce forms.
        */}
        <div className="animate-fade-in flex items-start gap-2.5 rounded-lg border border-line bg-navy/60 px-3.5 py-3">
          <Info className="mt-0.5 size-4 shrink-0 text-faint" aria-hidden />
          <p className="text-[12px] leading-relaxed text-mute">
            These are data files, not tax forms. No Form 8949, Schedule D or jurisdiction-specific
            report is produced — by design. Every file is an input for you or your tax professional
            to review and correct.{' '}
            <span className="text-bone">
              An empty cell means unknown, never zero.
            </span>{' '}
            A blank cost basis is missing information; a zero asserts you paid nothing, which would
            overstate the gain by whatever you actually paid. Each download includes a README
            explaining this.
          </p>
        </div>

        <div className="animate-fade-in flex flex-wrap items-end gap-4 rounded-xl border border-line bg-navy p-4">
          <div className="flex flex-col gap-1.5">
            <Label className="text-xs text-faint">Period</Label>
            <Select
              value={year === null ? ALL_TIME : String(year)}
              onValueChange={(value) => setYear(value === ALL_TIME ? null : Number(value))}
              options={[
                { value: ALL_TIME, label: 'All time' },
                ...yearOptions.map((option) => ({ value: String(option), label: String(option) })),
              ]}
              className="min-w-[140px]"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label className="flex items-center gap-1.5 text-xs text-faint">
              Cost-basis method
              <Hint text={BASIS_METHOD_NOTES[method]} />
            </Label>
            <Select
              value={method}
              onValueChange={(value) => setMethod(value as BasisMethod)}
              options={COMPUTED_BASIS_METHODS.map((option) => ({
                value: option,
                label: BASIS_METHOD_LABELS[option],
              }))}
              className="min-w-[150px]"
            />
          </div>

          <p className="max-w-md text-[11px] leading-relaxed text-faint">
            The method changes the lot, disposal and realised-gain files, and nothing else. Compare
            what each one produces on the{' '}
            <Link to="/basis" className="text-gold transition-colors hover:text-gold-glow">
              basis page
            </Link>{' '}
            before choosing.
          </p>
        </div>

        {error && (
          <p className="animate-fade-in rounded-lg border border-loss/40 bg-loss/10 px-3.5 py-2.5 text-[13px] text-loss">
            {error}
          </p>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          {EXPORT_DATASETS.map((dataset) => (
            <DatasetCard
              key={dataset}
              dataset={dataset}
              year={year}
              method={method}
              busy={busy}
              onDownload={(value) => run([value], 'csv', value)}
              result={done[dataset]}
            />
          ))}
        </div>

        <div className="animate-fade-in flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-navy p-4">
          <div className="flex items-start gap-2.5">
            <Braces className="mt-0.5 size-4 shrink-0 text-faint" aria-hidden />
            <div>
              <h2 className="text-[15px] font-semibold text-bone">Everything, as one JSON file</h2>
              <p className="mt-1 max-w-xl text-[12px] leading-relaxed text-mute">
                All six datasets plus the disclaimer, the pricing method and the period in a single
                object. Unknown values stay <span className="num">null</span> rather than becoming
                blank cells, which makes this the better choice if a script is going to read it.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            {done.json && (
              <span className="animate-fade-in text-[11px] text-mute">
                {done.json.rows.toLocaleString()} rows · {done.json.name}
              </span>
            )}
            <Button
              color="primary"
              onClick={() => run([...EXPORT_DATASETS], 'json', 'json')}
              loading={busy === 'json'}
              disabled={busy !== null && busy !== 'json'}
            >
              <Download className="size-3.5" aria-hidden />
              Download JSON
            </Button>
          </div>
        </div>

        <p className="pb-2 text-[11px] leading-relaxed text-faint">
          {LEDGER_DISCLAIMER_SHORT} Values are daily closes, not the price at the minute of the
          transaction — see the README in each download for how they were derived. Rows flagged on
          the{' '}
          <Link to="/history" className="text-gold transition-colors hover:text-gold-glow">
            history
          </Link>{' '}
          and{' '}
          <Link to="/basis" className="text-gold transition-colors hover:text-gold-glow">
            basis
          </Link>{' '}
          pages carry those flags into the files; fix them there and export again.
        </p>
      </div>
    </Page>
  );
}
