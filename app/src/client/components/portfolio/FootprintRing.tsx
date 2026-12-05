import { useId, useMemo, useState } from 'react';
import { AT_WORK_CLASS } from '@/client/lib/atWork';
import { formatShare } from '@/client/lib/format';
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

/**
 * A single-band ring for one chain's whole footprint, valued in one currency.
 *
 * Deliberately not `AllocationRing`. That component nests positions inside
 * asset classes and drills down, and every level of it is typed against
 * `AssetClass` — chain positions are not asset classes, and pretending they
 * were would mean inventing a fake taxonomy to satisfy a chart. This shares the
 * visual language (bezel, sweep-in, hub readout, legend) and nothing else.
 *
 * Angle is the only thing encoding value; radius is constant, because with one
 * band there is no hierarchy left to carry.
 *
 * ## What a footprint ring is for
 *
 * Not "what do I own" — the page's own sections say that better, in tokens,
 * which is the right unit for judging whether a position is working. A ring
 * exists for the one question quantities cannot answer: **how positions in
 * different assets weigh against each other.** Dollars are the only axis where
 * FLR sits beside FXRP, or XPR beside a stablecoin deposit, and the answer is
 * routinely a surprise — a small balance in an expensive asset outweighing a
 * six-figure pile of a cheap one.
 *
 * Which is also the constraint on callers: **every segment must be the same
 * unit, and a segment that cannot be priced has to take the whole ring down
 * rather than be dropped.** A missing slice is not a gap in a ring, it is a
 * silent re-weighting of every slice that remains. Both callers refuse to build
 * segments at all in that case.
 *
 * Generic over the chain as of slice 126, when XPR got one. Nothing here is
 * Flare-specific any more: `scopeLabel` names the whole in the hub and the
 * screen-reader summary, and `sweepKey` is the entrance's reset key.
 */

const SIZE = 300;
const MID = SIZE / 2;

const RADIUS = 104;
const WIDTH = 34;
const BEZEL_RADIUS = 138;

/** How much the band swells under the pointer. */
const HOVER_GROWTH = 6;

export interface RingSegment {
  key: string;
  label: string;
  /** What produced the value — shown under the label in the legend. */
  sublabel: string | null;
  /** Always the same unit across every segment, or the angles lie. */
  value: number;
  tone: string;
  /**
   * Whether this position is currently earning, in which case the band carries a
   * slow swell of light. Omit — or pass `false` — for idle capital and for
   * anything the chain doesn't report; see lib/atWork.ts for why the unknown
   * case sits with idle rather than with earning.
   */
  atWork?: boolean;
}

interface Arc extends RingSegment {
  /** 0–1 leading edge, clockwise from twelve o'clock. */
  start: number;
  /** 0–1 width. */
  span: number;
}

