# Design Style Guide — hawkfolio

> **your view from above**

Hawkfolio is a unified portfolio tracker for crypto, stocks, and NFTs, built on
the belief that **visualization, not just aggregation**, is what makes wealth
legible. Every asset class is treated as equally first-class, giving people one
clear, elevated view of everything they own.

Voice: **watchful, clear, premium, unified.**

This file is the durable design brief, derived from the Hawkfolio brand kit.
`src/client/index.css` (Tailwind v4, configured CSS-first via `@theme`) is where
these decisions live as code. Read this before any UI work and keep the two in
sync.

## Brand Marks

- `src/client/components/HawkMark.tsx` — the mark, inline SVG. **An ascending
  candlestick chart resolving into a wing in flight:** wicks and bodies form the
  wingtip feathers; the final candle's high sweeps into the beak.
- `src/client/assets/favicon.svg` — same mark, but carrying its own navy tile so
  it reads against any browser chrome.

Rules from the kit, non-negotiable:

- **Minimum size 24px.** Below that the wick strokes and the beak notch stop
  resolving. `HawkMark` is rendered at `size-6` in the header for exactly this
  reason.
- **Clear space = the mark's own height** on all sides.
- **Navy, white, gold, or mono only.** The mark draws with `currentColor`
  throughout, so `text-gold` / `text-bone` is all you ever need. Never recolor
  outside the palette, never stretch or rotate.
- **Never gold text on white** — it fails contrast.

