/**
 * The curve maths behind the hand-rolled charts.
 *
 * Lifted out of `NetWorthPath` when a second forward-looking path needed the
 * same shapes: two copies of a monotone cubic would eventually disagree about
 * how a line bends, and two charts on one page bending differently is the kind
 * of detail that reads as sloppiness without anyone being able to say why.
 */

export interface Pt {
  x: number;
  y: number;
}

/**
 * Monotone cubic path (Fritsch–Carlson tangents) — smooth, but it never
 * overshoots into value the portfolio didn't have.
 *
 * That last property is the reason this isn't a plain Catmull-Rom or a basis
 * spline: those bulge past their own data points, so a dip between two rising
 * readings would draw a balance the user never had.
 */
export function monotonePath(pts: Pt[]): string {
  const n = pts.length;
  if (n === 0) return '';
  if (n === 1) return `M ${pts[0].x} ${pts[0].y}`;
  if (n === 2) return `M ${pts[0].x} ${pts[0].y} L ${pts[1].x} ${pts[1].y}`;

  const dx: number[] = [];
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx[i] = pts[i + 1].x - pts[i].x;
    slope[i] = dx[i] === 0 ? 0 : (pts[i + 1].y - pts[i].y) / dx[i];
  }

  const tangent: number[] = new Array(n);
  tangent[0] = slope[0];
  tangent[n - 1] = slope[n - 2];
  for (let i = 1; i < n - 1; i++) {
    tangent[i] = slope[i - 1] * slope[i] <= 0 ? 0 : (slope[i - 1] + slope[i]) / 2;
  }

  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 0; i < n - 1; i++) {
    const c1x = pts[i].x + dx[i] / 3;
    const c1y = pts[i].y + (tangent[i] * dx[i]) / 3;
    const c2x = pts[i + 1].x - dx[i] / 3;
    const c2y = pts[i + 1].y - (tangent[i + 1] * dx[i]) / 3;
    d += ` C ${c1x} ${c1y} ${c2x} ${c2y} ${pts[i + 1].x} ${pts[i + 1].y}`;
  }
  return d;
}

/** The same curve backwards, as a continuation — for closing an area shape. */
export function reversePath(pts: Pt[]): string {
  const reversed = [...pts].reverse();
  return monotonePath(reversed).replace(/^M/, 'L');
}

/** `YYYY-MM-DD` as "Aug 6". Parsed as UTC so the label can't slip a day. */
export function formatDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

/** `YYYY-MM-DD` shifted by whole days, staying in UTC. */
export function shiftDay(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const at = new Date(Date.UTC(y, m - 1, d) + days * 86_400_000);
  return at.toISOString().slice(0, 10);
}
