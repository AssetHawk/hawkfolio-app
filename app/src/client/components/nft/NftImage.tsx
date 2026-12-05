/**
 * One NFT image, loaded defensively.
 *
 * Every NFT picture in this app is hosted by whoever minted the token, which in
 * practice means a public IPFS gateway. In testing, most collection images and
 * every piece image resolved to `ipfs.io`, at
 * hundreds of KB each (some collections' art runs to several MB). Three consequences,
 * and this component exists for all three:
 *
 *  - **A browser opens at most ~6 connections per host.** 37 tiles pointing at
 *    one gateway is not 37 parallel loads, it is six at a time with 31 queued —
 *    and the queue is in DOM order, not in the order you are looking at. So the
 *    request does not start until the tile is actually near the viewport.
 *    `loading="lazy"` alone does not do this: the browser decides, and for a
 *    grid of fixed-aspect tiles it starts far more than it needs to.
 *  - **Public gateways fail intermittently.** A CID one gateway has never heard
 *    of is often served instantly by another, which is why the server-side
 *    resolver already walks a list of them. The stored URL pins one gateway
 *    forever, so a single failure here retries through a different one before
 *    giving up. Both hosts are already declared in `shared/legal.ts`.
 *  - **A blank square is indistinguishable from a broken one.** The seeded
 *    fallback art renders immediately underneath, so a tile is never empty, and
 *    the real image cross-fades over it when it arrives.
 *
 * What this deliberately does *not* do: resize or thumbnail. No gateway in use
 * offers a resizing endpoint and the token metadata carries no thumbnail field,
 * so any "preview URL" would be one this app invented — it would 404, and the
 * tile would show a fallback for art that actually exists. Decode cost is
 * bounded with `decoding="async"` instead, which is the honest version.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { fallbackArt } from '@/client/lib/collectionArt';
import { gatewayUrls } from '@/shared/ipfsGateways';

/**
 * What happened to each URL in this browsing session.
 *
 * Module-level, and deliberately not React state: the point is to survive the
 * tile unmounting, which is exactly what happens when you switch chain tabs or
 * scroll a virtualised-by-pagination grid. Without it, every tab switch would
 * re-run the shimmer on images already sitting in the HTTP cache, and would
 * re-attempt URLs already proven dead — turning navigation into a burst of
 * requests that are known in advance to fail.
 *
 * Bytes are not cached here; the gateways send `cache-control: immutable,
 * max-age=1y` (verified), so the browser's own cache does that far better than
 * anything this could hold. This caches the *outcome*.
 */
const outcomes = new Map<string, 'loaded' | 'failed'>();

/**
 * Which hosts to try for a stored URL, best first.
 *
 * Shared with the server's metadata resolver rather than kept locally — see
 * `shared/ipfsGateways.ts` for why the order matters and why the previous
 * single-retry-to-`dweb.link` was no retry at all.
 */
function attemptUrls(url: string | null): string[] {
  return url ? gatewayUrls(url) : [];
}

