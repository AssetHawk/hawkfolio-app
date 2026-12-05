/**
 * Joins concurrent syncs of the same thing instead of running them twice.
 *
 * Both syncs in this app — wallets and exchanges — are read-then-prune: upsert
 * every row the source reported, then delete every row for that source whose key
 * was *not* in the list just read. That makes overlap destructive rather than
 * merely wasteful. Sync B writes a row; sync A's prune then deletes it, because
 * A's live-asset list was read before that row existed. The user sees net worth
 * move with no market move, and a composition event for a position that never
 * changed.
 *
 * Overlap is easy to reach: the 4-hourly `recordNetWorth` cron and the manual
 * sync buttons call the same functions, and the sources genuinely return
 * different lists seconds apart (the XRPL token reader prices fewer tokens on a
 * cold pool cache than a warm one; an exchange can drop an asset mid-poll).
 *
 * Callers **join** the run already in flight rather than queueing behind it. A
 * caller asking "what's in this account right now" is answered correctly by a
 * read that started a moment ago, and a second pass would only re-hit the same
 * rate-limited upstreams to reach the same conclusion. The joiner shares the
 * rejection too, so a caller never sees success from a sync that failed.
 *
 * LIMIT, stated plainly because it is invisible at the call site: the map is
 * process-local. It is correct for a single-instance deployment and does nothing
 * at all across two. The day this app runs more than one server process, this
 * needs to become a `syncLeases` collection with a TTL and a conditional
 * `findOneAndUpdate` — and not noticing is silent, because the code still looks
 * like it locks.
 */
export function createSyncJoiner<T>() {
  const inFlight = new Map<string, Promise<T>>();

  return function join(key: string, start: () => Promise<T>): Promise<T> {
    const existing = inFlight.get(key);
    if (existing) {
      return existing;
    }

    // `.finally`, not `.then` — a failed run must release its key, or one bad
    // upstream response would wedge that account until the process restarted.
    const run = start().finally(() => {
      inFlight.delete(key);
    });
    inFlight.set(key, run);
    return run;
  };
}
