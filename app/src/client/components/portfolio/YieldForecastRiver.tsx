'use client';

/**
 * The yield forecast river — realized accrual, continued forward.
 *
 * Same drawing language as `NetWorthPath` (shared monotone cubic, one rAF loop
 * owning the whole entrance, a gold tip riding the line it is drawing) on a
 * different subject and a different time axis. What it plots is the value of
 * tokens that *arrived*, held at today's price — never net worth, because net
 * worth moves with the market and this app does not forecast markets. See
 * `server/portfolio/accrual.ts` for the arithmetic and the refusals.
 *
 * ## Past and future must not look equally certain
 *
 * The left half is measurement and the right half is arithmetic on top of a
 * measurement, so they are drawn with the same hand but not the same confidence:
 * realized is a solid bone line, projected is dashed, thinner and dimmer, and it
 * sits inside a band running from the slowest to the fastest day actually
 * recorded. A single confident line into the future would be the one thing this
 * chart must not say.
 *
 * Gold appears only on the travelling tip and on nothing else here — the
 * projection is not something you can act on, and gold means "interactive" in
 * this app. In particular the band is bone, not gold, and not green: green means
 * a realized gain.
 */

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useMoney } from '@/client/lib/currency';
import { easeOutQuart, prefersReducedMotion } from '@/client/lib/motion';
import { formatDay, monotonePath, reversePath, shiftDay, type Pt } from '@/client/lib/pathGeometry';
import { projectAccrual, type AccrualForecast } from '@/shared/portfolio';

const W = 1000;
const H = 220;
const PAD_TOP = 16;
const PAD_BOTTOM = 14;

/** How long the whole entrance takes. */
const DRAW_MS = 1600;
/**
 * Share of the entrance spent on the realized half. The past is traced first and
 * the future grows out of the end of it, because that is the claim being made:
 * the forecast is a continuation of a measurement, not a separate assertion.
 */
const REALIZED_SHARE = 0.6;

interface DrawState {
  /** 0 → 1, eased, across realized *and* projected. */
  p: number;
  /** Where the line currently ends, or null once finished. */
  tip: Pt | null;
}

function clamp01(value: number) {
  return Math.min(Math.max(value, 0), 1);
}

