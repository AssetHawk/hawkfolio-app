/**
 * Tuning for the cursor ripple layer. See RippleBackground for the mechanics.
 *
 * Its own module for two reasons. It is the file meant to be edited — the
 * physics should not have to be opened to change a colour — and a non-component
 * export sitting beside a component breaks React Fast Refresh for that whole
 * file, so keeping it here means a tweak hot-swaps instead of reloading the app
 * and losing the page you were on.
 *
 * Defaults are deliberately restrained. The shell's own background moves on a
 * 52-second cycle precisely so it never competes with the page for attention
 * (see index.css), and an effect that answers the cursor works against that by
 * nature. These settings aim for "noticed peripherally, never looked at". Push
 * `moveStrength` toward 0.5 and it becomes an effect the reader watches instead
 * of the numbers.
 */
export const RIPPLE_CONFIG = {
  /** Ring colour, as unmultiplied RGB — alpha is computed per frame.
   *  `line-bright`, the shell's own cool light, so a ripple reads as the
   *  existing background moving rather than a new colour arriving.
   *  Deliberately not gold: gold means "you can act on this" in this app, and a
   *  wave chasing the cursor invites nothing. */
  rgb: [41, 75, 117] as const,
  /** Milliseconds for a ripple to travel its full radius and vanish. */
  lifetimeMs: 850,
  /** A click is louder and slower than a move, so it reads as a distinct event
   *  rather than a bigger version of the same one. */
  tapLifetimeMs: 1100,
  /** Peak alpha of a move ripple. */
  moveStrength: 0.16,
  /** Peak alpha of a click ripple. */
  tapStrength: 0.34,
  /** How far a ring travels, as a fraction of the viewport's shorter side. */
  moveRadius: 0.16,
  tapRadius: 0.34,
  /** Ring thickness in CSS pixels at birth. Rings thin as they expand, the way
   *  a real wavefront does — a constant-width ring reads as a drawn circle. */
  bandWidth: 26,
  /** Minimum cursor travel in CSS pixels between spawns. Without it a slow drag
   *  lays down dozens of concentric rings in one spot, which stacks additively
   *  into a bright blob. */
  minSpacing: 42,
  /** Ceiling on simultaneous ripples. Not a performance guard — the cost is
   *  trivial — but an aesthetic one: past roughly this many, overlapping rings
   *  stop reading as ripples and start reading as noise. The oldest is dropped
   *  first, so the ceiling never shows up as a stall. */
  maxRipples: 14,
  /** Under `prefers-reduced-motion` the effect is reduced to this fraction of
   *  its alpha rather than removed — and only taps survive at all. */
  reducedScale: 0.35,
} as const;
