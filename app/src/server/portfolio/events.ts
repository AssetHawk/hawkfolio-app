/**
 * Recording and consuming composition events.
 *
 * The contract with the client is deliberately narrow. There is no feed, no
 * history view, no unread count. A composition-changing action records one row;
 * the dashboard reads *the* pending row, shows it once, and acknowledges it.
 * Everything else about the portfolio number continues to come from
 * `getPortfolio`, untouched.
 *
 * Two properties are worth stating because they are the reason this file exists
 * at all rather than the client diffing what it already has:
 *
 *   - **The kind is declared, not deduced.** Each call site passes the kind it
 *     knows it caused. A sync that re-reads the same eight tokens at new prices
 *     passes nothing, because `attribute` reports `changed: false` and no row is
 *     written. Nothing in the read path looks at the net-worth figure to decide
 *     whether something happened.
 *   - **The amount is attributable.** It comes from `attribute`, which never
 *     subtracts one total from another. See `composition.ts`.
 */

import { ObjectId } from 'modelence/server';

import type { CompositionEvent, CompositionKind } from '@/shared/portfolioEvents';
import type { PortfolioSnapshot } from '@/shared/portfolio';

import { attribute, census, type Attribution, type Census } from './composition';
import { dbPortfolioEvents } from './db';
import type { Owner } from './owner';
import { computePortfolio, recordSnapshot } from './snapshot';

/**
 * How recent a pending row has to be to still be worth showing. A chip that
 * appears next to the headline is a reaction to something the user just did; if
 * they closed the tab mid-sync and came back tomorrow, animating "+$2,340" at
 * them is a non-sequitur. Stale rows are acknowledged silently on read.
 */
const FRESH_MS = 5 * 60_000;

async function recordCompositionEvent(
  owner: Owner,
  kind: CompositionKind,
  attribution: Attribution
) {
  await dbPortfolioEvents.insertOne({
    ...owner.stamp,
    kind,
    value: attribution.value,
    positions: attribution.positions,
    createdAt: new Date(),
    acknowledgedAt: null,
  });
}

/**
 * Finish a composition-changing mutation: re-read the portfolio, write the
 * history point that every one of these already wrote, and record what changed.
 *
 * Call sites pass the census taken *before* their write. Taking a second read
 * here is close to free in practice — quotes are cached for a minute, so this is
 * database reads against rows that were just written — and these mutations are
 * already the slowest paths in the app because they talk to chains and
 * exchanges.
 *
 * @param changedIds Holdings this action edited in place. Only a hand-edited
 * quantity belongs here; see `attribute`.
 */
export async function commitComposition(
  owner: Owner,
  kind: CompositionKind,
  before: Census,
  changedIds: string[] = []
): Promise<PortfolioSnapshot> {
  const after = await computePortfolio(owner);
  await recordSnapshot(owner, after);

  const attribution = attribute(before, census(after), changedIds);
  /* No row when nothing about the composition moved. This is the whole
     "does not fire on price ticks" guarantee, and it lives here rather than in a
     condition each caller has to remember. */
  if (attribution.changed) {
    await recordCompositionEvent(owner, kind, attribution);
  }

  return after;
}

/** The census to hand `commitComposition`, taken before the write. */
export async function compositionBefore(owner: Owner): Promise<Census> {
  return census(await computePortfolio(owner));
}

/**
 * The newest pending event, if there is a fresh one. Anything older than
 * `FRESH_MS`, and anything behind it, is acknowledged in passing so the queue
 * cannot accumulate.
 */
export async function pendingCompositionEvent(owner: Owner): Promise<CompositionEvent | null> {
  const rows = await dbPortfolioEvents.fetch(
    { ...owner.filter, acknowledgedAt: null },
    { sort: { createdAt: -1 }, limit: 10 }
  );
  if (rows.length === 0) return null;

  const [newest, ...rest] = rows;
  /* Only the newest is ever shown. Two connects in a row produce two rows, and
     replaying the first after the second has landed would describe a total the
     user is no longer looking at. */
  if (rest.length > 0) {
    await acknowledgeCompositionEvents(
      owner,
      rest.map((row) => row._id.toString())
    );
  }

  const at = newest.createdAt;
  if (Date.now() - at.getTime() > FRESH_MS) {
    await acknowledgeCompositionEvents(owner, [newest._id.toString()]);
    return null;
  }

  return {
    id: newest._id.toString(),
    kind: newest.kind,
    value: newest.value ?? null,
    positions: newest.positions,
    at: at.toISOString(),
  };
}

export async function acknowledgeCompositionEvents(owner: Owner, ids: string[]) {
  if (ids.length === 0) return;
  await dbPortfolioEvents.updateMany(
    {
      ...owner.filter,
      _id: { $in: ids.map((id) => new ObjectId(id)) },
      acknowledgedAt: null,
    },
    { $set: { acknowledgedAt: new Date() } }
  );
}