/** Days between two `YYYY-MM-DD` keys, UTC, ignoring any clock. */
function dayIndex(from: string, day: string) {
  const parse = (key: string) => {
    const [y, m, d] = key.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((parse(day) - parse(from)) / 86_400_000);
}

export default function YieldForecastRiver({ forecast }: { forecast: AccrualForecast }) {
  const realizedRef = useRef<SVGPathElement>(null);
  const projectedRef = useRef<SVGPathElement>(null);
  const [draw, setDraw] = useState<DrawState>({ p: 0, tip: null });

  /* Clip-path ids are document-global, so two rivers on one page would fight
     over one def — same reasoning as the ring's gradient ids. Colons are legal
     in an id but not in a url() reference, so they come out. */
  const revealId = `forecast-reveal-${useId().replace(/:/g, '')}`;

  const geometry = useMemo(() => {
    const history = forecast.history;
    if (history.length < 2) return null;

    const firstDay = history[0].day;
    const lastDay = history[history.length - 1].day;
    const lastUsd = history[history.length - 1].usd;
    const spanDays = dayIndex(firstDay, lastDay);
    const totalDays = spanDays + forecast.horizonDays;

    /* One forward point per day. Cheap at 30 points, and it means the projected
       curve is built from the same helper as the realized one rather than from a
       straight line that would visibly not match its neighbour's smoothing. */
    const forward = Array.from({ length: forecast.horizonDays }, (_, i) => {
      const d = i + 1;
      return {
        day: shiftDay(lastDay, d),
        index: spanDays + d,
        mid: lastUsd + projectAccrual(forecast.usdPerDay, d),
        low: lastUsd + projectAccrual(forecast.slowestUsdPerDay, d),
        high: lastUsd + projectAccrual(forecast.fastestUsdPerDay, d),
      };
    });

    /* The band's own extremes set the scale, and zero is always included: the
       realized series starts there by definition, and a chart that cropped its
       own origin would exaggerate every slope on it. */
    const candidates = [
      0,
      ...history.map((point) => point.usd),
      ...forward.flatMap((point) => [point.low, point.high, point.mid]),
    ];
    const rawMin = Math.min(...candidates);
    const rawMax = Math.max(...candidates);
    const headroom = Math.max((rawMax - rawMin) * 0.12, 0.01);
    const top = rawMax + headroom;
    const bottom = Math.min(rawMin, 0);

    const xOf = (index: number) => (totalDays > 0 ? (index / totalDays) * W : 0);
    const yOf = (usd: number) =>
      PAD_TOP + (1 - (usd - bottom) / (top - bottom)) * (H - PAD_TOP - PAD_BOTTOM);

    const realizedPts: Pt[] = history.map((point) => ({
      x: xOf(dayIndex(firstDay, point.day)),
      y: yOf(point.usd),
    }));

    const join: Pt = realizedPts[realizedPts.length - 1];
    const midPts: Pt[] = [join, ...forward.map((p) => ({ x: xOf(p.index), y: yOf(p.mid) }))];
    const highPts: Pt[] = [join, ...forward.map((p) => ({ x: xOf(p.index), y: yOf(p.high) }))];
    const lowPts: Pt[] = [join, ...forward.map((p) => ({ x: xOf(p.index), y: yOf(p.low) }))];

    return {
      firstDay,
      lastDay,
      lastUsd,
      endDay: forward[forward.length - 1].day,
      endMid: forward[forward.length - 1].mid,
      endLow: forward[forward.length - 1].low,
      endHigh: forward[forward.length - 1].high,
      realized: monotonePath(realizedPts),
      projected: monotonePath(midPts),
      band: `${monotonePath(highPts)} ${reversePath(lowPts)} Z`,
      todayX: join.x,
      top,
      bottom,
      yOf,
    };
  }, [forecast]);

  /**
   * One loop for both halves, for the same reason `NetWorthPath` uses one: the
   * tip has to sit exactly on whichever line it is currently drawing, and two
   * independently timed animations put it near them instead of on them. Progress
   * crosses from the realized path to the projected one at `REALIZED_SHARE`, so
   * the marker never jumps.
   */
  useEffect(() => {
    const realized = realizedRef.current;
    const projected = projectedRef.current;
    if (!geometry || !realized || !projected) return;

    // jsdom and the SSR pass have no geometry engine on SVGPathElement.
    const measurable =
      typeof realized.getTotalLength === 'function' &&
      typeof realized.getPointAtLength === 'function';

    if (!measurable || prefersReducedMotion()) {
      setDraw({ p: 1, tip: null });
      return;
    }

    const tipAt = (p: number): Pt | null => {
      const onRealized = p < REALIZED_SHARE;
      const path = onRealized ? realized : projected;
      const fraction = onRealized
        ? clamp01(p / REALIZED_SHARE)
        : clamp01((p - REALIZED_SHARE) / (1 - REALIZED_SHARE));
      const total = path.getTotalLength();
      if (total === 0) return null;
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
      setDraw({ p, tip: elapsed < 1 ? tipAt(p) : null });
      if (elapsed < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);

    return () => cancelAnimationFrame(raf);
  }, [geometry]);

  if (!geometry) return null;

  const realizedP = clamp01(draw.p / REALIZED_SHARE);
  const projectedP = clamp01((draw.p - REALIZED_SHARE) / (1 - REALIZED_SHARE));
  const drawing = draw.p < 1;

  return (
    <div className="animate-fade-in">
      <div className="relative h-44 w-full sm:h-52">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          className="absolute inset-0 h-full w-full overflow-visible"
          aria-hidden="true"
        >
          {/* Zero line. The realized series starts on it, so it is the one
              reference the reader needs and the only one drawn. */}
          <line
            x1={0}
            y1={geometry.yOf(0)}
            x2={W}
            y2={geometry.yOf(0)}
            stroke="var(--color-line)"
            strokeWidth="1"
            vectorEffect="non-scaling-stroke"
          />

          {/* Where measurement stops and arithmetic starts, stated rather than
              left to the change in line style. */}
          <line
            x1={geometry.todayX}
            y1={PAD_TOP - 8}
            x2={geometry.todayX}
            y2={H}
            stroke="var(--color-line-bright)"
            strokeWidth="1"
            strokeDasharray="2 5"
            vectorEffect="non-scaling-stroke"
          />

          {/* The band, fading in with the projection rather than wiping: it has
              no leading edge of its own to follow, and a mask that tracked the
              tip would imply the range narrows near today, which it does not —
              it is zero-width there because the projection starts from a known
              point. */}
          <path
            d={geometry.band}
            fill="var(--color-bone)"
            fillOpacity={0.07}
            opacity={projectedP}
          />

          {/* Realized: solid, full weight. This is the half that was measured. */}
          <path
            ref={realizedRef}
            d={geometry.realized}
            fill="none"
            stroke="var(--color-bone)"
            strokeWidth="1.75"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
            pathLength={1}
            strokeDasharray={1}
            strokeDashoffset={1 - realizedP}
          />

          {/* Projected: dashed, thinner, dimmer. `pathLength` normalisation and a
              dash pattern cannot coexist on one element — the pattern *is* the
              draw mechanism — so this reveals by clip width instead, taken from
              the same progress value. */}
          <defs>
            <clipPath id={revealId} clipPathUnits="objectBoundingBox">
              <rect x="0" y="0" width={projectedP} height="1" />
            </clipPath>
          </defs>
          <g clipPath={`url(#${revealId})`}>
            <path
              ref={projectedRef}
              d={geometry.projected}
              fill="none"
              stroke="var(--color-bone-dim)"
              strokeOpacity={0.75}
              strokeWidth="1.25"
              strokeDasharray="5 4"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          </g>
        </svg>

        {/* The travelling tip, in HTML so `preserveAspectRatio="none"` can't
            stretch it into an ellipse — the same reasoning as NetWorthPath. */}
        {draw.tip && (
          <div
            className="pointer-events-none absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-gold"
            style={{
              left: `${(draw.tip.x / W) * 100}%`,
              top: `${(draw.tip.y / H) * 100}%`,
              boxShadow: '0 0 16px 5px rgba(212, 175, 55, 0.3)',
            }}
          />
        )}

        {!drawing && (
          <div
            className="pointer-events-none absolute size-1.5 -translate-x-1/2 -translate-y-1/2 animate-fade-in rounded-full bg-bone-dim ring-2 ring-navy"
            style={{
              left: '100%',
              top: `${(geometry.yOf(geometry.endMid) / H) * 100}%`,
            }}
          />
        )}
      </div>

      <div className="mt-2 flex items-center justify-between text-[11px] text-faint">
        <span className="num animate-fade-in">{formatDay(geometry.firstDay)}</span>
        <span
          className="animate-fade-in"
          style={{ animationDelay: `${DRAW_MS * REALIZED_SHARE}ms` }}
        >
          today
        </span>
        <span className="num animate-fade-in" style={{ animationDelay: `${DRAW_MS * 0.85}ms` }}>
          {formatDay(geometry.endDay)}
        </span>
      </div>
    </div>
  );
}

/** What the forecast says, in words, so the chart is never the only statement. */
export function YieldForecastReadout({ forecast }: { forecast: AccrualForecast }) {
  const money = useMoney();
  const realized = forecast.history[forecast.history.length - 1]?.usd ?? 0;

  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <div>
        <p className="text-xs text-faint">Accrued so far</p>
        {/* Full-confidence styling: this one was measured. */}
        <p className="num mt-1 text-xl font-semibold leading-none text-bone">
          {money(realized)}
        </p>
        <p className="mt-1.5 text-xs text-mute">
          over {forecast.spanDays} day{forecast.spanDays === 1 ? '' : 's'} recorded
        </p>
      </div>

      <div>
        <p className="text-xs text-faint">Measured rate</p>
        <p className="num mt-1 text-xl font-semibold leading-none text-bone">
          {money(forecast.usdPerDay)}
          <span className="text-sm font-normal text-mute"> / day</span>
        </p>
        <p className="mt-1.5 text-xs text-mute">
          from {forecast.samples} measurement{forecast.samples === 1 ? '' : 's'}
        </p>
      </div>

      <div>
        <p className="text-xs text-faint">Projected {forecast.horizonDays} days</p>
        {/* Deliberately dimmer and lighter than the two above, and prefixed —
            this figure is arithmetic on a measurement, not a reading. */}
        <p className="num mt-1 text-xl font-medium leading-none text-bone-dim">
          ≈ {money(projectAccrual(forecast.usdPerDay, forecast.horizonDays))}
        </p>
        <p className="num mt-1.5 text-xs text-mute">
          {money(projectAccrual(forecast.slowestUsdPerDay, forecast.horizonDays))} to{' '}
          {money(projectAccrual(forecast.fastestUsdPerDay, forecast.horizonDays))}
        </p>
      </div>
    </div>
  );
}