Wordmark: **lowercase always** (`hawkfolio`, never `Hawkfolio` as a logotype),
weight 700, `tracking-[-0.02em]`. This is why `seoConfig.siteName` is lowercase.
In running prose the product may be capitalised normally ("Hawkfolio reads the
balances"); as a *mark* it is lowercase.

## Aesthetic Direction

**Altitude / instrument panel.** Deep structural navy surfaces, warm bone type,
and a single gold accent. The reference points are aviation instrumentation and
precision optics — not fintech marketing pages, not SaaS dashboards.

Principles:

- **Dark by default, no light mode.** The kit names a warm light surface
  (`#F1EFE8`) for future marketing use; the app itself is navy throughout so
  color carries meaning instead of competing with a white page.
- **One accent.** Gold is the *only* decorative accent, and it means
  "interactive, active, or brand." Nothing else may be gold — in particular
  **gains are green, never gold**, or every rising number would look like a link.
- **Asset-class hues are functional only.** Teal / steel / violet are reserved
  *exclusively* for asset-class identity (crypto / stocks / NFTs) so a color
  always means the same thing. They deliberately sit far from gold in hue so a
  class chip never reads as an accent.
- **Data is typeset, not decorated.** Every figure is monospace with tabular
  figures so columns align and values don't jitter on refresh.
- **Restraint over gradient.** No purple-blue gradients, no glassmorphism, no
  drop shadows on dark. Depth comes from surface steps + 1px hairlines.

## Color Palette

Surfaces. The kit names two navies (`#0C2340` structural, `#152D4D` cards on
navy); `navy-deep` and `navy-lift` are interpolated from them to give the app a
full elevation ladder. Each step is a real elevation level — don't invent
in-between values.

| Token                 | Value     | Usage                                   |
| --------------------- | --------- | --------------------------------------- |
| `--color-navy-deep`   | `#071A2E` | Page background (via `.shell-bg`)       |
| `--color-navy`        | `#0C2340` | **Kit structural navy.** Headers, nav   |
| `--color-navy-light`  | `#152D4D` | **Kit card navy.** Cards, inputs, hover |
| `--color-navy-lift`   | `#1E3A61` | Chips, active/pressed states            |
| `--color-line`        | `#1B3556` | Default hairline borders                |
| `--color-line-bright` | `#294B75` | Hover/focus borders, scrollbar thumb    |

Text (`bone` is the kit's `text-on-navy`, `mute` its `text-on-navy-muted`):

| Token              | Value     | Usage                                    |
| ------------------ | --------- | ---------------------------------------- |
| `--color-bone`     | `#F4EFE0` | Primary text, headings, key figures      |
| `--color-bone-dim` | `#D5CDB8` | Secondary text                           |
| `--color-mute`     | `#B7AA85` | Labels, captions, table headers          |
| `--color-faint`    | `#7E7457` | Disabled, eyebrows, placeholders         |

Signal:

| Token                | Value     | Usage                                     |
| -------------------- | --------- | ----------------------------------------- |
| `--color-gold`       | `#D4AF37` | **Brand accent.** Primary actions, active states, focus rings, highlights |
| `--color-gold-deep`  | `#C9A227` | Kit's chart-line gold; low-emphasis fills |
| `--color-gold-glow`  | `#E8CC72` | Hover brightening                         |
| `--color-gain`       | `#79A836` | Gains                                     |
| `--color-gain-deep`  | `#3B6D11` | **Kit success.** Low-emphasis fills       |
| `--color-loss`       | `#DE6A62` | Losses, destructive intent                |
| `--color-loss-deep`  | `#A32D2D` | **Kit danger.** Low-emphasis fills        |

> **Documented deviation.** The kit's `success #3B6D11` and `danger #A32D2D` are
> specified for *light* surfaces. On navy they measure **2.5:1** and **2.2:1** —
> both fail WCAG AA for text. `gain` / `loss` keep the kit's hues but raise
> lightness to ~5.6:1 and ~4.8:1; the originals are retained as the `-deep`
> steps for fills and borders, where contrast rules don't apply. Gold on navy
> measures **7.5:1** and needs no adjustment.

Asset classes (functional only — never use these as decoration):

| Token                  | Value     | Class                 |
| ---------------------- | --------- | --------------------- |
| `--color-class-crypto` | `#35BFA4` | Crypto                |
| `--color-class-stock`  | `#8FB4E8` | Stocks                |
| `--color-class-nft`    | `#BE8CF2` | NFTs                  |
| `--color-class-other`  | `#8A93A8` | Cash / other / manual |

These hexes are mirrored in `src/client/lib/assetClasses.ts` for chart fills
(Recharts needs literal values, not classes) — keep the two in sync.

## Typography

The kit calls for a **neutral system sans in two weights (400 / 700)**, not an
expressive display face. One family therefore carries both display and body:

- **`Manrope`** (`font-display` *and* `font-sans`): headings, page titles, the
  hero net-worth figure, and all UI text. `h1–h4` get weight 700 and the kit's
  `-0.02em` tracking globally, so headings and the wordmark share one voice.
  That rule lives in `@layer base` so a `font-medium` / `font-semibold` utility
  on a specific heading still wins — unlayered CSS would outbid every utility.
- **`IBM Plex Mono`** (`font-mono`): every monetary value, quantity, percentage,
  ticker, and address. Apply via the `.num` utility class, which also sets
  `font-variant-numeric: tabular-nums`.

Rule: **if it's a number the user compares, it gets `.num`.** Labels stay in
Manrope; figures stay in Plex Mono.

Both are loaded from Google Fonts at the top of `index.css`. Inter, Roboto, and
Arial are explicitly avoided.

### Case

**Sentence case everywhere. Never Title Case, never ALL CAPS.** This is a copy
rule, and it is enforced by convention rather than CSS — there is deliberately no
`text-transform` in the base layer to fall back on.

Consequences to respect:

- Eyebrow / section micro-labels use **size, weight, and color** for hierarchy
  (`text-xs font-medium text-faint`), never `uppercase tracking-[0.18em]`.
- The one permitted `uppercase` in the app is the ticker `<Input>` in
  `AddHoldingDialog`. A ticker is *data* — BTC, AAPL — not copy.
- Headings are "Largest class", not "Largest Class".

## Spacing & Radius

- Spacing uses Tailwind's default 4px scale. Panel padding is `p-5` (mobile) /
  `p-6` (desktop); related items are `gap-3`, sections are `gap-6`/`gap-8`.
- Radius scale comes from the kit (`sm 8` · `md 10` · `lg 12` · `pill 999`):
  `--radius-sm 8px` (chips, badges) · `--radius-md 10px` (buttons, inputs) ·
  `--radius-lg 12px` (cards, panels) · `--radius-xl 16px` (hero panels) ·
  `--radius-2xl 22px` (modals) · `--radius-pill 999px` (hairline meters, fully
  round chips). `xl`/`2xl` extend the kit's ladder for large surfaces it doesn't
  name; `pill` is the kit's own value.
- Borders are always 1px, `border-line`, brightening to `border-line-bright` on
  hover or focus.

## Motion & Animation

Defined as `@theme` `--animate-*` utilities in `index.css`:

| Utility               | Use for                                                     |
| --------------------- | ----------------------------------------------------------- |
| `animate-fade-in`     | Panels, overlay backdrops, value refreshes                  |
| `animate-rise`        | Primary entrance: fade + 14px upward slide                  |
| `animate-slide-down`  | Dropdowns, popovers, dialogs                                |
| `animate-bar-grow`    | Allocation bars / meters (`scaleX` from 0, `origin-left`)    |
| `animate-tile-in`     | Treemap tiles: settle in from 0.9 scale so a drill-down reads as a zoom |
| `animate-breathe`     | Live-price pulse dot, "syncing" indicators                   |
| `animate-sheen`       | Skeleton loading shimmer                                     |
| `animate-value-flash` | One-shot: a figure changed on a background refetch            |

Stagger lists and card grids with the `.stagger-1` … `.stagger-5` delay helpers
paired with `animate-rise`. Interactive elements always carry an explicit
`transition-colors`/`transition-all duration-200`. Hovers brighten borders and
lift text one step (e.g. `text-bone-dim` → `text-bone`); they never move layout.

### Arriving vs. changing

Charts get two distinct behaviours, and conflating them makes the data lie.

**Arriving** is an entrance and can be staggered: a ring sweeps its arcs out of
the track in sequence, a treemap settles its tiles in. That reads as the
instrument spinning up.

**Changing** is not an entrance. The same marks are still on screen and they are
*moving* — so they move together, unstaggered and faster. A staggered update
implies the segments changed one after another, which is a claim about the data
that isn't true.

`lib/ringMotion.ts` holds this for both allocation rings. `useRingDraw` walks a
ring `hidden → sweep → live`; `arcTransition` returns the entrance transition
(780ms, staggered) while sweeping and the change tween (520ms, no delay) once
live. Its settle time must be a constant upper bound, never derived from the arcs
on screen — a settle time that changes with the data would restart the entrance
on every sync.

Both `stroke-dasharray` *and* `stroke-dashoffset` must be transitioned for a
change. Transitioning only the array is what makes a ring look like it snaps: the
arc's length eases while its leading edge jumps to the new angle.

Under `prefers-reduced-motion` the geometry snaps outright — same contract as
`useCountUp` — but hover swell and dimming stay, because a response to the
reader's own pointer is not unsolicited motion.

### Direct manipulation

`--duration-control` (120ms) is the one duration for anything that answers the
cursor: hover brightening, press. Under ~150ms on purpose — past that a control
reads as animating rather than responding. Two consumers, and they should stay
the only two:

- **Controls.** `CONTROL_BASE` in `components/ui/_shared/variants.ts` gives every
  `Button` and `IconButton` an enumerated colour/border/transform transition plus
  `active:scale-[0.97]`. The `link` variant cancels the scale — it renders as
  inline text. Not `transition-all`: easing `width` makes the `loading` spinner
  swap stutter.
- **Panels.** The `panel-interactive` utility (one step up the surface ramp and
  one up the hairline, `active:scale(0.995)`). **Opt-in only** — apply it to
  `<Card interactive>` or a hand-rolled panel *only when the whole panel is
  clickable*. A panel that brightens and then does nothing is a false affordance.

### Marking a change vs. animating a number

`animate-value-flash` flashes an inset gold hairline and a faint gold wash behind
a figure that changed under the user while they were reading it. It exists
because `lib/useCountUp.ts` forbids counting between two real readings — the
number must jump. The flash says *where* the change landed without asserting
anything about the value.

Drive it with `useValueFlash(value)` from `lib/valueFlash.ts`, which fires only
on a genuine change: never on first paint, never on entering or leaving "no
value", never when a refetch returns the same reading, and never under
`prefers-reduced-motion`. Remount the flashing element on the returned
`flashKey` — re-adding an animation class to a live element does not restart it.

This is the one sanctioned use of gold on a data event, and it is sanctioned
because it is transient: 1.1s of gold cannot be mistaken for a link, whereas a
persistent gold border could. It never carries direction — gain and loss stay
green and red on the delta chips beside it. Flash the **container**, never the
glyphs, and give the container padding: a flash tight to the type reads as a
rendering fault.

### Owning more vs. being worth more

`animate-absorb` is the delta chip beside the net-worth headline: it surfaces on
the label's line, holds long enough to read, then drifts down into the figure and
fades. One animation rather than an enter and a leave, because the chip does not
dismiss itself — it is absorbed into the number it describes.

Two rules keep it honest, and both are enforced upstream of the CSS:

- It fires **only on composition changes** — a position entered, left, or had its
  quantity corrected by hand. A price tick produces no chip. The server decides
  this by identity (`server/portfolio/composition.ts`), not by watching the total.
- Its figure is **attributable to that one event**, never a difference of two
  net-worth readings. Same principle as `lib/useCountUp.ts`: no number on screen
  that isn't a fact about something real.

Tone is `text-gain` or `text-loss`, with `border-current/40 bg-current/10` so the
chip's own surface follows its tone without new tokens. Not gold: this is data,
not brand. Wording comes from `lib/compositionChip.ts` and always carries a verb
("+$2,340 added", "$1,120 removed", "1 position corrected") — a bare amount next
to a headline is ambiguous with a market move. When nothing in the event could be
priced, it counts positions rather than printing `$0.00`.

### The mark's one moment

`animate-soar` lifts the navigation mark a few pixels, twice, and settles;
`animate-wingbeat` dims the wingtip in phase with it. Both are one-shot, both are
2s, and both are neutralised under `prefers-reduced-motion`.

It is a **lift, never a rotation or a scale.** The brand rules above forbid
stretching or rotating the mark and a celebration does not relax them, so vertical
movement plus a `currentColor` opacity beat is the entire vocabulary available.
Nothing here introduces a colour.

It fires at most **once per milestone per user, ever** — the record is server-side
(`server/portfolio/milestones.ts`), so a reload, a second tab, a different device or
a cleared browser all get nothing. The set of milestones is closed and enumerated in
`shared/milestones.ts`. The whole feature is off with `portfolio.milestoneMoments`
set false.

**A once-ever moment is only spent once it has been seen.** Reading the milestone
does not claim it; `confirmMilestone` does, and the client calls that only after the
animation has begun playing on a visible page (`document.hidden` gates it). The first
version claimed on read, and a background tab consumed one before any user saw it. If
you ever fold the write back into the read for tidiness, you are reintroducing that
bug.

### Something new arriving

`animate-arrival-sweep` draws a 1px gold hairline across the top of the app, left to
right, once, then fades it. It plays when a position, wallet or exchange **joins** the
portfolio — never on a removal, a disconnection or a hand-corrected quantity.
`isArrival` in `shared/portfolioEvents.ts` is the arbiter, and it requires both an
additive kind and at least one position actually entering.

Gold is correct for this under the one-accent rule: it marks the user's own action
landing, which is interactive feedback. It carries **no figure and no gain/loss
tone**, so it cannot be read as a data signal — that job belongs to the chip below.

Unlike the mark's moment, this one **repeats**, because acquiring something is a good
moment every time you do it. The two must stay separate: the mark's lift is
once-in-a-lifetime, and reusing it here would spend its meaning.

## Zero states

A zero state is not an error and not a loading state. It is an instrument that is
working and has nothing to plot yet, and it should look like it belongs to the
same panel family as a populated screen.

Use `components/EmptyState.tsx` for any data-driven "nothing here yet" case.
It carries the conventions so individual pages don't re-invent them:

- **Dashed hairline** (`border border-dashed border-line`) on `bg-navy/60` — the
  app's existing "this frame is reserved, not broken" signal. Solid borders are
  for frames that hold something.
- **A `size-12` mark tile** drawn entirely in `currentColor` (border, wash and
  glyph), so tinting is one decision and cannot leave the palette. Default tone
  is `brand` (gold — "the app has nothing at all yet"). Pass an `AssetClass` tone
  only when the zero state belongs to exactly one class, where the hue carries
  the same functional meaning it does in the allocation ring. Never a class hue
  for decoration.
- **HawkMark by default**, at `size-6` (its 24px floor). Pass a Lucide `icon`
  when the panel is about one feature rather than the whole app.
- **Copy**: sentence-case title of a few words, then one or two sentences saying
  what *will* appear here and what the reader does to make that happen. Never
  just "no data" — a bare negation tells the reader nothing they can act on.
- **At most one action.** Two would make it a menu. A filtered-empty list gets
  no action at all: that emptiness is the reader's own doing and needs no
  onboarding.
- **`EmptyPlot`** — a local inline SVG of a dashed baseline with three ascending
  ticks that stop short of carrying a value. `currentColor` only, `aria-hidden`.
  It echoes the mark's ascending candles on purpose.

Pages that predate this component and already read in-brand (`AllocationPage`,
`XprPage`, `HomePage`, `GalleryPage`, `HistoryPage`) keep their bespoke states;
convert them only if they're being touched anyway.

## Third-party imagery (NFT artwork)

The gallery is the one surface where images we don't control sit inside the
palette. Rules:

- **Never let arbitrary artwork carry text.** Numbers and labels sit on their own
  `from-navy-deep via-navy-deep/85 to-transparent` scrim, so legibility does not
  depend on what the image looks like.
- **Artwork is never recoloured, tinted, or blended.** The treemap tints tiles
  because a tile *is* a value; a picture is a picture. A hairline in `gold`
  encodes weight instead.
- **Missing artwork gets generated art, not a broken tile.** `lib/collectionArt.ts`
  hashes the slug (FNV-1a) and varies only *geometry* — two radial-gradient
  positions and a banding angle — over a fixed `class-nft` violet + `gold` wash on
  `navy-light → navy-deep`. **Do not hash to a hue.** Random hues would look
  livelier and would break the rule that a colour always means one thing.
- Collection avatars from OpenSea are ~400px squares and ignore resize params, so
  tiles use `object-cover` on `aspect-square` and don't ask for a larger source.
- **IPFS artwork (wallet-synced NFTs) is a different animal.** These are the raw
  full-resolution pieces, not thumbnails — one measured **4.9 MB** — and there is
  no resize parameter to ask for less. Same `object-cover` treatment, so it looks
  identical, but never render these at more than one tile per piece and never
  render a synced grid without `loading="lazy"`. If the grid ever feels heavy, the
  fix is a resizing proxy, not larger tiles.
- **A synced tile must not borrow a manual tile's confidence signals.** No
  verified badge (the XRP Ledger has no safelist), no gold share hairline (the
  value is self-reported, so it has no honest share of anything), and no gain
  colour. It gets a provenance line naming the wallet instead.
- **"Named but no artwork" is a different state from "unidentified", and the
  copy must say so.** A tile reading *3DAPES* over generated art is a good tile;
  a tile reading *Collection 0000813…* over generated art is a failure. They
  look nearly identical in the grid, which is exactly why the note above the
  grid counts them separately. Never fold both into one "N tiles need artwork"
  number — it makes a solved problem look unsolved.
- **When artwork is known to be gone, don't request it.** If the indexer says a
  CID is unpinned, the tile renders generated art immediately rather than
  hanging on a doomed fetch and falling back a few seconds later. A slow
  fallback reads as a bug; an instant one reads as a design.
- **A put-away tile is dimmed, not removed from the language.** Hidden
  collections render at `opacity-40 grayscale` and lift to full colour on hover.
  Two reasons: they must stay visibly distinct from the ones you kept (otherwise
  "show hidden" looks like it did nothing), and you have to be able to see what
  you're bringing back before you click. Never hide a tile by shrinking it — the
  grid rhythm is the whole point of the page.
- **Destructive-sounding words for a non-destructive act are a lie.** The copy
  is "put away" / "bring back", never "remove" or "delete". Nothing is deleted:
  the pieces are still held, still counted in the totals above the grid, and the
  note says so explicitly. An empty grid gets a dashed panel rather than the
  empty state, because "you own nothing" is the wrong message.

## Hand-synced values

Design tokens that can't be Tailwind classes, and therefore drift silently:

- `src/client/index.tsx` — `react-hot-toast` styles inline (JS object).
- `src/client/lib/assetClasses.ts` — Recharts fills.
- `src/client/components/portfolio/NetWorthRiver.tsx` — SVG stroke literals.
- `src/client/index.html` — `theme-color` meta (navy, so mobile browser chrome
  matches the shell instead of flashing white).
- `src/client/lib/collectionArt.ts` — `rgba()` literals for the fallback NFT
  tiles (violet `class-nft` + `gold`, on `navy-light`/`navy-deep`).

When the palette moves, update all five.
