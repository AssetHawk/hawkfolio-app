import { useEffect, useId, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { ASSET_CLASS_META } from '@/client/lib/assetClasses';
import { deltaClass, formatPct, formatShare } from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import {
  arcDash,
  arcTransition,
  SWEEP_MS,
  useArcDrawn,
  useRingDraw,
  type RingPhase,
} from '@/client/lib/ringMotion';
import { cn } from '@/client/lib/utils';
import { assetGroupKey } from '@/shared/assetGroups';
import type { AssetClass, ClassSlice, PricedHolding } from '@/shared/portfolio';

/**
 * Radial allocation.
 *
 * Two concentric bands drawn from the same angular sweep: the thick inner band
 * is asset classes, the thin outer band breaks each class into the positions
 * that make it up. Because both are laid out on one shared 0–1 cursor, a
 * position always sits directly outside its own class — the nesting is
 * readable without a single label.
 *
 * Angle is the only thing encoding value. Radius carries hierarchy, never
 * magnitude, so a thin outer sliver is not "smaller" than the band beneath it.
 */

/** SVG user units. The chart scales with its box; only ratios matter here. */
const SIZE = 320;
const MID = SIZE / 2;

const CLASS_RADIUS = 92;
const CLASS_WIDTH = 30;
const POSITION_RADIUS = 122;
const POSITION_WIDTH = 12;

/** Drilled-in view: one band, thicker, since there's no nesting to show. */
const FOCUS_RADIUS = 104;
const FOCUS_WIDTH = 38;

/** How much a band swells under the pointer. */
const HOVER_GROWTH = 6;

const BEZEL_RADIUS = 141;

interface Segment {
  key: string;
  /** 0–1 position of the arc's leading edge, clockwise from twelve o'clock. */
  start: number;
  /** 0–1 width of the arc. */
  span: number;
  /** 0–1 share of whatever level is on screen — what the readout quotes. */
  share: number;
  label: string;
  sublabel: string | null;
  value: number;
  change24hPct: number | null;
  assetClass: AssetClass;
  stroke: string;
  /** Set on class arcs only; positions are the leaf level. */
  drillTo: AssetClass | null;
  /**
   * Set on position arcs only: the `/asset/:key` param for the asset behind
   * this slice.
   *
   * Deliberately *not* the holding id the segment's own `key` is built from. A
   * slice of the ring is one position, but the question someone is asking when
   * they click it is "what is this asset?", and the answer to that spans every
   * place it is held. Two arcs for the same ticker in different wallets both
   * lead to the one page that adds them back up.
   */
  assetKey: string | null;
}

/** Where a position slice leads. Null for class slices, which drill in place. */
function assetHref(segment: Segment): string | null {
  return segment.assetKey ? `/asset/${encodeURIComponent(segment.assetKey)}` : null;
}

function tint(hex: string, alpha: number) {
  const byte = Math.round(Math.min(Math.max(alpha, 0), 1) * 255)
    .toString(16)
    .padStart(2, '0');
  return `${hex}${byte}`;
}

/** Later positions in a class fade back, so the leaders read first. */
function positionTint(hex: string, index: number) {
  return tint(hex, Math.max(0.88 - index * 0.12, 0.32));
}

/** Value-weighted 24h move, ignoring rows that have no move to report. */
function weightedChange(rows: PricedHolding[]) {
  let weight = 0;
  let sum = 0;
  for (const row of rows) {
    if (row.change24hPct === null || row.value === null) continue;
    weight += row.value;
    sum += row.value * row.change24hPct;
  }
  return weight > 0 ? sum / weight : null;
}

function pricedRows(holdings: PricedHolding[], assetClass: AssetClass) {
  return holdings
    .filter((row) => row.assetClass === assetClass && (row.value ?? 0) > 0)
    .sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
}

/**
 * `full` nests every position in an outer band — the dedicated /allocation view.
 * `compact` draws the class band only, so the overview answers "how am I split?"
 * at a glance and the full page keeps a reason to exist. Both drill down.
 */
type RingVariant = 'full' | 'compact';

export function AllocationRing({
  slices,
  holdings,
  variant = 'full',
}: {
  slices: ClassSlice[];
  holdings: PricedHolding[];
  variant?: RingVariant;
}) {
  const money = useMoney();
  const compact = variant === 'compact';
  /* Gradient ids are document-global, so two rings on one page would share
     (and fight over) a single def. Colons are stripped: they're legal in an
     id but not in a `url(#…)` reference. */
  const hubGradientId = `ring-hub-${useId().replace(/:/g, '')}`;
  const [focus, setFocus] = useState<AssetClass | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const navigate = useNavigate();

  /**
   * One meaning of "click" per level: a class opens, a position leaves.
   *
   * Both the arc and its legend row route through this, so the chart and the
   * list can never disagree about what selecting a slice does.
   */
  function selectSegment(segment: Segment) {
    if (segment.drillTo) {
      setFocus(segment.drillTo);
      return;
    }
    const href = assetHref(segment);
    if (href) navigate(href);
  }

  const classes = useMemo(
    () => slices.filter((slice) => slice.value > 0).sort((a, b) => b.value - a.value),
    [slices]
  );

  /** Root view: one cursor drives both bands, which is what nests them. */
  const root = useMemo(() => {
    const total = classes.reduce((sum, slice) => sum + slice.value, 0);
    const classArcs: Segment[] = [];
    const positionArcs: Segment[] = [];
    let cursor = 0;

    for (const slice of classes) {
      const meta = ASSET_CLASS_META[slice.assetClass];
      const span = total > 0 ? slice.value / total : 0;
      const rows = pricedRows(holdings, slice.assetClass);

      classArcs.push({
        key: `class:${slice.assetClass}`,
        start: cursor,
        span,
        share: span,
        label: meta.label,
        sublabel: `${slice.count} ${slice.count === 1 ? 'position' : 'positions'}`,
        value: slice.value,
        change24hPct: weightedChange(rows),
        assetClass: slice.assetClass,
        stroke: meta.hex,
        drillTo: slice.assetClass,
        assetKey: null,
      });

      const rowTotal = rows.reduce((sum, row) => sum + (row.value ?? 0), 0);
      let inner = cursor;
      rows.forEach((row, index) => {
        const value = row.value ?? 0;
        const sub = rowTotal > 0 ? (value / rowTotal) * span : 0;
        positionArcs.push({
          key: `position:${row.id}`,
          start: inner,
          span: sub,
          share: total > 0 ? value / total : 0,
          label: row.symbol,
          sublabel: row.name,
          value,
          change24hPct: row.change24hPct,
          assetClass: row.assetClass,
          stroke: positionTint(meta.hex, index),
          drillTo: null,
          assetKey: assetGroupKey(row.assetClass, row.symbol),
        });
        inner += sub;
      });

      cursor += span;
    }

    return { classArcs, positionArcs, total };
  }, [classes, holdings]);

  /** Drilled view: the open class's positions, re-shared against that class. */
  const drilled = useMemo(() => {
    if (!focus) return null;
    const slice = classes.find((entry) => entry.assetClass === focus);
    if (!slice) return null;

    const meta = ASSET_CLASS_META[focus];
    const rows = pricedRows(holdings, focus);
    const total = rows.reduce((sum, row) => sum + (row.value ?? 0), 0);
    let cursor = 0;

    const arcs: Segment[] = rows.map((row, index) => {
      const value = row.value ?? 0;
      const span = total > 0 ? value / total : 0;
      const segment: Segment = {
        key: `focus:${row.id}`,
        start: cursor,
        span,
        share: span,
        label: row.symbol,
        sublabel: row.name,
        value,
        change24hPct: row.change24hPct,
        assetClass: focus,
        stroke: positionTint(meta.hex, index),
        drillTo: null,
        assetKey: assetGroupKey(row.assetClass, row.symbol),
      };
      cursor += span;
      return segment;
    });

    return { slice, meta, arcs, total, change: weightedChange(rows) };
  }, [focus, classes, holdings]);

  /** A class that loses all its value while open would leave a dead view. */
  useEffect(() => {
    if (focus && !classes.some((slice) => slice.assetClass === focus)) setFocus(null);
  }, [focus, classes]);

  /** Compact hides the outer band but still computes it — the roll-ups use it. */
  const visible = useMemo(
    () =>
      drilled
        ? drilled.arcs
        : compact
          ? root.classArcs
          : [...root.classArcs, ...root.positionArcs],
    [drilled, root, compact]
  );

  /** One thick band whenever there's no nesting to show. */
  const singleBand = compact || drilled !== null;

  /** Clear a stale highlight when the level changes under the pointer. */
  useEffect(() => setHover(null), [focus]);

  /*
   * The ring sweeps itself into existence on arrival, then tweens to new angles
   * for the rest of its life (lib/ringMotion.ts).
   *
   * `settleMs` is an upper bound on the staggered entrance rather than a figure
   * measured from `visible`, and deliberately so: it must not change when the
   * data does. A settle time derived from the arcs on screen would be recomputed
   * by any sync that added a position, which would restart the whole entrance —
   * exactly the snap-and-replay this change exists to remove. Overshooting is
   * harmless; the only cost is that a change landing inside the window sweeps
   * instead of tweening.
   */
  const settleMs = useMemo(
    () => SWEEP_MS + (drilled ? 14 * 45 : compact ? 4 * 90 : 300 + 18 * 30),
    [drilled, compact]
  );
  const { phase, reduced } = useRingDraw(focus, settleMs);

  const active = visible.find((segment) => segment.key === hover) ?? null;

  const readout = active
    ? {
        eyebrow: active.drillTo
          ? `${active.sublabel} · ${formatShare(active.share)} of portfolio`
          : `${ASSET_CLASS_META[active.assetClass].label} · ${formatShare(active.share)}${
              drilled ? ' of class' : ' of portfolio'
            }`,
        title: active.label,
        value: active.value,
        change: active.change24hPct,
        tone: ASSET_CLASS_META[active.assetClass].hex,
      }
    : drilled
      ? {
          eyebrow: `${formatShare(drilled.slice.share)} of portfolio`,
          title: drilled.meta.label,
          value: drilled.total,
          change: drilled.change,
          tone: drilled.meta.hex,
        }
      : compact && root.classArcs.length > 0
        ? /* The overview already shows the total in 48pt right above this, so
             repeating it in the hub would be dead space. The heaviest class is
             the one fact the panel doesn't state anywhere else. */
          {
            eyebrow: `Largest class · ${formatShare(root.classArcs[0].share)}`,
            title: root.classArcs[0].label,
            value: root.classArcs[0].value,
            change: root.classArcs[0].change24hPct,
            tone: root.classArcs[0].stroke,
          }
        : {
            eyebrow: `${root.classArcs.length} ${
              root.classArcs.length === 1 ? 'class' : 'classes'
            } · ${root.positionArcs.length} priced`,
            title: 'Total',
            value: root.total,
            change: weightedChange(holdings),
            tone: null,
          };

  const unpriced = holdings.filter((row) => row.value === null).length;

  function delayFor(segment: Segment, index: number) {
    if (drilled) return Math.min(index, 14) * 45;
    return segment.drillTo ? index * 90 : 300 + Math.min(index, 18) * 30;
  }

  return (
    <div
      className={cn(
        'flex flex-col gap-7',
        compact ? 'sm:flex-row sm:items-center sm:gap-8' : 'lg:flex-row lg:items-center lg:gap-10'
      )}
    >
      <div
        className={cn(
          'animate-fade-in relative mx-auto w-full shrink-0',
          compact
            ? 'max-w-[240px] sm:mx-0 sm:w-[38%]'
            : 'max-w-[420px] lg:mx-0 lg:w-[46%]'
        )}
        onMouseLeave={() => setHover(null)}
      >
        <svg viewBox={`0 0 ${SIZE} ${SIZE}`} className="w-full overflow-visible" aria-hidden="true">
          <defs>
            <radialGradient id={hubGradientId}>
              <stop offset="0%" stopColor="var(--color-gold)" stopOpacity="0.14" />
              <stop offset="70%" stopColor="var(--color-gold)" stopOpacity="0.03" />
              <stop offset="100%" stopColor="var(--color-gold)" stopOpacity="0" />
            </radialGradient>
          </defs>

          <circle
            cx={MID}
            cy={MID}
            r={(singleBand ? FOCUS_RADIUS - FOCUS_WIDTH / 2 : CLASS_RADIUS - CLASS_WIDTH / 2) - 4}
            fill={`url(#${hubGradientId})`}
            pointerEvents="none"
          />

          {/* Bezel: a fixed reference edge, so a near-full ring still reads as
              near-full rather than simply large. */}
          <circle
            cx={MID}
            cy={MID}
            r={BEZEL_RADIUS}
            fill="none"
            stroke="var(--color-line)"
            strokeWidth={1}
            strokeDasharray="1 7"
            strokeLinecap="round"
            pointerEvents="none"
          />
          {[0, 90, 180, 270].map((angle) => (
            <line
              key={angle}
              x1={MID}
              y1={MID - BEZEL_RADIUS - 5}
              x2={MID}
              y2={MID - BEZEL_RADIUS + 4}
              stroke="var(--color-gold)"
              strokeOpacity={0.45}
              strokeWidth={1.5}
              strokeLinecap="round"
              transform={`rotate(${angle} ${MID} ${MID})`}
            />
          ))}

          <g transform={`rotate(-90 ${MID} ${MID})`}>
            {/* Tracks: the unfilled remainder of each band. */}
            <Track
              radius={singleBand ? FOCUS_RADIUS : CLASS_RADIUS}
              width={singleBand ? FOCUS_WIDTH : CLASS_WIDTH}
            />
            {!singleBand && <Track radius={POSITION_RADIUS} width={POSITION_WIDTH} />}

            {visible.map((segment, index) => {
              const isClass = segment.drillTo !== null;
              const radius = singleBand ? FOCUS_RADIUS : isClass ? CLASS_RADIUS : POSITION_RADIUS;
              const width = singleBand ? FOCUS_WIDTH : isClass ? CLASS_WIDTH : POSITION_WIDTH;
              /* Highlighting follows the nesting: hover a class and its own
                 positions stay lit; hover a position and its parent class
                 stays lit. Anything unrelated recedes. */
              const kin =
                active !== null &&
                !drilled &&
                active.assetClass === segment.assetClass &&
                (active.drillTo !== null ? !isClass : isClass);
              const related = hover === null || hover === segment.key || kin;

              return (
                <Arc
                  key={segment.key}
                  segment={segment}
                  radius={radius}
                  width={width}
                  phase={phase}
                  reduced={reduced}
                  delay={delayFor(segment, index)}
                  hovered={hover === segment.key}
                  dimmed={!related}
                  onHover={() => setHover(segment.key)}
                  onLeave={() => setHover(null)}
                  onSelect={() => selectSegment(segment)}
                />
              );
            })}
          </g>
        </svg>

        {/* Hub readout as HTML: it re-flows and re-scales far better than
            SVG text, and it's the one part of the chart that changes wording. */}
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div key={hover ?? focus ?? 'root'} className="animate-fade-in w-[44%] text-center">
            <p className="truncate text-[10px] font-medium tracking-wide text-faint">
              {readout.eyebrow}
            </p>
            <p
              className="mt-1 truncate text-sm font-semibold"
              style={{ color: readout.tone ?? 'var(--color-bone-dim)' }}
            >
              {readout.title}
            </p>
            <p className="num mt-1 truncate text-xl font-semibold leading-tight text-bone sm:text-2xl">
              {money(readout.value, { compact: true })}
            </p>
            <p className={cn('num mt-0.5 text-xs', deltaClass(readout.change))}>
              {readout.change === null ? 'No 24h move' : `${formatPct(readout.change, { signed: true })} 24h`}
            </p>
          </div>
        </div>
      </div>

      <div className="min-w-0 flex-1">
        {drilled ? (
          <div className="animate-fade-in mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
            <button
              type="button"
              onClick={() => setFocus(null)}
              className="flex items-center gap-1.5 text-xs text-mute transition-colors hover:text-bone"
            >
              <ChevronLeft className="size-3.5" aria-hidden="true" />
              All classes
            </button>
            <p className="text-xs text-faint">Pick an asset to see where it is held.</p>
          </div>
        ) : (
          <p className="mb-3 text-xs text-faint">
            {compact
              ? 'Pick a class to break it into positions.'
              : 'Outer band splits each class into its positions. Pick a class to open it.'}
          </p>
        )}

        <ul className="flex flex-col gap-0.5">
          {(drilled ? drilled.arcs : root.classArcs).map((segment, index) => {
            const href = assetHref(segment);
            /* The row's shell is the same whether it opens a class or leaves for
               an asset, so it's built once and spread onto whichever element is
               correct — a button for an in-place change, a real link for a
               navigation. A link that was secretly a button would lose
               middle-click, cmd-click and the status bar. */
            const shell = {
              onMouseEnter: () => setHover(segment.key),
              onFocus: () => setHover(segment.key),
              onMouseLeave: () => setHover(null),
              onBlur: () => setHover(null),
              style: { animationDelay: `${Math.min(index, 10) * 45}ms` },
              className: cn(
                'animate-rise group flex w-full items-center gap-3 rounded-md px-2.5 py-2 text-left transition-colors',
                'focus-visible:bg-navy-light/60 focus-visible:outline-none',
                href || segment.drillTo ? 'cursor-pointer' : 'cursor-default',
                hover === segment.key ? 'bg-bone/[0.06]' : 'bg-transparent'
              ),
            };
            const body = <LegendBody segment={segment} lit={hover === segment.key} linked={href !== null} />;

            return (
              <li key={segment.key}>
                {href ? (
                  <Link to={href} aria-label={`${segment.label} — see where it is held`} {...shell}>
                    {body}
                  </Link>
                ) : (
                  <button
                    type="button"
                    disabled={!segment.drillTo}
                    onClick={() => selectSegment(segment)}
                    {...shell}
                  >
                    {body}
                  </button>
                )}
              </li>
            );
          })}
        </ul>

        {/* Compact drops this: the overview panel already carries its own
            unpriced-holdings line, and saying it twice reads as two problems. */}
        {!compact && unpriced > 0 && (
          <p className="mt-4 border-t border-line pt-3 text-xs text-faint">
            {unpriced} {unpriced === 1 ? 'holding' : 'holdings'} without a price{' '}
            {unpriced === 1 ? 'is' : 'are'} missing from the ring — an angle can only encode value we
            know.
          </p>
        )}
      </div>

      <p aria-live="polite" className="sr-only">
        {drilled
          ? `${drilled.arcs.length} positions in ${drilled.meta.label}, shares within the class.`
          : compact
            ? `${root.classArcs.length} asset classes, shares of total value.`
            : `${root.classArcs.length} asset classes and ${root.positionArcs.length} positions, shares of total value.`}
      </p>
    </div>
  );
}

/**
 * A legend row's contents, independent of what wraps it.
 *
 * The chevron is the only difference between the two kinds of row, and it earns
 * its place: it's the same affordance the overview asset list uses for the same
 * destination, so "this line takes you somewhere" looks identical in both
 * places. Class rows don't get one — they rearrange this panel rather than
 * leaving it.
 */
function LegendBody({
  segment,
  lit,
  linked,
}: {
  segment: Segment;
  lit: boolean;
  linked: boolean;
}) {
  const money = useMoney();

  return (
    <>
      <span
        className="size-2.5 shrink-0 rounded-full transition-transform"
        style={{ backgroundColor: segment.stroke, transform: lit ? 'scale(1.35)' : 'scale(1)' }}
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm text-bone">{segment.label}</span>
        {segment.sublabel && (
          <span className="block truncate text-xs text-faint">{segment.sublabel}</span>
        )}
      </span>
      <span className="shrink-0 text-right">
        <span className="num block text-sm text-bone">{formatShare(segment.share)}</span>
        <span className="num block text-xs text-mute">
          {money(segment.value, { compact: true })}
        </span>
      </span>
      {linked && (
        <ChevronRight
          className="size-4 shrink-0 text-faint transition-transform group-hover:translate-x-0.5 group-hover:text-gold"
          aria-hidden="true"
        />
      )}
    </>
  );
}

function Track({ radius, width }: { radius: number; width: number }) {
  return (
    <circle
      cx={MID}
      cy={MID}
      r={radius}
      fill="none"
      stroke="var(--color-line)"
      strokeOpacity={0.5}
      strokeWidth={width}
      pointerEvents="none"
    />
  );
}

function Arc({
  segment,
  radius,
  width,
  phase,
  reduced,
  delay,
  hovered,
  dimmed,
  onHover,
  onLeave,
  onSelect,
}: {
  segment: Segment;
  radius: number;
  width: number;
  phase: RingPhase;
  reduced: boolean;
  delay: number;
  hovered: boolean;
  dimmed: boolean;
  onHover: () => void;
  onLeave: () => void;
  onSelect: () => void;
}) {
  const dash = arcDash(radius, segment.start, segment.span);
  const drawn = useArcDrawn(phase, reduced);

  return (
    <circle
      cx={MID}
      cy={MID}
      r={radius}
      fill="none"
      stroke={segment.stroke}
      strokeWidth={hovered ? width + HOVER_GROWTH : width}
      strokeLinecap="butt"
      strokeDasharray={drawn ? dash.dasharray : dash.emptyDasharray}
      strokeDashoffset={dash.dashoffset}
      opacity={dimmed ? 0.25 : 1}
      style={{
        cursor: segment.drillTo || segment.assetKey ? 'pointer' : 'default',
        transition: arcTransition({ phase, reduced, delay }),
      }}
      onMouseEnter={onHover}
      onMouseLeave={onLeave}
      onClick={onSelect}
    />
  );
}
