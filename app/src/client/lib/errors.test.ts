import { describe as suite, expect, it } from 'vitest';
import { describeError, isStaleBundleError } from './errors';

/**
 * These cover the failure path itself, so the cases are deliberately hostile:
 * the whole point of this code is that it runs after something else has already
 * gone wrong, and it must not add a second failure on top of the first.
 */

suite('isStaleBundleError', () => {
  it('recognises each browser wording of a failed chunk load', () => {
    // Chrome / Edge
    expect(
      isStaleBundleError(
        new TypeError('Failed to fetch dynamically imported module: https://x/assets/Page-a1b2.js'),
      ),
    ).toBe(true);
    // Firefox
    expect(isStaleBundleError(new TypeError('error loading dynamically imported module'))).toBe(
      true,
    );
    // Safari
    expect(isStaleBundleError(new TypeError('Importing a module script failed.'))).toBe(true);
  });

  it('recognises ChunkLoadError by name, not just by message', () => {
    const error = new Error('Loading chunk 42 failed.');
    error.name = 'ChunkLoadError';
    expect(isStaleBundleError(error)).toBe(true);
  });

  it('does not mistake an ordinary bug for a stale bundle', () => {
    // The consequence of a false positive here is telling a user to reload
    // forever on a page that is genuinely broken.
    expect(isStaleBundleError(new TypeError('Cannot read properties of undefined'))).toBe(false);
    expect(isStaleBundleError(new Error('holdings.map is not a function'))).toBe(false);
    expect(isStaleBundleError(null)).toBe(false);
    expect(isStaleBundleError(undefined)).toBe(false);
  });
});

suite('describeError', () => {
  it('prefers the message of an Error', () => {
    expect(describeError(new Error('Collection not found'))).toBe('Collection not found');
  });

  it('falls back to the name when an Error has no message', () => {
    expect(describeError(new TypeError())).toBe('TypeError');
  });

  it('formats a thrown router response as status plus text', () => {
    expect(describeError({ status: 404, statusText: 'Not Found' })).toBe('404 Not Found');
    // A status with no text still has to read as something.
    expect(describeError({ status: 500, statusText: '' })).toBe('500 Request failed');
  });

  it('passes a thrown string through', () => {
    expect(describeError('Something specific went wrong')).toBe('Something specific went wrong');
  });

  it('never returns an empty string', () => {
    for (const value of [null, undefined, '', 0, false, {}, [], () => {}]) {
      expect(describeError(value).length).toBeGreaterThan(0);
    }
  });

  it('survives a circular object without throwing', () => {
    // `throw` accepts anything, and a boundary that crashes on the error it was
    // handed is the exact white screen this code exists to prevent.
    const circular: Record<string, unknown> = { a: 1 };
    circular.self = circular;
    expect(() => describeError(circular)).not.toThrow();
    expect(describeError(circular)).toBe('An unknown error occurred.');
  });

  it('survives a getter that throws', () => {
    const hostile = {
      get status(): number {
        throw new Error('nope');
      },
    };
    expect(() => describeError(hostile)).not.toThrow();
  });
});