export function NftImage({
  url,
  alt,
  /** Seeds the stand-in artwork. A token id or slug — stable per subject. */
  seed,
  /** Supplies the monogram letter on the stand-in. */
  name,
  className = '',
}: {
  url: string | null;
  alt: string;
  seed: string;
  name: string;
  className?: string;
}) {
  const holder = useRef<HTMLDivElement>(null);

  /**
   * `near` gates the request; it flips once and never back. A tile scrolled
   * past should not drop an image it already paid for — it is in the HTTP cache
   * and re-showing it is free, whereas tearing it down means the next scroll up
   * is another shimmer.
   */
  const [near, setNear] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<'idle' | 'loaded' | 'failed'>(() =>
    url && outcomes.get(url) === 'loaded'
      ? 'loaded'
      : url && outcomes.get(url) === 'failed'
        ? 'failed'
        : 'idle',
  );

  useEffect(() => {
    if (!url) return;
    const known = outcomes.get(url);
    setStatus(known === 'loaded' ? 'loaded' : known === 'failed' ? 'failed' : 'idle');
    setAttempt(0);
  }, [url]);

  useEffect(() => {
    const node = holder.current;
    if (!node || near) return;

    /*
     * No IntersectionObserver means an old browser, not a reason to show no
     * artwork — load everything and let `loading="lazy"` do what it can.
     */
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true);
          observer.disconnect();
        }
      },
      // Roughly one screen of lead time: enough that scrolling at a normal
      // speed finds images already there, small enough that landing on the page
      // does not start the whole grid at once.
      { rootMargin: '500px 0px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [near]);

  const art = fallbackArt(seed, name);
  /* `url` is the only input, so the list is stable between renders — memoised
     so the `key={attempt}` image below is not torn down and rebuilt by a new
     array identity each time the parent re-renders. */
  const candidates = useMemo(() => attemptUrls(url), [url]);
  const src = candidates[attempt] ?? null;
  const showImage = Boolean(src) && status !== 'failed' && near;
  // Only while a request is genuinely outstanding. A tile with no URL at all is
  // not loading — its stand-in is the final answer, and shimmering it would
  // promise artwork that is never coming.
  const waiting = showImage && status === 'idle';

  return (
    <div ref={holder} className={`relative size-full overflow-hidden ${className}`}>
      {/* The stand-in, always present and always underneath. It is the
          placeholder, the failure state and the never-had-art state at once —
          three things that look identical to the reader and should. */}
      <div className="absolute inset-0" style={{ background: art.background }} aria-hidden="true">
        <span className="absolute inset-0 flex items-center justify-center font-display text-5xl font-bold tracking-[-0.02em] text-bone/25">
          {art.initial}
        </span>
      </div>

      {/* Loading marker: a slow sheen across the stand-in rather than a spinner.
          A spinner on every tile of a 4-across grid is 12 competing animations;
          this reads as "working" at a glance and disappears without a jump. */}
      {waiting && (
        <div
          className="animate-sheen absolute inset-0 bg-[linear-gradient(100deg,transparent_35%,rgba(244,239,224,0.08)_50%,transparent_65%)] bg-[length:200%_100%]"
          aria-hidden="true"
        />
      )}

      {showImage && (
        <img
          // Keyed by attempt so a retry is a fresh element: reusing the same
          // node with a changed `src` can leave the browser's error state
          // attached and the second load never reports back.
          key={attempt}
          src={src!}
          alt={alt}
          // Belt and braces. The observer above is what actually defers the
          // request; this covers the case where a tile mounts already on screen
          // and the browser can still deprioritise it.
          loading="lazy"
          // Full-resolution art off IPFS, hundreds of KB a tile. Decoding that
          // on the main thread would stutter the grid's entrance animations.
          decoding="async"
          // The host is chosen by whoever minted the NFT, so this request would
          // otherwise hand them the viewer's IP plus the referring URL. The IP
          // is unavoidable when loading a remote image; the referrer is not.
          referrerPolicy="no-referrer"
          onLoad={() => {
            if (url) outcomes.set(url, 'loaded');
            setStatus('loaded');
          }}
          onError={() => {
            /* Walk the list to the end, then stop. Bounded by the gateway list
               itself rather than by a retry count, because the thing being
               exhausted is "operators who might have this CID" — once every one
               of them has answered, the content is genuinely unreachable and
               another pass would just repeat the same four answers. */
            if (attempt + 1 < candidates.length) {
              setAttempt(attempt + 1);
              return;
            }
            if (url) outcomes.set(url, 'failed');
            setStatus('failed');
          }}
          className={`relative size-full object-cover transition-opacity duration-500 ${
            status === 'loaded' ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}
    </div>
  );
}

/** Exported for tests — the retry chain is the part worth pinning down. */
export const __test = { attemptUrls };
