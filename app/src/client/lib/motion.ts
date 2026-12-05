/**
 * Motion helpers shared by the hand-rolled charts.
 *
 * `index.css` already disables the three infinite loops under
 * `prefers-reduced-motion`, but a JS-driven animation (a rAF loop tracing a
 * path, a number counting up) is invisible to CSS and has to opt out itself.
 */

/** True when the reader has asked the OS to reduce motion. Safe during SSR. */
export function prefersReducedMotion() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * easeOutQuart. Most of the distance is covered early, so a figure is readable
 * almost immediately and a traced line arrives with momentum rather than at a
 * constant crawl.
 */
export function easeOutQuart(t: number) {
  return 1 - Math.pow(1 - t, 4);
}
