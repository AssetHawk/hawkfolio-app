/**
 * Cursor-reactive disturbance in the app's background.
 *
 * **On "distortion".** A canvas cannot refract the DOM painted behind it —
 * there is no way to read those pixels back, so a true distortion mesh would
 * require rendering the whole app into WebGL. What this draws instead is
 * additive ring waves *into* the background stack: light spreading across
 * instrument glass, in the same palette as the shell's own layers. The read is
 * "the surface responded", which is the intent, without pretending to a
 * refraction that isn't available.
 *
 * **Why 2D canvas and not WebGL.** The whole frame is a handful of stroked
 * arcs, which the 2D context rasterises on the GPU anyway. WebGL would buy a
 * fragment shader's worth of headroom for a cost — context loss handling, a
 * program to compile, a second code path when the context is refused — that
 * this workload never comes close to needing. If the effect ever grows into
 * per-pixel displacement, that is the point to switch, not before.
 *
 * **What keeps it cheap.** One canvas, one rAF loop, and — the part that
 * actually matters — *the loop is not always running*. It starts when the first
 * ripple is spawned and stops itself the frame after the last one dies, so an
 * idle cursor costs nothing at all. Pointer moves are coalesced: the handler
 * only records a position, and at most one ripple is spawned per frame, so a
 * flung cursor produces the same work as a slow one.
 *
 * Mounted once, inside the shell — see Page. Tuning lives in
 * `lib/rippleConfig.ts`, not here.
 */

import { useEffect, useRef } from 'react';
import { prefersReducedMotion } from '@/client/lib/motion';
import { RIPPLE_CONFIG } from '@/client/lib/rippleConfig';

type Ripple = {
  /** CSS pixels, viewport-relative. The canvas is fixed, so these need no
   *  scroll correction — which is also why the effect cannot drift out of
   *  register during a scroll. */
  x: number;
  y: number;
  bornAt: number;
  lifetimeMs: number;
  strength: number;
  maxRadius: number;
};

/** easeOutCubic. A wavefront leaves fast and settles slowly; linear expansion
 *  reads as a mechanical sweep rather than something displaced. */
function easeOut(t: number) {
  return 1 - Math.pow(1 - t, 3);
}