export function FootprintRing({
  segments,
  hubLabel,
  scopeLabel,
  sweepKey,
  caption,
}: {
  segments: RingSegment[];
  /** Eyebrow over the total when nothing is hovered. */
  hubLabel: string;
  /**
   * The whole these segments are parts of, as it reads mid-sentence: "18% of
   * Flare". Named by the caller rather than derived, because only the caller
   * knows what its own ring covers — and a share is meaningless without it.
   */
  scopeLabel: string;
  /**
   * Re-runs the entrance sweep when it changes. Pass something that identifies
   * the *set* of segments, not the segments themselves: a value that changes on
   * every price tick would restart the sweep every few seconds.
   */
  sweepKey: unknown;
  caption?: string;
}) {
  const money = useMoney();
  /* Gradient ids are document-global, so two rings on one page would fight
     over one def. Colons are legal in an id but not in a `url(#…)`. */
  const hubGradientId = `footprint-ring-hub-${useId().replace(/:/g, '')}`;
  const [hover, setHover] = useState<string | null>(null);

  const { arcs, total } = useMemo(() => {
    const kept = segments.filter((segment) => segment.value > 0).sort((a, b) => b.value - a.value);
    const sum = kept.reduce((acc, segment) => acc + segment.value, 0);

    let cursor = 0;
    const laid = kept.map((segment) => {
      const span = sum > 0 ? segment.value / sum : 0;
      const arc = { ...segment, start: cursor, span };
      cursor += span;
      return arc;
    });

    return { arcs: laid, total: sum };
  }, [segments]);

  /* Sweeps in on arrival, tweens to new angles afterwards (lib/ringMotion.ts).
     One ring, one level, so the only thing that should re-trigger the entrance
     is the segment set being replaced outright — which is the caller's call to
     make, hence `sweepKey`. */
  const { phase, reduced } = useRingDraw(sweepKey, SWEEP_MS + 10 * 70);

  const active = arcs.find((arc) => arc.key === hover) ?? null;

  const readout = active
    ? {
        eyebrow: active.sublabel ?? formatShare(active.span),
        title: active.label,
        value: active.value,
        share: formatShare(active.span),
        tone: active.tone,
      }
    : {
        eyebrow: hubLabel,
        title: 'Total',
        value: total,
        share: null,
        tone: null,
      };

  if (arcs.length === 0) return null;

  return (
    <div className="flex flex-col gap-7 lg:flex-row lg:items-center lg:gap-9">
      <div
        className="animate-fade-in relative mx-auto w-full max-w-[300px] shrink-0 lg:mx-0 lg:w-[42%]"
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
            r={RADIUS - WIDTH / 2 - 4}
            fill={`url(#${hubGradientId})`}
            pointerEvents="none"
          />

          {/* Bezel: a fixed reference edge, so the ring reads as a whole
              rather than merely as a large shape. */}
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
            <circle
              cx={MID}
              cy={MID}
              r={RADIUS}
              fill="none"
              stroke="var(--color-line)"
              strokeOpacity={0.5}
              strokeWidth={WIDTH}
              pointerEvents="none"
            />

            {arcs.map((arc, index) => (
              <Band
                key={arc.key}
                arc={arc}
                phase={phase}
                reduced={reduced}
                delay={Math.min(index, 10) * 70}
                hovered={hover === arc.key}
                dimmed={hover !== null && hover !== arc.key}
                onHover={() => setHover(arc.key)}
                onLeave={() => setHover(null)}
              />
            ))}
          </g>
        </svg>

        {/* Hub readout as HTML: it re-flows and re-scales far better than SVG
            text, and it is the one part of the chart that changes wording. */}
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div key={hover ?? 'total'} className="animate-fade-in w-[46%] text-center">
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
            {readout.share && (
              <p className="num mt-0.5 text-xs text-mute">
                {readout.share} of {scopeLabel}
              </p>
            )}
          </div>
        </div>
      </div>

      <div className="min-w-0 flex-1">
        <ul className="flex flex-col gap-0.5">
          {arcs.map((arc, index) => (
            <li key={arc.key}>
              <div
                onMouseEnter={() => setHover(arc.key)}
                onMouseLeave={() => setHover(null)}
                style={{ animationDelay: `${Math.min(index, 10) * 45}ms` }}
                className={cn(
                  'animate-rise flex w-full items-center gap-3 rounded-md px-2.5 py-2 text-left transition-colors',
                  hover === arc.key ? 'bg-bone/[0.06]' : 'bg-transparent'
                )}
              >
                <span
                  className="size-2.5 shrink-0 rounded-full transition-transform"
                  style={{
                    backgroundColor: arc.tone,
                    transform: hover === arc.key ? 'scale(1.35)' : 'scale(1)',
                  }}
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-bone">{arc.label}</span>
                  {arc.sublabel && (
                    <span className="block truncate text-xs text-faint">{arc.sublabel}</span>
                  )}
                </span>
                <span className="shrink-0 text-right">
                  <span className="num block text-sm text-bone">{formatShare(arc.span)}</span>
                  <span className="num block text-xs text-mute">
                    {money(arc.value, { compact: true })}
                  </span>
                </span>
              </div>
            </li>
          ))}
        </ul>

        {caption && <p className="mt-4 border-t border-line pt-3 text-xs text-faint">{caption}</p>}
      </div>

      <p aria-live="polite" className="sr-only">
        {scopeLabel}: {arcs.length} position types, {money(total)} total.
      </p>
    </div>
  );
}

function Band({
  arc,
  phase,
  reduced,
  delay,
  hovered,
  dimmed,
  onHover,
  onLeave,
}: {
  arc: Arc;
  phase: RingPhase;
  reduced: boolean;
  delay: number;
  hovered: boolean;
  dimmed: boolean;
  onHover: () => void;
  onLeave: () => void;
}) {
  const dash = arcDash(RADIUS, arc.start, arc.span);
  const drawn = useArcDrawn(phase, reduced);
  const width = hovered ? WIDTH + HOVER_GROWTH : WIDTH;
  const geometry = {
    strokeDasharray: drawn ? dash.dasharray : dash.emptyDasharray,
    strokeDashoffset: dash.dashoffset,
    strokeLinecap: 'butt' as const,
  };
  const motion = arcTransition({ phase, reduced, delay });

  return (
    <>
      <circle
        cx={MID}
        cy={MID}
        r={RADIUS}
        fill="none"
        stroke={arc.tone}
        strokeWidth={width}
        {...geometry}
        opacity={dimmed ? 0.25 : 1}
        style={{ transition: motion }}
        onMouseEnter={onHover}
        onMouseLeave={onLeave}
      />

      {/* The earning swell, as a second band laid *over* the first rather than an
          animation on the band itself. Two reasons: the band's opacity channel is
          already spent on hover-dimming, and one channel that means two things
          means neither; and bone light added over an asset-class hue keeps the
          hue readable, where fading the hue would make an earning position look
          like a smaller one. Shares the first band's geometry and transition
          exactly, so it tracks the sweep and any later re-tween instead of
          drifting. Hidden while another segment is hovered — the reader has asked
          about something else, and a glow on the thing they didn't point at is
          just noise. Never a pointer target. */}
      {arc.atWork && !dimmed && (
        <circle
          className={AT_WORK_CLASS}
          cx={MID}
          cy={MID}
          r={RADIUS}
          fill="none"
          stroke="var(--color-bone)"
          strokeOpacity={0.16}
          strokeWidth={width}
          {...geometry}
          style={{ transition: motion }}
          pointerEvents="none"
        />
      )}
    </>
  );
}
