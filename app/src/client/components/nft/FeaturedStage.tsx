'use client';

/**
 * One picture, held up and looked at, rotating slowly through a set.
 *
 * Used twice: on the gallery, where the set is collections, and on a
 * collection, where it is the pieces inside one. Both surfaces already fetched
 * everything this needs — the stage never reads anything of its own, which is
 * the property that makes it safe to put at the top of a page that costs a
 * chain read to load.
 *
 * ## What it deliberately does not show
 *
 * **No rarity, no traits.** Neither ledger's listing carries a trait table or a
 * rarity tier, so a "legendary" badge here would be this app inventing a fact
 * about someone's property.
 *
 * **No price.** Both pages carry the same disclaimer: a floor is a collection
 * number and not what any one piece is worth. Putting a figure on the hero
 * would contradict it at three times the type size. The caller passes a
 * subtitle, and no caller passes money into it.
 *
 * **No colour sampled from the artwork.** The Spotify-canvas effect wants the
 * image's own palette, and that is not reachable: the art is served by public
 * IPFS gateways with no CORS guarantee, so drawing it to a canvas taints the
 * canvas and `getImageData` throws. Rather than ship a colour thief that works
 * on some gateways and silently greys out on others, the ambient wash is
 * `fallbackArt()` — the same deterministic violet-and-gold gradient the grids
 * already use for missing art, seeded per item. It varies, it never clashes
 * with the accent, and it is honest about being decoration rather than
 * analysis.
 *
 * ## Motion
 *
 * One easing for everything, `cubic-bezier(0.22, 1, 0.36, 1)`, matching every
 * other entrance in the app. The crossfade is 600ms — slower than the 450ms
 * `fade-in` because this is a large surface and a hero that changes at list
 * speed reads as a glitch.
 *
 * Under `prefers-reduced-motion` the tilt and the incoming scale are dropped
 * and the change is an opacity crossfade only. Auto-rotation itself stays: it
 * is how the component shows you the set, not decoration on top of it.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, ChevronLeft, ChevronRight, Heart, Shuffle } from 'lucide-react';
import { Link } from 'react-router-dom';
import { IconButton } from '@/client/components/ui/IconButton';
import { NftImage } from '@/client/components/nft/NftImage';
import { fallbackArt } from '@/client/lib/collectionArt';
import { prefersReducedMotion } from '@/client/lib/motion';

/** How long each item holds the stage. */
const DWELL_MS = 5000;
/** The crossfade. Long enough to read as a dissolve, short enough not to drag. */
const FADE_MS = 600;
/** Maximum tilt in degrees. Past about 6° the art starts to look distorted. */
const TILT_DEG = 5;
/** Horizontal travel that counts as a swipe rather than a tap. */
const SWIPE_PX = 48;

/**
 * One thing the stage can show.
 *
 * Deliberately not `NftPiece` or `GalleryItem`. A collection and a piece are
 * different objects with different ids, different links and different words
 * underneath, and the stage has no business knowing which it has — the caller
 * flattens, which also means neither page's type can quietly grow a field this
 * component starts depending on.
 */
export interface StageItem {
  /** Stable identity: the react key, the seed, and the favourite handle. */
  id: string;
  imageUrl: string | null;
  title: string;
  /** One line under the title. Never a price. */
  subtitle: string | null;
  /** In-app route. Takes precedence over `href` when both are set. */
  to?: string;
  /** External link, e.g. an explorer. */
  href?: string;
}

/**
 * How much room the stage takes.
 *
 * `md` is the centrepiece: a page whose subject is the art. `sm` is a passing
 * mention on a page about something else — the overview, where the stage sits
 * between two panels of numbers and must not out-shout them. Only the picture
 * and the caption shrink; the controls stay at their existing hit size, because
 * a smaller context is not a reason to make a button harder to press.
 */
const SIZES = {
  md: { art: 'max-w-[26rem]', pad: 'gap-5 p-5 sm:p-6', title: 'text-lg' },
  sm: { art: 'max-w-[17rem]', pad: 'gap-4 p-4 sm:p-5', title: 'text-base' },
} as const;

