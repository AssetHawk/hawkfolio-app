/**
 * The Hawkfolio mark: an ascending candlestick chart whose final high sweeps
 * into a wing in flight.
 *
 * Rendered inline rather than as an `<img>` so it inherits `currentColor` —
 * that keeps one mark usable on navy, on gold, and in mono, which is the brand
 * kit's rule ("keep the mark on navy or white, never recolor outside navy,
 * gold, or mono"). Set the color with a text-* class on the element.
 *
 * The brand kit's minimum size is 24px; below that the wick strokes and the
 * beak notch stop resolving. Don't render it smaller.
 */

import { cn } from '@/client/lib/utils';

interface HawkMarkProps {
  className?: string;
  /**
   * Play the one-time milestone lift. See `components/MilestoneMark.tsx` — this is
   * driven by a server-side record and can fire at most once per milestone per
   * user, ever.
   *
   * Movement only, never rotation or scale: the brand rules forbid stretching or
   * rotating the mark and a celebration does not relax them.
   */
  soaring?: boolean;
}

export default function HawkMark({ className, soaring = false }: HawkMarkProps) {
  return (
    <svg
      viewBox="0 0 36 36"
      className={cn(className, soaring && 'animate-soar')}
      fill="none"
      stroke="none"
      aria-hidden="true"
      focusable="false"
    >
      {/* Candle 1 */}
      <line
        x1="9"
        y1="20"
        x2="9"
        y2="29"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <rect x="6.5" y="22" width="5" height="8" rx="1" fill="currentColor" />

      {/* Candle 2 */}
      <line
        x1="16"
        y1="14"
        x2="16"
        y2="26"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <rect x="13.5" y="16" width="5" height="10" rx="1" fill="currentColor" />

      {/* Candle 3 */}
      <line
        x1="23"
        y1="9"
        x2="23"
        y2="21"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <rect x="20.5" y="11" width="5" height="12" rx="1" fill="currentColor" />

      {/* The final candle's high, swept out into a wingtip and beak */}
      <path
        d="M25.5 11 L33 6.5 L28.5 14.5 L33 19 L25.5 15 Z"
        fill="currentColor"
        className={soaring ? 'animate-wingbeat' : undefined}
      />
    </svg>
  );
}
