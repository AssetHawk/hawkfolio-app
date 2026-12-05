/**
 * Validation for the one piece of attacker-controlled navigation in the app:
 * the `_redirect` query parameter on `/login`.
 *
 * Kept in its own module rather than inside `router.tsx` so it can be tested in
 * the `node` environment — same reasoning as `lib/errors.ts`. An open-redirect
 * filter that has never been run against a hostile string is not a filter.
 *
 * ## Why this is stricter than it looks like it needs to be
 *
 * The previous version was `/^\/(?!\/)/.test(decoded)` — "starts with one slash,
 * not two". That rejects `https://evil.example` and the protocol-relative
 * `//evil.example`, which are the two forms people usually think of, and it was
 * accompanied by a comment reasoning that react-router resolves `to` against the
 * current origin anyway.
 *
 * Both halves of that were wrong in the same direction:
 *
 * - **Backslash is equivalent to slash.** The WHATWG URL parser converts `\` to
 *   `/` in the authority position of a special-scheme URL, so `/\evil.example`
 *   parses as `//evil.example` and is a working cross-origin redirect. The old
 *   regex accepted it: one leading slash, second character not a slash. This is
 *   the exact bypass behind react-router advisory GHSA-wrjc-x8rr-h8h6
 *   (CVE-2025-68470 bypass), which was open in every version the app has ever
 *   run and is fixed upstream only in react-router >= 7.18.0.
 * - **"The library normalises it for us" is not a defence.** It is a claim about
 *   a dependency's undocumented behaviour, and the advisory above is what
 *   happens when that claim stops holding across an upgrade.
 *
 * ## The check
 *
 * Two layers, deliberately redundant:
 *
 * 1. A syntactic reject of characters that have no business in a path we
 *    generated: backslashes, control characters and whitespace. Browsers *strip*
 *    tab, newline and carriage return from URLs before parsing, so a filter that
 *    inspects the string containing them is not looking at the URL the browser
 *    will act on — `/\tevil` and `/\t/evil` style payloads exist precisely to
 *    exploit that gap. Rejecting them outright is simpler than emulating the
 *    stripping.
 * 2. Resolution against a throwaway origin using the platform URL parser, then
 *    confirming the origin did not move. This is the layer that is actually
 *    authoritative, because it asks the same parser the browser will use rather
 *    than re-deriving its rules with a regular expression.
 *
 * The value returned is the *reparsed* path, not the input, so anything that
 * survives is normalised as well as validated.
 */

/**
 * An origin that cannot exist, so a redirect that escapes to it is still inert.
 * `.invalid` is reserved by RFC 2606 and never resolves.
 */
const SENTINEL_ORIGIN = 'http://x.invalid';

/** Backslash, C0/C1 controls, or any whitespace — see layer 1 above. */
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[\\\u0000-\u001F\u007F-\u009F\s]/;

/**
 * A same-origin path taken from untrusted input, or `/` when it is not one.
 *
 * Never throws and never returns anything but a path beginning with a single
 * `/`. Callers may hand the result straight to `<Navigate to>`.
 */
export function safeRedirect(raw: string | null | undefined): string {
  if (!raw) return '/';

  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    // Malformed percent-encoding throws. Untrusted input that cannot even be
    // decoded is not something to guess at.
    return '/';
  }

  // Must be a path, and only a path. A leading `//` is protocol-relative.
  if (!decoded.startsWith('/') || decoded.startsWith('//')) return '/';
  if (FORBIDDEN.test(decoded)) return '/';

  let url: URL;
  try {
    url = new URL(decoded, SENTINEL_ORIGIN);
  } catch {
    return '/';
  }

  // The authoritative check: if the parser moved the origin, the input was not
  // the relative path it appeared to be.
  if (url.origin !== SENTINEL_ORIGIN) return '/';

  const path = `${url.pathname}${url.search}${url.hash}`;
  // Belt and braces. `url.pathname` from a relative resolve always begins with
  // `/`, but this function's contract is worth more than that assumption.
  return path.startsWith('/') && !path.startsWith('//') ? path : '/';
}
