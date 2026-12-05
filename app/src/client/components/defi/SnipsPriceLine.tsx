'use client';

/**
 * The SNIPS pool price, one point per day.
 *
 * Small on purpose. This is a supporting figure inside the Snipverse section,
 * not the subject of the page, so it gets a line and two end labels rather than
 * the axis furniture and hover readout `NetWorthPath` earns by being the point
 * of its own screen. Same monotone curve, so the two charts bend alike.
 *
 * **It plots dollars only when dollars exist for the whole visible run.** SNIPS
 * is priced in XPR by the pool and converted with Hawkfolio's XPR quote, so a
 * day the quote was down has a pool ratio and no dollar. Mixing the two on one
 * axis would draw a shape neither series has; falling back to the XPR ratio for
 * everything, and saying so in the label, keeps the line honest.
 *
 * **Under two days it draws nothing and says why.** An AMM only reports the
 * reserves it holds at the current block, so this series cannot be back-filled
 * and genuinely starts the day tracking began. A single point stretched across
 * a chart would imply a history that does not exist.
 */

import { useMemo } from 'react';
import { formatDay, monotonePath, type Pt } from '@/client/lib/pathGeometry';
import { cn } from '@/client/lib/utils';
import type { PoolPricePoint } from '@/shared/portfolio';

const W = 1000;
const H = 96;
const PAD_Y = 10;

/** Sub-cent all the way down, so a currency formatter would render it as $0.00. */
function formatRate(value: number, unit: 'usd' | 'xpr'): string {
  return unit === 'usd' ? `$${value.toFixed(6)}` : `${value.toFixed(6)} XPR`;
}

export default function SnipsPriceLine({ points }: { points: PoolPricePoint[] }) {
  const series = useMemo(() => {
    // Dollars for every day or dollars for none: see the header.
    const priced = points.every((point) => point.usdPerToken !== null);
    const unit: 'usd' | 'xpr' = priced ? 'usd' : 'xpr';
    const values = points.map((point) =>
      priced ? (point.usdPerToken as number) : point.xprPerToken
    );
    return { unit, values };
  }, [points]);

  const geometry = useMemo(() => {
    const values = series.values;
    if (values.length < 2) return null;

    const lo = Math.min(...values);
    const hi = Math.max(...values);
    // A flat series has no range to scale against; give it one rather than
    // dividing by zero and drawing a line through the top of the box.
    const span = hi - lo || hi || 1;
    const top = hi + span * 0.15;
    const bottom = lo - span * 0.15;

    const pts: Pt[] = values.map((value, i) => ({
      x: (i / (values.length - 1)) * W,
      y: PAD_Y + (1 - (value - bottom) / (top - bottom)) * (H - PAD_Y * 2),
    }));

    return { line: monotonePath(pts), lo, hi };
  }, [series]);

  if (points.length === 0) {
    return (
      <Frame>
        <p className="text-xs leading-relaxed text-faint">
          No price recorded yet. The pool is read when this page loads, so the line starts from your
          first visit.
        </p>
      </Frame>
    );
  }

  const first = series.values[0];
  const last = series.values[series.values.length - 1];
  const changePct = first === 0 ? null : ((last - first) / first) * 100;

  if (!geometry) {
    return (
      <Frame>
        <p className="text-xs leading-relaxed text-faint">
          Tracking started {formatDay(points[0].day)} at{' '}
          <span className="num">{formatRate(last, series.unit)}</span> per SNIPS. A pool can only be
          read at the current block, so there is no earlier history to fill in — the line appears
          once there is a second day.
        </p>
      </Frame>
    );
  }

  return (
    <Frame>
      <div className="flex items-baseline justify-between gap-3">
        <div>
          <p className="text-xs text-faint">Pool price per SNIPS</p>
          <p className="num mt-0.5 text-sm font-semibold text-bone">
            {formatRate(last, series.unit)}
          </p>
        </div>
        <div className="text-right">
          {changePct !== null && (
            <p
              className={cn(
                'num text-sm font-semibold',
                changePct > 0 ? 'text-gain' : changePct < 0 ? 'text-loss' : 'text-bone-dim'
              )}
            >
              {changePct > 0 ? '+' : ''}
              {changePct.toFixed(1)}%
            </p>
          )}
          <p className="text-xs text-faint">
            over {points.length} day{points.length === 1 ? '' : 's'}
          </p>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="mt-3 h-24 w-full"
        role="img"
        aria-label={`SNIPS pool price from ${formatDay(points[0].day)} to ${formatDay(
          points[points.length - 1].day
        )}`}
      >
        <path
          d={geometry.line}
          fill="none"
          stroke="var(--color-class-crypto)"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
          className="animate-fade-in"
        />
      </svg>

      <div className="mt-1 flex items-baseline justify-between gap-3 text-xs text-faint">
        <span>{formatDay(points[0].day)}</span>
        <span className="num">
          {formatRate(geometry.lo, series.unit)} – {formatRate(geometry.hi, series.unit)}
        </span>
        <span>{formatDay(points[points.length - 1].day)}</span>
      </div>

      <p className="mt-2 text-xs leading-relaxed text-faint">
        One point per day, taken the last time the pool was read that day — an AMM has no closing
        price.
        {series.unit === 'xpr' &&
          ' Shown in XPR because at least one day was recorded without a USD quote.'}
      </p>
    </Frame>
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  return <div className="rounded-lg border border-line bg-navy-light p-4">{children}</div>;
}
