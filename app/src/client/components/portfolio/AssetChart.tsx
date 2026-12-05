'use client';

/**
 * One asset's recent price line.
 *
 * Hand-rolled SVG, matching `NetWorthPath` — but plotted on a **time** axis
 * rather than an index one, which is the whole difference. Intraday samples are
 * not evenly spaced: a thinly traded ETF prints in maybe half its five-minute
 * slots (BITW came back 40 of 79), and spacing those points evenly would stretch
 * a quiet lunch hour to the same width as the open. Time on the x-axis makes a
 * gap look like a gap.
 *
 * The **baseline** is drawn as a dashed rule and everything is measured against
 * it, so the shaded band literally shows money made or lost rather than just
 * "the line went up from wherever it started".
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useMoney } from '@/client/lib/currency';
import { cn } from '@/client/lib/utils';
import type { AssetChart as AssetChartData } from '@/shared/portfolio';

const W = 1000;
const H = 220;
const PAD_TOP = 16;
const PAD_BOTTOM = 22;

function formatTime(t: number) {
  return new Date(t).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function AssetChart({ chart }: { chart: AssetChartData }) {
  const money = useMoney();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [drawn, setDrawn] = useState(false);

  // Double rAF: the first frame commits the undrawn state, the second lets the
  // transition actually run. A single frame is coalesced and the line just
  // appears.
  useEffect(() => {
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => setDrawn(true));
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [chart]);

  const geometry = useMemo(() => {
    const pts = chart.points;
    if (pts.length === 0) return null;

    const tMin = pts[0].t;
    const tMax = pts[pts.length - 1].t;
    const span = tMax - tMin;

    // The baseline is part of the visible range: if price never revisits it,
    // clipping it off would hide the very thing the move is measured against.
    const values = pts.map((p) => p.price);
    if (chart.baseline !== null) values.push(chart.baseline);
    const lo = Math.min(...values);
    const hi = Math.max(...values);
    // A dead-flat series has no range to scale; give it one so it draws a line
    // through the middle instead of dividing by zero.
    const pad = (hi - lo || hi || 1) * 0.12;
    const top = hi + pad;
    const bottom = lo - pad;

    const xOf = (t: number) => (span === 0 ? W / 2 : ((t - tMin) / span) * W);
    const yOf = (price: number) =>
      PAD_TOP + (1 - (price - bottom) / (top - bottom)) * (H - PAD_TOP - PAD_BOTTOM);

    const screen = pts.map((p) => ({ x: xOf(p.t), y: yOf(p.price), ...p }));
    const line = screen.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
    const floor = H - PAD_BOTTOM;
    const area = `${line} L ${screen[screen.length - 1].x} ${floor} L ${screen[0].x} ${floor} Z`;

    return {
      screen,
      line,
      area,
      baselineY: chart.baseline !== null ? yOf(chart.baseline) : null,
      tMin,
      tMax,
    };
  }, [chart]);

  if (!geometry) return null;

  const up = (chart.changePct ?? 0) >= 0;
  const stroke = up ? 'var(--color-gain)' : 'var(--color-loss)';
  const gradientId = `asset-chart-${up ? 'up' : 'down'}`;

  const active = hover === null ? null : geometry.screen[hover];

  const handleMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const box = wrapRef.current?.getBoundingClientRect();
    if (!box || box.width === 0) return;
    const x = ((event.clientX - box.left) / box.width) * W;
    // Nearest by x, not by index — the points are unevenly spaced, so index
    // arithmetic would snap to the wrong sample across a gap.
    let best = 0;
    let bestDist = Infinity;
    geometry.screen.forEach((p, i) => {
      const dist = Math.abs(p.x - x);
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    });
    setHover(best);
  };

  return (
    <div className="space-y-2">
      <div
        ref={wrapRef}
        className="relative touch-none"
        onPointerMove={handleMove}
        onPointerLeave={() => setHover(null)}
      >
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="w-full"
          preserveAspectRatio="none"
          role="img"
          aria-label={`${chart.windowLabel} price chart`}
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={stroke} stopOpacity="0.28" />
              <stop offset="100%" stopColor={stroke} stopOpacity="0" />
            </linearGradient>
          </defs>

          {geometry.baselineY !== null && (
            <line
              x1="0"
              x2={W}
              y1={geometry.baselineY}
              y2={geometry.baselineY}
              stroke="var(--color-line-bright)"
              strokeWidth="1"
              strokeDasharray="5 6"
              vectorEffect="non-scaling-stroke"
            />
          )}

          <path
            d={geometry.area}
            fill={`url(#${gradientId})`}
            className="transition-opacity duration-700"
            style={{ opacity: drawn ? 1 : 0 }}
          />

          {/*
            `pathLength="1"` normalizes the path to a unit length, so one
            dashoffset value draws any shape from 0 to 100% — no need to measure
            the path in JS first.
          */}
          <path
            d={geometry.line}
            fill="none"
            stroke={stroke}
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
            pathLength={1}
            strokeDasharray={1}
            strokeDashoffset={drawn ? 0 : 1}
            style={{ transition: 'stroke-dashoffset 900ms cubic-bezier(0.22, 1, 0.36, 1)' }}
          />

          {active && (
            <g>
              <line
                x1={active.x}
                x2={active.x}
                y1={PAD_TOP}
                y2={H - PAD_BOTTOM}
                stroke="var(--color-line-bright)"
                strokeWidth="1"
                vectorEffect="non-scaling-stroke"
              />
              <circle
                cx={active.x}
                cy={active.y}
                r="4"
                fill="var(--color-navy)"
                stroke={stroke}
                strokeWidth="2"
                vectorEffect="non-scaling-stroke"
              />
            </g>
          )}
        </svg>

        {/* Readout sits outside the SVG so text isn't stretched by preserveAspectRatio="none". */}
        <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-between text-xs">
          <span className="num text-faint">{formatTime(geometry.tMin)}</span>
          {active ? (
            <span className="num rounded border border-line-bright bg-navy-lift px-2 py-0.5 text-bone">
              {money(active.price)}
              <span className="ml-2 text-faint">{formatTime(active.t)}</span>
            </span>
          ) : (
            <span className="num text-faint">{formatTime(geometry.tMax)}</span>
          )}
        </div>
      </div>

      <div className="flex items-center justify-between text-xs text-faint">
        <span>{chart.windowLabel}</span>
        <span className="num">
          {chart.low !== null && chart.high !== null && (
            <>
              low {money(chart.low)} <span className="text-line-bright">·</span> high{' '}
              {money(chart.high)}
            </>
          )}
        </span>
      </div>
    </div>
  );
}

/** Keeps the panel from jumping when the chart lands. */
export function AssetChartSkeleton() {
  return (
    <div className={cn('h-[220px] w-full animate-breathe rounded-lg bg-navy-light')} aria-hidden="true" />
  );
}
