/**
 * Reading the "since you last looked" line, and moving the marker.
 *
 * Two operations, deliberately not one. The read is side-effect-free for
 * anybody who already has a marker, and the write happens only when the client
 * confirms the line was rendered on a page somebody could see. Collapsing them
 * into a read-that-advances would mean a background tab's refetch consumes a
 * briefing nobody read — the same failure `pendingMilestone`/`confirmMilestone`
 * was split apart to fix, and it is the same fix.
 *
 * Runs on dashboard first paint, so it touches no chain and no price feed: two
 * indexed database reads, and only against rows this app wrote itself.
 */

import { buildBriefing, type Briefing } from '@/shared/briefing';
import { DEFAULT_CURRENCY, type FxRate } from '@/shared/currency';
import type { CompositionEvent } from '@/shared/portfolioEvents';

import { dbDisplayPrefs, dbPortfolioEvents } from './db';
import type { Owner } from './owner';

/**
 * How many events one briefing will look at.
 *
 * Composition events are written only when what you own actually changes, so
 * reaching this would take hundreds of discrete changes between two visits.
 * The cap exists to bound the query, not to shape the sentence — see the
 * truncation guard in `readBriefing`, which refuses to summarise rather than
 * summarising a slice and calling it the whole.
 */
const MAX_EVENTS = 100;

/**
 * The marker, seeding it if this owner has never had one.
 *
 * Seeded to *now*, never to the epoch. A user who has been holding positions
 * for a year and loads the dashboard the day this ships must not be handed a
 * year of history as though it were news. The cost is that their first
 * briefing covers only what happens from here, which is the correct first
 * briefing.
 */
async function readMarker(owner: Owner): Promise<Date> {
  const row = await dbDisplayPrefs.findOne(owner.filter);
  if (row?.lastBriefingAt) return row.lastBriefingAt;

  const now = new Date();
  await dbDisplayPrefs.upsertOne(owner.filter, {
    $set: { lastBriefingAt: now },
    /* `currency` is required by the schema, so an insert has to carry one.
       `updatedAt` is about the currency choice and is deliberately not touched
       here — nobody changed their currency by opening the dashboard. */
    $setOnInsert: { currency: DEFAULT_CURRENCY, updatedAt: now, ...owner.stamp },
  });
  return now;
}

/** What changed since the marker, or null when nothing did. */
export async function readBriefing(owner: Owner, fx: FxRate): Promise<Briefing | null> {
  const since = await readMarker(owner);

  const rows = await dbPortfolioEvents.fetch(
    { ...owner.filter, createdAt: { $gt: since } },
    { sort: { createdAt: -1 }, limit: MAX_EVENTS + 1 }
  );

  /* Over the cap, so any sentence built from these rows would be a count of
     the hundred most recent presented as a count of everything. Silence is the
     honest answer, and the holdings list below is still entirely correct. */
  if (rows.length > MAX_EVENTS) return null;

  const events: CompositionEvent[] = rows.map((row) => ({
    id: row._id.toString(),
    kind: row.kind,
    value: row.value ?? null,
    positions: row.positions,
    at: row.createdAt.toISOString(),
  }));

  return buildBriefing(events, since.toISOString(), fx);
}

/**
 * Move the marker to the moment the briefing was shown.
 *
 * Guarded to only ever move forward. Two visible tabs confirming the same
 * briefing a second apart must not let the older one rewind the marker and
 * bring the line back for a third viewing.
 */
export async function confirmBriefing(owner: Owner, sinceIso: string): Promise<void> {
  const since = new Date(sinceIso);
  if (Number.isNaN(since.getTime())) return;

  await dbDisplayPrefs.updateOne(
    /* Matches only if the marker is still the one this briefing was built
       from. A client confirming a briefing that has already been superseded
       matches nothing and changes nothing. */
    { ...owner.filter, lastBriefingAt: since },
    { $set: { lastBriefingAt: new Date() } }
  );
}
