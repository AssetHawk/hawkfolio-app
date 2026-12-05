import { describe, expect, it } from 'vitest';

import { createSyncJoiner } from './syncGuard';

/** A promise plus the handles to settle it from the test. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('createSyncJoiner', () => {
  it('runs the work once for concurrent callers on the same key', async () => {
    const join = createSyncJoiner<number>();
    const gate = deferred<number>();
    let starts = 0;

    const a = join('wallet-1', () => {
      starts += 1;
      return gate.promise;
    });
    const b = join('wallet-1', () => {
      starts += 1;
      return gate.promise;
    });

    // This is the property that matters: the second caller must not start a
    // second read-then-prune pass, because the two would delete each other's rows.
    expect(starts).toBe(1);

    gate.resolve(7);
    expect(await a).toBe(7);
    expect(await b).toBe(7);
  });

  it('keeps different keys independent', async () => {
    const join = createSyncJoiner<string>();
    const started: string[] = [];

    const a = join('owner-a:wallet-1', async () => {
      started.push('a');
      return 'a';
    });
    const b = join('owner-b:wallet-1', async () => {
      started.push('b');
      return 'b';
    });

    expect(await Promise.all([a, b])).toEqual(['a', 'b']);
    // Same wallet id, different owners: separate rows, so separate syncs.
    expect(started).toEqual(['a', 'b']);
  });

  it('shares the rejection rather than reporting success to the joiner', async () => {
    const join = createSyncJoiner<number>();
    const gate = deferred<number>();

    const a = join('wallet-1', () => gate.promise);
    const b = join('wallet-1', () => gate.promise);

    gate.reject(new Error('XRP node rate limit reached'));

    await expect(a).rejects.toThrow('XRP node rate limit reached');
    // A caller that joined a failing sync must learn it failed — otherwise the
    // UI would show "synced" over balances nothing ever wrote.
    await expect(b).rejects.toThrow('XRP node rate limit reached');
  });

  it('releases the key after a failure so the next sync can run', async () => {
    const join = createSyncJoiner<string>();

    await expect(
      join('wallet-1', async () => {
        throw new Error('upstream down');
      })
    ).rejects.toThrow('upstream down');

    // The whole point of releasing in `.finally`: one bad RPC must not wedge a
    // wallet until the process restarts.
    await expect(join('wallet-1', async () => 'ok')).resolves.toBe('ok');
  });

  it('releases the key after success so a later sync is a fresh read', async () => {
    const join = createSyncJoiner<number>();

    expect(await join('wallet-1', async () => 1)).toBe(1);
    // Not a cache: once a sync is done, the next call must re-read the chain.
    expect(await join('wallet-1', async () => 2)).toBe(2);
  });
});
