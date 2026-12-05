/**
 * Scroll to `#section` when a route carries one.
 *
 * The browser does this for a plain document load, and React Router does not do
 * it at all for a client-side navigation — so without this, every deep link the
 * app produces (`/defi/xpr#metalx-lending` and its four siblings) lands at the
 * top of the page and the reader has to hunt for the thing they clicked.
 *
 * The retry loop is the whole reason this is a component rather than one line.
 * The target sections only exist once their chain has answered, which takes a
 * chain read — seconds, sometimes — so the element is reliably *absent* at the
 * moment the hash arrives. Polling until it appears is what makes the link land
 * on the section instead of on a skeleton. It gives up after the deadline rather
 * than looping forever, because a hash that names nothing is a stale bookmark,
 * and a page that keeps twitching in response to one is worse than a page that
 * ignores it.
 *
 * Only the first appearance is honoured. Scrolling again on a later render would
 * yank the page back from wherever the reader has since scrolled to, which reads
 * as the page fighting them.
 */

import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

/** Long enough for a slow chain read to render the target, short enough to stop. */
const GIVE_UP_AFTER_MS = 10_000;
const POLL_MS = 120;

export default function HashScroll() {
  /* `key` is in the dependency list so that clicking the same deep link twice
     scrolls twice — the hash alone is unchanged, and without the key the second
     click would do nothing at all. */
  const { hash, key } = useLocation();

  useEffect(() => {
    if (!hash) return;

    const id = decodeURIComponent(hash.slice(1));
    if (!id) return;

    const deadline = Date.now() + GIVE_UP_AFTER_MS;
    let timer: number | undefined;
    let cancelled = false;

    /* Honour the same preference the stylesheet does: someone who has asked for
       less motion still wants to arrive at the section, just not to watch the
       journey. */
    const behavior: ScrollBehavior = window.matchMedia?.('(prefers-reduced-motion: reduce)')
      .matches
      ? 'auto'
      : 'smooth';

    const tick = () => {
      if (cancelled) return;

      const target = document.getElementById(id);
      if (target) {
        target.scrollIntoView({ behavior, block: 'start' });
        return;
      }

      if (Date.now() < deadline) timer = window.setTimeout(tick, POLL_MS);
    };

    tick();

    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [hash, key]);

  return null;
}
