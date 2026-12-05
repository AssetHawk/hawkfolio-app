'use client';

/**
 * The net worth flight path — a stacked area of daily net worth, split by asset
 * class. (Called the "net worth river" until the user renamed it; the shape and
 * the maths are unchanged, and the route is still `/timeline`.)
 *
 * Hand-rolled SVG rather than a chart library: the band shapes, the monotone
 * smoothing and the hover readout are the product here, and a generic chart
 * wrapper fights all three.
 *
 * **The draw-on is one animation, not several.** A single rAF loop owns the
 * whole entrance: it advances the total line's `stroke-dashoffset`, positions a
 * marker at the exact tip of the line it is drawing, and drags a soft mask
 * edge along behind that marker so the class bands fill in where the line has
 * already been. Driving all three from one eased value is why the marker sits
 * *on* the line rather than near it — three CSS transitions with matched
 * durations drift apart the moment the easing curves differ, and a marker
 * floating off a chart line reads as a rendering bug.
 *
 * **Gold on this chart means one thing: you.** The action ticks along the
 * baseline mark days the owner changed what they hold, and the crosshair and
 * hover dot mark where the cursor is. Everything the market did is bone and
 * class colour — which is why the travelling tip and the resting endpoint,
 * both of which used to be gold, are now the same bone as the line they sit
 * on. They are the line's own end, not a thing anybody did.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { ASSET_CLASSES, type PortfolioHistory } from '@/shared/portfolio';
import { ASSET_CLASS_META } from '@/client/lib/assetClasses';
import { useMoney } from '@/client/lib/currency';
import { easeOutQuart, prefersReducedMotion } from '@/client/lib/motion';
import { formatDay, monotonePath, reversePath, type Pt } from '@/client/lib/pathGeometry';
import { cn } from '@/client/lib/utils';

const W = 1000;
const H = 320;
const PAD_TOP = 18;
const PAD_BOTTOM = 10;

/** How long the path takes to trace itself. */
const DRAW_MS = 1400;
/**
 * Width of the mask's soft leading edge, in user units. The bands dissolve in
 * over this distance instead of arriving behind a hard vertical line — a hard
 * edge reads as a wipe transition, which is a different (and cheaper-looking)
 * effect than terrain appearing under a route.
 */
const FEATHER = 90;

/** Progress of the entrance, plus where the tip of the line currently is. */
interface DrawState {
  /** 0 → 1, eased. 1 means finished. */
  p: number;
  /** Null once finished, or when the browser can't measure the path. */
  tip: Pt | null;
}

