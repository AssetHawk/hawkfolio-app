/**
 * Reader for the idle capital spotlight.
 *
 * Two readings, both cheap, both already on disk:
 *
 * 1. The **latest** `flareSnapshots` row, for the five-way FLR form split. Read
 *    from the recorder rather than from the chain on purpose — this surface sits
 *    on the overview, and a glanceable panel that fans out Flare RPC calls on
 *    every page load would make the whole screen wait on a nudge. The recorder
 *    runs on its own schedule; the panel states which day it is quoting.
 * 2. The measured FLR accrual rate, computed by the same guarded function the
 *    forecast river uses — over the `flr` total only, so its refusals (too few
 *    samples, no price, non-positive rate) apply here unchanged and the two
 *    surfaces can never quote different rates for the same tokens.
 *
 * The shaping lives in `shared/idleCapital.ts`; this file only fetches.
 */

import { buildIdleSpotlight, type FlareIdleInput, type IdleSpotlight } from '@/shared/idleCapital';
import { computeAccrualForecast, type AccrualReading } from './accrual';
import { dbFlareSnapshots } from './db';
import type { Owner } from './owner';

export async function readIdleSpotlight(owner: Owner): Promise<IdleSpotlight> {
  const rows = await dbFlareSnapshots.fetch(owner.filter, { sort: { day: 1 }, limit: 400 });
  if (rows.length === 0) return buildIdleSpotlight(null);

  const latest = rows[rows.length - 1];

  /* The latest recorded price, not necessarily the latest row's: a day whose feed
     was down still has real quantities, and dropping the price it never carried
     would turn a feed outage into "this position is unpriced". */
  const flrPriceUsd = rows.reduce<number | null>((price, row) => row.flrPriceUsd ?? price, null);

  const series: AccrualReading[] = rows.map((row) => ({
    day: row.day,
    quantities: { flr: row.flr },
  }));
  const forecast = computeAccrualForecast(series, { flr: { label: 'FLR', priceUsd: flrPriceUsd } });

  const flare: FlareIdleInput = {
    wrappedIdle: latest.wrappedIdle,
    native: latest.native,
    delegated: latest.delegated,
    validator: latest.validator,
    liquid: latest.liquid,
    flrPriceUsd,
    accrualUsdPerDay: forecast?.usdPerDay ?? null,
    asOf: latest.day,
  };

  return buildIdleSpotlight(flare);
}
