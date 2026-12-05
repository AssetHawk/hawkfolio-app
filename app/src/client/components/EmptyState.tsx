import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import HawkMark from '@/client/components/HawkMark';
import { cn } from '@/client/lib/utils';
import type { AssetClass } from '@/shared/portfolio';

/**
 * The shared zero-state panel.
 *
 * A zero state is not an error and it is not a loading state — it is an
 * instrument that is working and has nothing to plot yet. So it gets the dashed
 * hairline (the app's existing "this frame is reserved, not broken" signal), the
 * mark, one line saying what will fill it, and nothing else.
 *
 * Copy rules, per DESIGN.md: sentence case, and the body says what *will* appear
 * and what the reader has to do — never just "no data". Keep the title to a few
 * words and the body to one or two sentences.
 */

/**
 * Which hue tints the mark tile.
 *
 * `brand` (gold) is the default and means "the app has nothing at all yet" —
 * legitimate accent use, because the tile is the one interactive-adjacent thing
 * on an otherwise inert panel. An `AssetClass` is for a zero state that belongs
 * to exactly one class, where the hue carries the same functional meaning it
 * does in the allocation ring. Never pick a class hue for decoration.
 */
export type EmptyTone = 'brand' | AssetClass;

interface EmptyStateProps {
  /** A few words, sentence case. */
  title: string;
  /** What will fill this, and what the reader does to make that happen. */
  children: ReactNode;
  /**
   * Defaults to the HawkMark. Pass a Lucide icon when a specific one reads more
   * clearly than the brand mark — a zero state for one feature rather than for
   * the whole app.
   */
  icon?: LucideIcon;
  tone?: EmptyTone;
  /** Optional single call to action. Two would make this a menu, not an empty state. */
  action?: ReactNode;
  className?: string;
}

export function EmptyState({
  title,
  children,
  icon: Icon,
  tone = 'brand',
  action,
  className,
}: EmptyStateProps) {
  return (
    <section
      className={cn(
        'animate-rise flex flex-col items-center rounded-xl border border-dashed border-line',
        'bg-navy/60 px-6 py-12 text-center',
        className
      )}
    >
      {/*
        `currentColor` throughout, so the tile's border, wash and glyph are one
        colour decision. The brand kit forbids recolouring the mark outside the
        palette, and this keeps every variant inside it by construction.
      */}
      <span
        className="flex size-12 items-center justify-center rounded-lg border border-current/45 bg-current/10"
        style={tone === 'brand' ? undefined : { color: `var(--color-class-${tone})` }}
      >
        <span className={cn(tone === 'brand' && 'text-gold')}>
          {Icon ? (
            <Icon className="size-5" aria-hidden="true" />
          ) : (
            // size-6 is the mark's floor: below 24px the wick strokes and the
            // beak notch stop resolving (DESIGN.md).
            <HawkMark className="size-6" />
          )}
        </span>
      </span>

      <h2 className="mt-5 text-base font-semibold text-bone">{title}</h2>
      <p className="mt-2 max-w-sm text-sm leading-relaxed text-mute">{children}</p>

      {action && <div className="mt-6 flex items-center justify-center">{action}</div>}

      <EmptyPlot />
    </section>
  );
}

/**
 * An empty axis: a dashed baseline with three ascending ticks that stop short of
 * carrying a value.
 *
 * Inline SVG, `currentColor` only, so it costs nothing and cannot drift from the
 * palette. It echoes the mark's ascending candles deliberately — the point is
 * that this panel belongs to the same instrument as a populated one, rather than
 * being a different kind of screen.
 *
 * Purely decorative and `aria-hidden`: the title and body already say
 * everything, and a screen reader gains nothing from "chart with no data".
 */
function EmptyPlot() {
  return (
    <svg
      viewBox="0 0 120 26"
      className="mt-8 h-[26px] w-[120px] text-line-bright"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      {/* Ticks first, so the baseline draws over their feet and they read as
          sitting on it rather than crossing it. */}
      <g stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        <line x1="30" y1="22" x2="30" y2="16" opacity="0.5" />
        <line x1="60" y1="22" x2="60" y2="12" opacity="0.38" />
        <line x1="90" y1="22" x2="90" y2="7" opacity="0.26" />
      </g>
      <line
        x1="4"
        y1="22"
        x2="116"
        y2="22"
        stroke="currentColor"
        strokeWidth="1"
        strokeDasharray="3 5"
        strokeLinecap="round"
        opacity="0.7"
      />
    </svg>
  );
}