export default function NetWorthPath({ history }: { history: PortfolioHistory }) {
  const money = useMoney();
  const wrapRef = useRef<HTMLDivElement>(null);
  const lineRef = useRef<SVGPathElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [draw, setDraw] = useState<DrawState>({ p: 0, tip: null });

  const classes = history.classes;

  // A single reading has no width — mirror it so the ribbon is visible and
  // reads as "flat, because there's only one day so far".
  //
  // Memoized because the mirrored branch allocates a fresh array: without this
  // the geometry below recomputes on every render, and the draw effect keyed on
  // it would restart forever.
  const points = useMemo(
    () => (history.points.length === 1
      ? [history.points[0], history.points[0]]
      : history.points),
    [history.points]
  );

  const geometry = useMemo(() => {
    const n = points.length;
    if (n === 0) return null;

    const max = Math.max(...points.map((p) => p.totalValue), 1);
    const top = max * 1.08;
    const stepX = n > 1 ? W / (n - 1) : W;
    const xOf = (i: number) => (n > 1 ? i * stepX : W / 2);
    const yOf = (value: number) => PAD_TOP + (1 - value / top) * (H - PAD_TOP - PAD_BOTTOM);

    // Cumulative stacking, bottom-up in canonical class order.
    const cumulative = points.map(() => 0);
    const bands = classes.map((assetClass) => {
      const bottom: Pt[] = [];
      const topLine: Pt[] = [];
      points.forEach((point, i) => {
        const base = cumulative[i];
        const next = base + (point.byClass[assetClass] ?? 0);
        cumulative[i] = next;
        bottom.push({ x: xOf(i), y: yOf(base) });
        topLine.push({ x: xOf(i), y: yOf(next) });
      });
      return {
        assetClass,
        area: `${monotonePath(topLine)} ${reversePath(bottom)} Z`,
        line: monotonePath(topLine),
      };
    });

    const totalLine = monotonePath(points.map((p, i) => ({ x: xOf(i), y: yOf(p.totalValue) })));

    return {
      bands,
      totalLine,
      top,
      xOf,
      yOf,
      markers: points.map((p, i) => ({ x: xOf(i), y: yOf(p.totalValue) })),
    };
  }, [points, classes]);

  /**
   * Trace the total line, and report where its tip is on every frame.
   *
   * The tip comes from the live DOM (`getPointAtLength`) rather than from the
   * geometry above, because the path is a monotone cubic: interpolating the
   * marker between two data points would put it on the chord while the curve
   * bulges away from it. Asking the browser where the path actually is costs one
   * call a frame and is exact.
   *
   * Restarts whenever `geometry` changes, so switching range re-traces rather
   * than snapping to a different shape.
   */
  useEffect(() => {
    const path = lineRef.current;
    if (!geometry || !path) return;

    // jsdom and the SSR pass have no geometry engine on SVGPathElement.
    const measurable =
      typeof path.getTotalLength === 'function' && typeof path.getPointAtLength === 'function';
    const total = measurable ? path.getTotalLength() : 0;

    if (total === 0 || prefersReducedMotion()) {
      setDraw({ p: 1, tip: null });
      return;
    }

    const tipAt = (fraction: number): Pt => {
      const { x, y } = path.getPointAtLength(fraction * total);
      return { x, y };
    };

    setDraw({ p: 0, tip: tipAt(0) });

    let raf = 0;
    let start = 0;
    const step = (now: number) => {
      if (!start) start = now;
      const elapsed = Math.min((now - start) / DRAW_MS, 1);
      const p = easeOutQuart(elapsed);
      // The tip is dropped on the final frame: from then on the endpoint marker
      // below takes over, and two dots at the same coordinate would fight.
      setDraw({ p, tip: elapsed < 1 ? tipAt(p) : null });
      if (elapsed < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);

    return () => cancelAnimationFrame(raf);
  }, [geometry]);

  if (!geometry) {
    return (
      <div className="flex h-72 items-center justify-center rounded-xl border border-dashed border-line text-sm text-mute">
        No history recorded yet.
      </div>
    );
  }

  const active = hover === null ? null : points[hover];
  const gridLines = [0.25, 0.5, 0.75, 1];

  const drawing = draw.p < 1;
  // Where the fill has reached. Follows the real tip while it exists, and falls
  // back to raw progress in an environment that can't measure the path.
  const edgeX = draw.tip ? draw.tip.x : draw.p * W;
  const solidWidth = Math.max(0, edgeX - FEATHER);
  const featherWidth = Math.max(0, Math.min(FEATHER, edgeX));
  const endpoint = geometry.markers[geometry.markers.length - 1];
  // Remounting the subtree on a range switch is what makes the CSS entrances
  // (gridlines, axis dates) replay. The JS trace restarts on its own, and
  // without this the frame would sit still while the line redrew inside it.
  const seriesKey = `${points.length}:${points[0].day}:${points[points.length - 1].day}`;

  function handleMove(event: React.PointerEvent<HTMLDivElement>) {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    const ratio = Math.min(Math.max((event.clientX - rect.left) / rect.width, 0), 1);
    setHover(Math.round(ratio * (points.length - 1)));
  }

  return (
    <div key={seriesKey} className="animate-fade-in">
      <div
        ref={wrapRef}
        className="relative h-72 w-full touch-none select-none sm:h-80"
        onPointerMove={handleMove}
        onPointerLeave={() => setHover(null)}
      >
        {/*
          Value gridlines, drawn in HTML so the labels never scale.
          They sweep out from the left ahead of the path, so the chart builds
          its own frame of reference before anything is plotted on it.
        */}
        <div className="pointer-events-none absolute inset-0">
          {gridLines.map((fraction, index) => {
            const y = (PAD_TOP + (1 - fraction) * (H - PAD_TOP - PAD_BOTTOM)) / H;
            return (
              <div
                key={fraction}
                className="absolute inset-x-0 flex animate-fade-in items-center gap-2"
                style={{ top: `${y * 100}%`, animationDelay: `${index * 70}ms` }}
              >
                <div
                  className="h-px flex-1 origin-left animate-bar-grow bg-line/70"
                  style={{ animationDelay: `${index * 70}ms` }}
                />
                <span className="num shrink-0 text-[10px] text-faint">
                  {money(geometry.top * fraction, { compact: true })}
                </span>
              </div>
            );
          })}
        </div>

        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          className="absolute inset-0 h-full w-full overflow-visible"
          aria-hidden="true"
        >
          <defs>
            {geometry.bands.map(({ assetClass }) => {
              const hex = ASSET_CLASS_META[assetClass].hex;
              return (
                <linearGradient key={assetClass} id={`flightpath-${assetClass}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={hex} stopOpacity="0.62" />
                  <stop offset="100%" stopColor={hex} stopOpacity="0.16" />
                </linearGradient>
              );
            })}

            {/*
              The trailing mask. Solid up to `FEATHER` behind the tip, then a
              fade to nothing right at it — so the bands are already settled
              where the eye has been and still forming where it is looking.
              Dropped entirely on completion: leaving it mounted would keep the
              last `FEATHER` units of the chart permanently faded.
            */}
            {drawing && (
              <>
                <linearGradient id="flightpath-feather" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" stopColor="#FFFFFF" stopOpacity="1" />
                  <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
                </linearGradient>
                <mask
                  id="flightpath-wipe"
                  maskUnits="userSpaceOnUse"
                  x="0"
                  y={-H}
                  width={W}
                  height={H * 3}
                >
                  <rect x="0" y={-H} width={solidWidth} height={H * 3} fill="#FFFFFF" />
                  <rect
                    x={solidWidth}
                    y={-H}
                    width={featherWidth}
                    height={H * 3}
                    fill="url(#flightpath-feather)"
                  />
                </mask>
              </>
            )}
          </defs>

          <g mask={drawing ? 'url(#flightpath-wipe)' : undefined}>
            {geometry.bands.map(({ assetClass, area, line }) => (
              <g key={assetClass}>
                <path d={area} fill={`url(#flightpath-${assetClass})`} />
                <path
                  d={line}
                  fill="none"
                  stroke={ASSET_CLASS_META[assetClass].hex}
                  strokeWidth="1.25"
                  strokeOpacity="0.85"
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            ))}
          </g>

          {/*
            `pathLength={1}` normalizes the path to unit length, so a single
            0→1 value draws any shape without measuring it first — the same
            idiom as `AssetChart`. Progress comes from the rAF loop rather than
            a CSS transition so the marker above can share it exactly.
          */}
          <path
            ref={lineRef}
            d={geometry.totalLine}
            fill="none"
            stroke="#F4EFE0"
            strokeWidth="1.75"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
            pathLength={1}
            strokeDasharray={1}
            strokeDashoffset={1 - draw.p}
          />

          {/*
            Action ticks: one short gold stroke on the baseline for each day the
            owner changed what they hold. Sitting on the floor rather than on the
            line on purpose — they are a fact about the calendar, not about the
            value, and a marker on the curve would read as "the total did this".

            They arrive in the order the path reaches them, so they feel like
            landmarks the route passes rather than annotations dropped on top of
            a finished chart.
          */}
          {geometry.markers.map((marker, index) =>
            points[index].actions > 0 ? (
              <line
                /* Index, not day: a lone reading is mirrored into two points
                   that share a day key, and duplicate keys would collide. */
                key={`action-${index}`}
                className="animate-fade-in"
                style={{ animationDelay: `${DRAW_MS * (marker.x / W)}ms` }}
                x1={marker.x}
                y1={H - PAD_BOTTOM}
                x2={marker.x}
                y2={H - PAD_BOTTOM - 9}
                stroke="#D4AF37"
                strokeWidth="1.5"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            ) : null
          )}

          {/*
            The crosshair glides between days instead of teleporting. Moved with
            a `transform` rather than by setting `x1`/`x2`: those are not CSS
            properties on a <line>, so they cannot be transitioned — only `x`,
            `y`, `width`, `height`, `cx`, `cy` and the radii can.
          */}
          {hover !== null && (
            <g
              className="animate-fade-in"
              style={{
                transform: `translateX(${geometry.markers[hover].x}px)`,
                transition: 'transform 140ms cubic-bezier(0.22, 1, 0.36, 1)',
              }}
            >
              <line
                x1={0}
                y1={PAD_TOP - 12}
                x2={0}
                y2={H}
                stroke="#D4AF37"
                strokeWidth="1"
                strokeDasharray="3 4"
                vectorEffect="non-scaling-stroke"
              />
            </g>
          )}
        </svg>

        {/*
          The travelling tip. In HTML, not SVG, for the same reason as the hover
          dot below: `preserveAspectRatio="none"` stretches the viewBox
          horizontally, so an SVG circle would render as an ellipse whose
          eccentricity depends on the container width.
        */}
        {draw.tip && (
          <div
            className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-bone"
            style={{
              left: `${(draw.tip.x / W) * 100}%`,
              top: `${(draw.tip.y / H) * 100}%`,
              boxShadow: '0 0 20px 6px rgba(244, 239, 224, 0.28)',
            }}
          />
        )}

        {/*
          Where the portfolio stands right now. Appears only once the trace has
          landed, and stands down while the pointer is on the chart so it never
          competes with the hover dot for the same coordinate.
        */}
        {!drawing && hover === null && (
          <div
            className="pointer-events-none absolute size-2 -translate-x-1/2 -translate-y-1/2 animate-fade-in"
            style={{
              left: `${(endpoint.x / W) * 100}%`,
              top: `${(endpoint.y / H) * 100}%`,
            }}
          >
            <span className="absolute -inset-2 animate-breathe rounded-full bg-bone/15" />
            <span className="absolute inset-0 rounded-full bg-bone ring-2 ring-navy-deep" />
          </div>
        )}

        {/* Hover dot + readout live in HTML so they stay circular and legible. */}
        {hover !== null && active && (
          <>
            <div
              className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-navy-deep bg-gold transition-[left,top] duration-150 ease-out"
              style={{
                left: `${(geometry.markers[hover].x / W) * 100}%`,
                top: `${(geometry.markers[hover].y / H) * 100}%`,
              }}
            />
            <div
              className={cn(
                // Opacity-only entrance on purpose: `animate-slide-down` ends on
                // `transform: translateY(0)` with fill `both`, which would
                // clobber the `-translate-x-full` flip below and park the
                // readout off the right edge.
                'pointer-events-none absolute top-0 z-10 w-44 animate-fade-in rounded-lg border border-line-bright bg-navy-light/95 p-3 shadow-xl backdrop-blur-sm transition-[left] duration-150 ease-out',
                geometry.markers[hover].x > W / 2 ? '-translate-x-full' : ''
              )}
              style={{
                left: `${(geometry.markers[hover].x / W) * 100}%`,
                marginLeft: geometry.markers[hover].x > W / 2 ? -10 : 10,
              }}
            >
              <div className="text-xs text-faint">
                {formatDay(active.day)}
              </div>
              <div className="num mt-1 text-base font-semibold text-bone">
                {money(active.totalValue, { compact: true })}
              </div>
              <div className="mt-2 space-y-1">
                {ASSET_CLASSES.filter((c) => (active.byClass[c] ?? 0) > 0).map((c) => (
                  <div key={c} className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="flex items-center gap-1.5 text-bone-dim">
                      <span
                        className="size-1.5 rounded-full"
                        style={{ backgroundColor: ASSET_CLASS_META[c].hex }}
                      />
                      {ASSET_CLASS_META[c].label}
                    </span>
                    <span className="num text-mute">
                      {money(active.byClass[c], { compact: true })}
                    </span>
                  </div>
                ))}
              </div>
              {/* What the tick means, in words, and only on the days that have
                  one. A count, never a description: the readout knows how many
                  changes were recorded, not what they were. */}
              {active.actions > 0 && (
                <div className="mt-2 border-t border-line pt-2 text-[11px] text-gold">
                  {active.actions === 1
                    ? 'You changed a holding'
                    : `You made ${active.actions} changes`}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Dates land in the order the path reaches them. */}
      <div className="mt-2 flex items-center justify-between text-[11px] text-faint">
        <span className="num animate-fade-in">{formatDay(points[0].day)}</span>
        {points.length > 2 && (
          <span
            className="num hidden animate-fade-in sm:inline"
            style={{ animationDelay: `${DRAW_MS * 0.45}ms` }}
          >
            {formatDay(points[Math.floor(points.length / 2)].day)}
          </span>
        )}
        <span className="num animate-fade-in" style={{ animationDelay: `${DRAW_MS * 0.8}ms` }}>
          {formatDay(points[points.length - 1].day)}
        </span>
      </div>
    </div>
  );
}
