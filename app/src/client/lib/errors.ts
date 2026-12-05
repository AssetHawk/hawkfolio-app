/**
 * Interpreting a thrown value.
 *
 * Split out of `ErrorScreen.tsx` so it can be tested without a DOM: this repo's
 * Vitest setup is `environment: 'node'` with no jsdom, and these two functions
 * are the only part of the failure path with real branching in it — the rest is
 * markup. Keeping them here means the branch that decides what a broken page
 * *tells* the user is covered, which is the part worth getting right.
 */

/**
 * A failed dynamic `import()` — not a bug in the page.
 *
 * This is the most likely error in production and it has nothing to do with the
 * code being wrong: a deploy replaces the hashed chunk files, so a tab left open
 * across a deploy asks for a bundle that no longer exists. Telling that user
 * "something went wrong" would be a lie, and pointing them at support would
 * waste everyone's time — reloading genuinely fixes it.
 *
 * Several patterns because the message is the browser's, not ours, and they all
 * word it differently: Chrome, Firefox and Safari each have their own, and
 * webpack-era bundlers throw `ChunkLoadError` by name.
 */
export function isStaleBundleError(error: unknown): boolean {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error ?? '');
  return (
    /Failed to fetch dynamically imported module/i.test(message) ||
    /error loading dynamically imported module/i.test(message) ||
    /Importing a module script failed/i.test(message) ||
    /ChunkLoadError/i.test(message)
  );
}

/**
 * A single human-readable line for whatever was thrown.
 *
 * Must never throw itself — it runs inside the component that exists because
 * something else already threw, so a failure here is the white screen we are
 * trying to prevent. Hence the `String()` fallbacks and the guarded stringify:
 * `throw` accepts any value, including objects with circular references and
 * getters that throw.
 */
export function describeError(error: unknown): string {
  if (error === null || error === undefined) return 'An unknown error occurred.';

  // A react-router error response (a thrown `Response`), duck-typed rather than
  // imported so this file stays free of the router dependency.
  if (typeof error === 'object' && 'status' in error && 'statusText' in error) {
    const { status, statusText } = error as { status: unknown; statusText: unknown };
    if (typeof status === 'number') {
      return `${status} ${String(statusText || 'Request failed')}`;
    }
  }

  if (error instanceof Error) return error.message || error.name || 'Error';
  if (typeof error === 'string') return error || 'An unknown error occurred.';

  try {
    const json = JSON.stringify(error);
    // `JSON.stringify` returns undefined for functions and symbols.
    return json && json !== '{}' ? json : String(error);
  } catch {
    // Circular reference, or a getter that throws.
    return 'An unknown error occurred.';
  }
}
