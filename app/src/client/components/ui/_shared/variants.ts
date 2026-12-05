export type Variant = "solid" | "outline" | "ghost" | "link" | "soft";
export type Color = "neutral" | "primary" | "destructive";

export const DEFAULT_VARIANT: Variant = "solid";
export const DEFAULT_COLOR: Color = "neutral";

/**
 * Press feedback.
 *
 * `--duration-control` (120ms) keeps this on the right side of the line between
 * "the control answered" and "the control is animating" — see DESIGN.md.
 *
 * The transition is enumerated rather than `transition-all` so it can carry
 * `transform` without also easing layout properties: an eased `width` on a
 * button whose label swaps to a spinner (the `loading` prop) reads as a stutter.
 *
 * `disabled:pointer-events-none` already blocks :active on disabled controls,
 * so no extra guard is needed there. `motion-reduce:` drops only the scale —
 * the colour transition is not a motion-sensitivity problem and removing it
 * would make every hover snap.
 */
const CONTROL_PRESS =
  "transition-[color,background-color,border-color,box-shadow,transform] " +
  "duration-[var(--duration-control)] ease-out " +
  "active:scale-[0.97] motion-reduce:active:scale-100";

/**
 * Base classes shared by Button and IconButton.
 * Ring width/offset live here; ring *color* lives per variant×color cell below
 * so tailwind-merge resolves to a single ring color.
 */
export const CONTROL_BASE =
  "inline-flex items-center justify-center whitespace-nowrap font-medium cursor-pointer " +
  `${CONTROL_PRESS} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 ` +
  "disabled:pointer-events-none disabled:opacity-50 disabled:cursor-not-allowed " +
  "[&_svg]:pointer-events-none [&_svg]:shrink-0";

/**
 * variant (style treatment) × color (intent) → Tailwind classes.
 * Tuned for the Hawkfolio navy/gold dark theme (see DESIGN.md):
 * neutral = bone-on-navy, primary = gold, destructive = loss red.
 */
export const VARIANT_COLOR: Record<Variant, Record<Color, string>> = {
  solid: {
    neutral:
      "bg-bone text-navy-deep hover:bg-white active:bg-bone-dim focus-visible:ring-bone/40 focus-visible:ring-offset-navy-deep",
    primary:
      "bg-gold text-navy-deep hover:bg-gold-glow active:bg-gold-deep focus-visible:ring-gold/50 focus-visible:ring-offset-navy-deep",
    destructive:
      "bg-loss text-navy-deep hover:bg-loss/90 active:bg-loss-deep focus-visible:ring-loss/50 focus-visible:ring-offset-navy-deep",
  },
  outline: {
    neutral:
      "border border-line-bright bg-transparent text-bone-dim hover:border-mute hover:text-bone hover:bg-navy-light active:bg-navy-lift focus-visible:ring-bone/30 focus-visible:ring-offset-navy-deep",
    primary:
      "border border-gold-deep bg-transparent text-gold hover:border-gold hover:bg-gold/10 active:bg-gold/15 focus-visible:ring-gold/40 focus-visible:ring-offset-navy-deep",
    destructive:
      "border border-loss-deep bg-transparent text-loss hover:border-loss hover:bg-loss/10 active:bg-loss/15 focus-visible:ring-loss/40 focus-visible:ring-offset-navy-deep",
  },
  ghost: {
    neutral:
      "text-mute hover:text-bone hover:bg-navy-light active:bg-navy-lift focus-visible:ring-bone/30 focus-visible:ring-offset-navy-deep",
    primary:
      "text-gold hover:bg-gold/10 active:bg-gold/15 focus-visible:ring-gold/40 focus-visible:ring-offset-navy-deep",
    destructive:
      "text-loss hover:bg-loss/10 active:bg-loss/15 focus-visible:ring-loss/40 focus-visible:ring-offset-navy-deep",
  },
  /* `active:scale-100` cancels the shared press step: `link` renders as inline
     text, and shrinking a run of type mid-sentence reads as a glitch rather
     than as a button going down. cn()'s tailwind-merge keeps the later one. */
  link: {
    neutral:
      "text-bone-dim underline-offset-4 hover:text-bone hover:underline active:scale-100 focus-visible:ring-bone/30 focus-visible:ring-offset-navy-deep",
    primary:
      "text-gold underline-offset-4 hover:text-gold-glow hover:underline active:scale-100 focus-visible:ring-gold/40 focus-visible:ring-offset-navy-deep",
    destructive:
      "text-loss underline-offset-4 hover:underline active:scale-100 focus-visible:ring-loss/40 focus-visible:ring-offset-navy-deep",
  },
  soft: {
    neutral:
      "bg-navy-light text-bone-dim hover:bg-navy-lift hover:text-bone active:bg-line focus-visible:ring-bone/30 focus-visible:ring-offset-navy-deep",
    primary:
      "bg-gold/12 text-gold hover:bg-gold/20 active:bg-gold/25 focus-visible:ring-gold/40 focus-visible:ring-offset-navy-deep",
    destructive:
      "bg-loss/12 text-loss hover:bg-loss/20 active:bg-loss/25 focus-visible:ring-loss/40 focus-visible:ring-offset-navy-deep",
  },
};

export function variantColorClasses(variant: Variant, color: Color): string {
  return VARIANT_COLOR[variant][color];
}