export function FeaturedStage({
  heading,
  items,
  size = 'md',
  favourites,
  onToggleFavourite,
}: {
  heading: string;
  items: StageItem[];
  size?: keyof typeof SIZES;
  /** Ids the owner picked out. Omitted where the surface has no favourites. */
  favourites?: Set<string>;
  onToggleFavourite?: (id: string) => void;
}) {
  const scale = SIZES[size];
  /*
   * Items whose artwork actually resolved, falling back to all of them.
   *
   * A stage this size filled with the monogram stand-in is a worse centrepiece
   * than no centrepiece — the stand-in is designed to keep a 160px grid tile
   * from being an empty square, not to be looked at. But a set where nothing
   * resolved still deserves the view, so the fallback is the full list rather
   * than nothing.
   */
  const stage = useMemo(() => {
    const withArt = items.filter((item) => item.imageUrl);
    return withArt.length > 0 ? withArt : items;
  }, [items]);

  const [index, setIndex] = useState(0);
  /* The item on its way out. Held so both layers are mounted during the
     dissolve — a single keyed layer fades in over the backdrop, which is a
     fade, not a crossfade. */
  const [leaving, setLeaving] = useState<StageItem | null>(null);
  const [paused, setPaused] = useState(false);
  const [tilt, setTilt] = useState<{ x: number; y: number } | null>(null);

  /* Which items this visit has already put on the stage. A ref, not state:
     nothing renders from it, and writing it must not schedule a render. */
  const seen = useRef(new Set<string>());
  const reduced = prefersReducedMotion();

  /* The set can shrink under a filter — clamp rather than render nothing. */
  const safeIndex = index < stage.length ? index : 0;
  const current = stage[safeIndex];

  /**
   * The next item to show: uniform among those not yet seen this visit, and
   * only once every one of them has had a turn does the set reset.
   *
   * Plain `Math.random() * length` on a set of eight will show you the same
   * three for a minute and call it shuffle. Exhausting the list first is what
   * makes "featured" mean the collection rather than a sample of it. The
   * current item is excluded so a shuffle always visibly changes something.
   */
  const pickNext = useCallback(
    (from: number) => {
      if (stage.length < 2) return 0;

      let pool = stage.filter((item, i) => i !== from && !seen.current.has(item.id));
      if (pool.length === 0) {
        seen.current.clear();
        pool = stage.filter((_, i) => i !== from);
      }

      const chosen = pool[Math.floor(Math.random() * pool.length)];
      return stage.findIndex((item) => item.id === chosen.id);
    },
    [stage]
  );

  const goTo = useCallback(
    (next: number) => {
      setIndex((from) => {
        if (next === from) return from;
        setLeaving(stage[from] ?? null);
        seen.current.add(stage[next].id);
        return next;
      });
    },
    [stage]
  );

  const shuffle = useCallback(() => goTo(pickNext(safeIndex)), [goTo, pickNext, safeIndex]);
  const step = useCallback(
    (delta: number) => goTo((safeIndex + delta + stage.length) % stage.length),
    [goTo, safeIndex, stage.length]
  );

  /* Mark the opening item seen, so the first shuffle does not offer it back. */
  useEffect(() => {
    if (current) seen.current.add(current.id);
  }, [current]);

  /* Clear the outgoing layer once it has finished dissolving. Unmounting it is
     what stops a stack of dead images accumulating behind the stage. */
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => setLeaving(null), FADE_MS);
    return () => window.clearTimeout(timer);
  }, [leaving]);

  /*
   * Auto-rotation. Paused on hover and focus, and paused while the tab is
   * hidden — a hero rotating in a background tab is burning gateway requests to
   * show nobody anything, and it would also mean returning to the tab mid-fade.
   */
  useEffect(() => {
    if (paused || stage.length < 2) return;
    if (typeof document !== 'undefined' && document.hidden) return;

    const timer = window.setTimeout(() => goTo(pickNext(safeIndex)), DWELL_MS);
    return () => window.clearTimeout(timer);
  }, [paused, stage.length, safeIndex, goTo, pickNext]);

  /* Re-arm when the tab comes back, since the effect above bailed while hidden. */
  const [, forceTick] = useState(0);
  useEffect(() => {
    const onVisible = () => forceTick((n) => n + 1);
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  /*
   * Warm the next candidate's bytes before it is shown.
   *
   * The art is hundreds of KB off a public gateway, so without this every
   * transition dissolves to the monogram stand-in and then pops. `new Image()`
   * rather than a hidden <img>: nothing needs to be in the tree, and the HTTP
   * cache is what the next render actually reads from.
   *
   * Speculative by nature — the pick at rotation time may differ, and the
   * request is simply wasted when it does. One image-sized request per five
   * seconds is a fair price for never showing a flash of placeholder.
   */
  useEffect(() => {
    if (stage.length < 2 || typeof Image === 'undefined') return;
    const candidate = stage[pickNext(safeIndex)];
    if (!candidate?.imageUrl) return;
    const warm = new Image();
    warm.referrerPolicy = 'no-referrer';
    warm.src = candidate.imageUrl;
  }, [safeIndex, stage, pickNext]);

  /* Swipe. Pointer events rather than touch events so a trackpad drag works
     too; the threshold is what separates it from the tap that follows the
     link. */
  const swipeFrom = useRef<number | null>(null);

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (reduced || event.pointerType !== 'mouse') return;
    const rect = event.currentTarget.getBoundingClientRect();
    setTilt({
      x: (event.clientY - rect.top) / rect.height - 0.5,
      y: (event.clientX - rect.left) / rect.width - 0.5,
    });
  };

  if (!current) return null;

  const wash = fallbackArt(current.id.toLowerCase(), current.title);
  const isFavourite = favourites?.has(current.id) ?? false;

  /* The picture and the title both link to the same place, so the link shape is
     decided once rather than twice. An in-app route must be a react-router
     `Link` and an explorer must be a plain anchor — rendering a route through
     an anchor would full-reload the app. */
  const link: { kind: 'route'; to: string } | { kind: 'external'; href: string } | null =
    current.to
      ? { kind: 'route', to: current.to }
      : current.href
        ? { kind: 'external', href: current.href }
        : null;

  const artwork = (
    <NftImage
      url={current.imageUrl}
      alt={current.title}
      seed={current.id.toLowerCase()}
      name={current.title}
    />
  );

  return (
    <section
      className="animate-rise relative overflow-hidden rounded-xl border border-line bg-navy"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => {
        setPaused(false);
        setTilt(null);
      }}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
    >
      {/*
        The ambient wash: the item's seeded gradient, blown up and blurred well
        past legibility so it reads as light coming off the stage rather than as
        a second picture behind it. Overscaled because a blur of this radius
        pulls transparent edges inward and would otherwise leave a pale rim.
      */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -inset-24 opacity-40 blur-3xl transition-opacity"
        style={{ background: wash.background, transitionDuration: `${FADE_MS}ms` }}
      />
      {/* Sunk back toward the page ground, so caption type keeps its contrast
          over whatever the wash is doing underneath. */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-navy-deep/55" />

      <div className={`relative flex flex-col ${scale.pad}`}>
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 className="text-base font-semibold text-bone">{heading}</h2>
          <span className="num text-[11px] text-faint">
            {safeIndex + 1} of {stage.length}
          </span>
        </div>

        {/*
          The stage. A square, because both ledgers' art is square in practice
          and a wide crop would cut the subject out of it. Capped rather than
          full-bleed: past about 26rem the art stops being a centrepiece and
          starts being a scroll.
        */}
        <div
          className={`relative mx-auto w-full ${scale.art}`}
          style={{ perspective: '1200px' }}
          onPointerMove={onPointerMove}
          onPointerDown={(event) => {
            swipeFrom.current = event.clientX;
          }}
          onPointerUp={(event) => {
            const from = swipeFrom.current;
            swipeFrom.current = null;
            if (from === null) return;
            const travel = event.clientX - from;
            if (Math.abs(travel) >= SWIPE_PX) step(travel < 0 ? 1 : -1);
          }}
        >
          <div
            className="relative aspect-square overflow-hidden rounded-lg border border-line-bright/70 bg-navy-light"
            style={{
              transform: tilt
                ? `rotateX(${-tilt.x * TILT_DEG}deg) rotateY(${tilt.y * TILT_DEG}deg)`
                : undefined,
              /* `--duration-control` is for a surface answering a press. A
                 tilt tracking a cursor across 26rem needs longer or it reads
                 as jitter, so this is the one control-adjacent transition that
                 is not 120ms. Still the app's single easing. */
              transition: 'transform 280ms cubic-bezier(0.22, 1, 0.36, 1)',
            }}
          >
            {/* The outgoing item, fading under the incoming one. */}
            {leaving && leaving.id !== current.id && (
              <div
                key={`leaving-${leaving.id}`}
                aria-hidden="true"
                className="absolute inset-0"
                style={{
                  animation: `fade-in ${FADE_MS}ms cubic-bezier(0.22,1,0.36,1) reverse both`,
                }}
              >
                <NftImage
                  url={leaving.imageUrl}
                  alt=""
                  seed={leaving.id.toLowerCase()}
                  name={leaving.title}
                />
              </div>
            )}

            <div
              key={current.id}
              className="absolute inset-0"
              style={{
                animation: reduced
                  ? `fade-in ${FADE_MS}ms cubic-bezier(0.22,1,0.36,1) both`
                  : `tile-in ${FADE_MS}ms cubic-bezier(0.22,1,0.36,1) both`,
              }}
            >
              {link?.kind === 'route' ? (
                <Link
                  to={link.to}
                  className="block size-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold"
                >
                  {artwork}
                </Link>
              ) : link?.kind === 'external' ? (
                <a
                  href={link.href}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="block size-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold"
                >
                  {artwork}
                </a>
              ) : (
                artwork
              )}
            </div>
          </div>

          {/*
            Rotation progress. `bar-grow` is the app's existing scaleX keyframe,
            re-timed to the dwell and run linear — an eased progress bar lies
            about how much time is left. Keyed on the index so it restarts with
            each item, and frozen rather than hidden while paused, so the bar
            shows where the rotation was interrupted.
          */}
          {stage.length > 1 && (
            <div className="mt-2 h-px w-full overflow-hidden bg-line" aria-hidden="true">
              <div
                key={safeIndex}
                className="animate-bar-grow h-full origin-left bg-gold/70"
                style={{
                  animationDuration: `${DWELL_MS}ms`,
                  animationTimingFunction: 'linear',
                  animationPlayState: paused ? 'paused' : 'running',
                }}
              />
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
          {/* Caption. The item's own name is the only large type here; the line
              under it is a reminder, not a heading, because the page title six
              lines up already said where you are. */}
          <div className="min-w-0">
            {link?.kind === 'route' ? (
              <Link
                to={link.to}
                className={`group flex items-center gap-1.5 ${scale.title} font-semibold text-bone transition-colors duration-(--duration-control) hover:text-gold`}
              >
                <span className="truncate">{current.title}</span>
                <ChevronRight
                  className="size-4 shrink-0 text-faint transition-colors duration-(--duration-control) group-hover:text-gold"
                  aria-hidden="true"
                />
              </Link>
            ) : link?.kind === 'external' ? (
              <a
                href={link.href}
                target="_blank"
                rel="noreferrer noopener"
                className={`group flex items-center gap-1.5 ${scale.title} font-semibold text-bone transition-colors duration-(--duration-control) hover:text-gold`}
              >
                <span className="truncate">{current.title}</span>
                <ArrowUpRight
                  className="size-4 shrink-0 text-faint transition-colors duration-(--duration-control) group-hover:text-gold"
                  aria-hidden="true"
                />
              </a>
            ) : (
              <p className={`truncate ${scale.title} font-semibold text-bone`}>{current.title}</p>
            )}
            {current.subtitle && (
              <p className="mt-0.5 truncate text-xs text-mute">{current.subtitle}</p>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {/*
              The heart, separated from the transport controls by a hairline:
              those three change what you are looking at, this one changes
              something about the item itself. Gold when set, because it is a
              state the owner put there — the same reason the action ticks on
              the flight path are gold.

              Filled and scaled on the same 120ms control duration as every
              other press in the app. No burst, no particles: this is a
              bookmark, not an achievement.
            */}
            {onToggleFavourite && (
              <IconButton
                aria-label={isFavourite ? 'Remove from favourites' : 'Add to favourites'}
                aria-pressed={isFavourite}
                size="sm"
                onClick={() => onToggleFavourite(current.id)}
              >
                <Heart
                  className={`size-4 transition-all duration-(--duration-control) ${
                    isFavourite ? 'scale-110 fill-current text-gold' : 'scale-100'
                  }`}
                />
              </IconButton>
            )}

            {stage.length > 1 && (
              <>
                {onToggleFavourite && (
                  <span className="mx-1 h-4 w-px bg-line" aria-hidden="true" />
                )}
                <IconButton aria-label="Previous" size="sm" onClick={() => step(-1)}>
                  <ChevronLeft className="size-4" />
                </IconButton>
                <IconButton aria-label="Shuffle" size="sm" onClick={shuffle}>
                  <Shuffle className="size-4" />
                </IconButton>
                <IconButton aria-label="Next" size="sm" onClick={() => step(1)}>
                  <ChevronRight className="size-4" />
                </IconButton>
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