export default function RippleBackground() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  /* All mutable state lives in refs and never reaches React. A ripple is not
     application state: re-rendering the tree at 60fps to move some light
     around would be the single most expensive thing this app does, and it
     would re-render every panel on the page as a side effect. The component
     renders exactly once. */
  const ripples = useRef<Ripple[]>([]);
  const frame = useRef<number | null>(null);
  const lastSpawn = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const context = canvas.getContext('2d');
    /* A refused 2D context is vanishingly rare but not impossible (some
       hardened browser configurations). Bailing leaves an empty fixed layer
       that affects nothing, which is the correct degradation for decoration. */
    if (!context) return;

    /* Read once on mount rather than per event: this drives *which listeners
       are attached at all*, and a reader who changes the OS setting mid-session
       gets the new behaviour on the next navigation. Matching the CSS
       precedent, which likewise only re-evaluates on load. */
    const reduced = prefersReducedMotion();

    let width = 0;
    let height = 0;

    /* Backing store in device pixels, coordinate space in CSS pixels. Capped at
       2x: beyond that a 3x phone is rasterising four times the pixels for a
       soft gradient nobody can resolve. */
    const resize = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.floor(width * ratio);
      canvas.height = Math.floor(height * ratio);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
    };

    resize();

    const draw = () => {
      const now = performance.now();
      const [r, g, b] = RIPPLE_CONFIG.rgb;

      context.clearRect(0, 0, width, height);

      /* Additive, so overlapping rings brighten where they cross — the one
         place this reads unmistakably as waves rather than as circles. */
      context.globalCompositeOperation = 'lighter';

      const alive: Ripple[] = [];

      for (const ripple of ripples.current) {
        const age = (now - ripple.bornAt) / ripple.lifetimeMs;
        if (age >= 1) continue;
        alive.push(ripple);

        const progress = easeOut(age);
        const radius = progress * ripple.maxRadius;
        if (radius <= 0.5) continue;

        /* Fades as the square of remaining life, not linearly: the energy is
           spreading over a circumference that grows with the radius, so a
           linear fade leaves a ring that is still clearly visible at the
           moment it is deleted, which shows up as a blink. */
        const remaining = 1 - age;
        const alpha = ripple.strength * remaining * remaining;
        if (alpha <= 0.002) continue;

        context.strokeStyle = `rgba(${r}, ${g}, ${b}, ${alpha})`;
        context.lineWidth = RIPPLE_CONFIG.bandWidth * (1 - progress * 0.55);
        context.beginPath();
        context.arc(ripple.x, ripple.y, radius, 0, Math.PI * 2);
        context.stroke();
      }

      ripples.current = alive;
      context.globalCompositeOperation = 'source-over';

      if (alive.length > 0) {
        frame.current = requestAnimationFrame(draw);
      } else {
        /* Nothing left to animate. Releasing the loop rather than spinning on
           an empty list is what makes an idle page genuinely idle — a rAF that
           never stops keeps the compositor awake and, on a laptop, shows up in
           the battery. One last clear has already run above, so the canvas is
           blank when the loop lets go. */
        frame.current = null;
      }
    };

    const start = () => {
      if (frame.current === null) frame.current = requestAnimationFrame(draw);
    };

    const spawn = (x: number, y: number, tap: boolean) => {
      const shorter = Math.min(width, height);
      const scale = reduced ? RIPPLE_CONFIG.reducedScale : 1;

      ripples.current.push({
        x,
        y,
        bornAt: performance.now(),
        lifetimeMs: tap ? RIPPLE_CONFIG.tapLifetimeMs : RIPPLE_CONFIG.lifetimeMs,
        strength: (tap ? RIPPLE_CONFIG.tapStrength : RIPPLE_CONFIG.moveStrength) * scale,
        maxRadius: shorter * (tap ? RIPPLE_CONFIG.tapRadius : RIPPLE_CONFIG.moveRadius),
      });

      /* Oldest first: the ripples nearest death are the ones whose removal is
         least visible. */
      if (ripples.current.length > RIPPLE_CONFIG.maxRipples) {
        ripples.current.splice(0, ripples.current.length - RIPPLE_CONFIG.maxRipples);
      }

      lastSpawn.current = { x, y };
      start();
    };

    /* Latest pointer position, or null when nothing new has happened. The move
       handler does no work beyond writing this — throttling by *coalescing into
       a frame* rather than by a timer means the spawn rate follows the display's
       actual cadence, and a 120Hz screen is not punished for being fast. */
    const pending = { x: 0, y: 0, has: false };
    let moveFrame: number | null = null;

    const flushMove = () => {
      moveFrame = null;
      if (!pending.has) return;
      pending.has = false;

      const { x, y } = pending;
      const previous = lastSpawn.current;

      /* Distance gate, not a time gate. A cursor held still emits nothing no
         matter how many events the OS delivers, and a fast flick leaves evenly
         spaced rings instead of a dense clump followed by a gap. */
      if (previous) {
        const dx = x - previous.x;
        const dy = y - previous.y;
        if (dx * dx + dy * dy < RIPPLE_CONFIG.minSpacing ** 2) return;
      }

      spawn(x, y, false);
    };

    const onPointerMove = (event: PointerEvent) => {
      pending.x = event.clientX;
      pending.y = event.clientY;
      pending.has = true;
      if (moveFrame === null) moveFrame = requestAnimationFrame(flushMove);
    };

    const onPointerDown = (event: PointerEvent) => {
      /* Bypasses the distance gate on purpose: a deliberate tap should always
         answer, including a second tap in the same spot. */
      spawn(event.clientX, event.clientY, true);
    };

    /* Pointer events cover mouse, touch and pen in one path, so there is no
       separate touch branch to keep in sync and no synthetic-mouse-event
       double-fire to suppress. `pointermove` fires during a touch drag as long
       as the touch began on this document.
     *
     * The fallback for a browser without Pointer Events is *no effect*, which
     * is correct for decoration — and in practice that is browsers old enough
     * not to run the rest of this app. */
    const supportsPointer = typeof window.PointerEvent === 'function';

    /* Under reduced motion, moves are dropped entirely and only taps survive,
       at ~35% alpha. Continuous response to cursor movement is exactly the
       class of motion the setting exists to stop; a tap is a discrete
       acknowledgement of something the reader deliberately did, which is the
       same line index.css draws between its infinite loops and its one-shots. */
    if (supportsPointer) {
      if (!reduced) {
        window.addEventListener('pointermove', onPointerMove, { passive: true });
      }
      window.addEventListener('pointerdown', onPointerDown, { passive: true });
    }

    /* Ripples are positioned in viewport space, so a resize invalidates every
       one of them. Clearing is less jarring than watching them jump. */
    const onResize = () => {
      ripples.current = [];
      lastSpawn.current = null;
      resize();
      context.clearRect(0, 0, width, height);
    };

    window.addEventListener('resize', onResize);

    return () => {
      if (supportsPointer) {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerdown', onPointerDown);
      }
      window.removeEventListener('resize', onResize);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      if (moveFrame !== null) cancelAnimationFrame(moveFrame);
      frame.current = null;
      ripples.current = [];
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      /* `z-index: -1` puts this in the same layer as the shell's own background
         pseudo-elements, behind all page content, without any panel needing a
         z-index of its own — see `.shell-bg` in index.css, whose `isolation`
         keeps the negative index from escaping past the shell.
       *
         `pointer-events-none` is what makes the whole approach viable: a
         full-screen fixed layer over the app would otherwise swallow every
         click in it. */
      className="pointer-events-none fixed inset-0"
      /* Inline rather than a Tailwind arbitrary value: this has to match the
         pseudo-elements' `-1` exactly to share their layer, and a z-index that
         silently failed to generate would put the canvas over the entire app. */
      style={{ zIndex: -1 }}
      /* Decorative and conveys nothing. Announcing a canvas with no accessible
         name would just add an unlabelled node to the tree. */
      aria-hidden="true"
    />
  );
}
