/**
 * Measured accrual, and the only forecast this app is willing to draw.
 *
 * ## What is being forecast, and what is deliberately not
 *
 * Not net worth. Net worth moves for two reasons — the tokens changed, or the
 * market did — and this app already refuses to guess the second (see
 * `defiGrowth.ts` for the identity that keeps them apart). A line projecting net
 * worth would be a price prediction wearing a yield costume.
 *
 * So the subject here is the accrual stream on its own: **the value of tokens
 * that arrived, at today's price.** Held flat, prices contribute nothing to it by
 * construction, which is what makes it forecastable from a measurement rather
 * than from an assumption.
 *
 * It is also deliberately *not* anchored to the net-worth figure. Some accruing
 * positions sit outside it — validator stake is on the P-chain and FAsset pool
 * collateral is held by the pool contract, neither of which appears in the
 * wallet balances net worth is built from — so adding this rate onto that number
 * would overstate it. Two honest instruments beat one that quietly double-counts.
 *
 * ## Where the rate comes from
 *
 * **Every position is measured over its own recorded days.** Each key's
 * consecutive pair of days it appears on gives one observation: tokens gained
 * divided by calendar days elapsed, valued at the latest price. The key's
 * published rate is the **median** of its observations, not the mean, because a
 * single day containing a deposit would otherwise drag it up. The portfolio rate
 * is the sum of the per-key medians.
 *
 * Per key, rather than one series over all of them, because the recorders are
 * independent. `readDefiOverviews` fans out with `allSettled` and each chain
 * throttles separately, so a Flare 503 writes a day with no Flare row in it.
 * A rule requiring every key on every day therefore does not mean "complete
 * data" — it means "whichever chain has recorded the most days wins and the
 * rest are silently deleted", which is what this used to do. Alignment across
 * chains is an artefact of uptime and must not decide what counts as yield.
 *
 * The band is not a statistic. It sums each position's slowest and fastest
 * recorded day: "if every position repeated its worst day at once". That is
 * wider than any day that actually happened, and it is stateable, which a
 * confidence interval over a distribution nobody has established is not — this
 * codebase does not publish numbers it cannot point at (`xprStaking.ts` refuses
 * an implied network APY on exactly these grounds).
 *
 * ## Where it refuses
 *
 *  - Fewer than `MIN_SAMPLES` intervals for a key. Two readings are a
 *    comparison; they are not a rate, and extrapolating one of them for a month
 *    is a party trick. Applied per key, so a position recorded since Tuesday
 *    waits its turn without holding up the ones recorded since spring.
 *  - The interval spanning a key's arrival, which does not exist: a key's first
 *    recorded day is its own baseline. A position that appeared mid-window grew
 *    from zero by *arriving*, not by earning.
 *  - **A derived quantity.** A row flagged `derived` is a pool-ratio
 *    conversion — XPR's farm LP and LOAN, expressed in XPR. Its number moves
 *    when the ratio moves, with no token arriving, so feeding it to a yield
 *    forecast would publish market drift as accrual. Named in `derivedGap`.
 *  - **A position recorded as a dollar value.** Kinetic's supplied balance is
 *    read as USD, with no token quantity behind it, and a dollar figure cannot
 *    be split into "more tokens" versus "higher price" — which is the one split
 *    this forecast is built on. Named in `valueOnlyGap`.
 *  - An unpriced key is excluded from the dollar figures and named in
 *    `pricingGap`, rather than being valued at zero.
 *  - A total at or below zero. Nothing measurable is accruing, and a flat or
 *    falling forecast line dressed as yield would be worse than no line.
 *
 * The contamination this cannot detect is a deposit large enough to survive the
 * median — a transfer in reads identically to a reward landing, because on chain
 * it *is* identical. The UI says so rather than pretending otherwise.
 */

import type { AccrualAsset, AccrualForecast, AccrualPoint } from '@/shared/portfolio';
import { dbDefiSnapshots, dbFlareSnapshots } from './db';
import type { Owner } from './owner';

/** Intervals required before a rate is published. */
export const MIN_SAMPLES = 3;

/** How far forward the projection runs. */
export const HORIZON_DAYS = 30;

/** One recorded day, normalised out of whichever store it came from. */
export interface AccrualReading {
  /** UTC day key, `YYYY-MM-DD`. */
  day: string;
  /** Tracked key to quantity held that day. Keys are stable across days. */
  quantities: Record<string, number>;
}

/** Static facts about a tracked key: how to name it, what one token is worth. */
export interface AccrualKeyMeta {
  label: string;
  /** Latest known price. Null excludes the key from the dollar figures. */
  priceUsd: number | null;
  /**
   * The quantity is a pool-ratio conversion rather than a token count, so a
   * change in it is not evidence a token arrived. Excluded from the forecast
   * entirely and named to the reader. See the file header.
   */
  derived?: boolean;
}

function round(value: number, dp = 2) {
  const factor = 10 ** dp;
  return Math.round(value * factor) / factor;
}

/** Calendar days from one `YYYY-MM-DD` to another. Negative if b precedes a. */
export function daysBetween(a: string, b: string): number {
  const parse = (day: string) => {
    const [y, m, d] = day.split('-').map(Number);
    return Date.UTC(y, (m ?? 1) - 1, d ?? 1);
  };
  return Math.round((parse(b) - parse(a)) / 86_400_000);
}

/**
 * Middle value, averaging the two middles on an even count.
 *
 * Median rather than mean throughout, for the reason in the file header: one
 * deposit day must not be able to set the published rate.
 */
export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function computeAccrualForecast(
  readings: AccrualReading[],
  meta: Record<string, AccrualKeyMeta>,
  /*
   * Positions held but recorded as a dollar value rather than a quantity, so
   * they never reached `readings` at all. Passed as labels rather than as keys
   * because there is nothing to measure — they exist here only to be disclosed.
   */
  valueOnly: string[] = [],
): AccrualForecast | null {
  /* One point per day, latest write per day winning, in calendar order. Two
     stores feed this and either can produce the same day twice. */
  const byDay = new Map<string, AccrualReading>();
  for (const reading of readings) {
    const existing = byDay.get(reading.day);
    byDay.set(reading.day, {
      day: reading.day,
      quantities: { ...existing?.quantities, ...reading.quantities },
    });
  }
  const days = [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
  if (days.length < MIN_SAMPLES + 1) return null;

  /* A key's own recorded days, in order. Not the global day list: a chain whose
     read failed on Tuesday is absent from Tuesday, and pairing Monday with
     Wednesday is the correct measurement of what it earned in between. */
  const daysWithKey = (key: string) =>
    days.filter((day) => typeof day.quantities[key] === 'number');

  /* Quantity gained per calendar day, one entry per consecutive pair. Empty for
     a key seen once — there is no interval spanning its arrival, which is the
     refusal that keeps a deposit out of the rate. */
  const ratesFor = (key: string): number[] => {
    const present = daysWithKey(key);
    const rates: number[] = [];
    for (let i = 1; i < present.length; i += 1) {
      const gap = daysBetween(present[i - 1].day, present[i].day);
      // A same-day pair would divide by zero. Impossible after the dedupe
      // above, but the guard costs nothing.
      if (gap <= 0) continue;
      rates.push((present[i].quantities[key] - present[i - 1].quantities[key]) / gap);
    }
    return rates;
  };

  /* Derived keys never reach the arithmetic — see the file header. Named
     separately from the pricing gap, because "we will not forecast this" and
     "we could not price this" are different things to tell a reader. */
  const derived = Object.keys(meta).filter(
    (key) => meta[key].derived && daysWithKey(key).length > 0,
  );

  const measurable = Object.keys(meta).filter(
    (key) => !meta[key].derived && ratesFor(key).length >= MIN_SAMPLES,
  );

  const priced = measurable.filter((key) => meta[key].priceUsd !== null);
  if (priced.length === 0) return null;

  const perKeyRates = new Map(priced.map((key) => [key, ratesFor(key)] as const));

  /* Sum of the per-key medians, not the median of the per-day sums. With keys
     recorded over different days there is no single "day" to take a median of,
     and inventing one by treating an absence as no growth would understate
     every position whose chain had an outage. */
  const usdPerDay = round(
    priced.reduce((sum, key) => sum + median(perKeyRates.get(key)!) * meta[key].priceUsd!, 0),
  );

  // Nothing measurable is accruing. A flat line labelled "projected yield" would
  // be a claim; no line is the truth.
  if (usdPerDay <= 0) return null;

  const extreme = (pick: (rates: number[]) => number) =>
    round(priced.reduce((sum, key) => sum + pick(perKeyRates.get(key)!) * meta[key].priceUsd!, 0));

  /*
   * Cumulative accrual at *today's* price, not each day's own price — the point
   * of the series is tokens gained, so re-pricing history with the day's market
   * would smuggle price movement back into a yield chart.
   *
   * Each key counts from its own first recorded day, so a position that arrived
   * in week three contributes zero until it does. On a day a key is missing its
   * last contribution is carried forward rather than dropped: a chain that
   * failed to record did not give the tokens back, and dropping it would put a
   * cliff in the line on every outage.
   */
  const baseline = new Map(priced.map((key) => [key, daysWithKey(key)[0].quantities[key]]));
  const carried = new Map(priced.map((key) => [key, 0]));

  const history: AccrualPoint[] = days.map((day) => {
    let usd = 0;
    for (const key of priced) {
      const quantity = day.quantities[key];
      if (typeof quantity === 'number') {
        carried.set(key, (quantity - baseline.get(key)!) * meta[key].priceUsd!);
      }
      usd += carried.get(key)!;
    }
    return { day: day.day, usd: round(usd) };
  });

  const assets: AccrualAsset[] = priced
    .map((key) => {
      const perDay = median(perKeyRates.get(key)!);
      return {
        label: meta[key].label,
        perDay: round(perDay, 6),
        usdPerDay: round(perDay * meta[key].priceUsd!, 4),
      };
    })
    // Only what is actually growing, largest contribution first. A row reading
    // "0 per day" adds nothing but length.
    .filter((asset) => asset.usdPerDay > 0)
    .sort((a, b) => b.usdPerDay - a.usdPerDay);

  /* Named only when it is growing: "left out for want of a price" is a
     complaint about a missing feed, and a flat position is not owed one. */
  const unpriced = measurable.filter(
    (key) => meta[key].priceUsd === null && median(ratesFor(key)) > 0,
  );

  const names = (keys: string[]) =>
    keys.length > 0 ? keys.map((key) => meta[key].label).join(', ') : null;

  return {
    spanDays: daysBetween(days[0].day, days[days.length - 1].day),
    samples: priced.reduce((sum, key) => sum + perKeyRates.get(key)!.length, 0),
    history,
    usdPerDay,
    slowestUsdPerDay: extreme((rates) => Math.min(...rates)),
    fastestUsdPerDay: extreme((rates) => Math.max(...rates)),
    horizonDays: HORIZON_DAYS,
    assets,
    pricingGap: names(unpriced),
    derivedGap: names(derived),
    valueOnlyGap: valueOnly.length > 0 ? valueOnly.join(', ') : null,
  };
}

/* ----------------------------------------------------------------- reader --- */

/**
 * Both snapshot stores, normalised into one series.
 *
 * Flare lives in its own store with a column per quantity; every other chain
 * lives in the generic one with a list of assets (see `db.ts` for why those were
 * never merged). Keys are namespaced by chain, so two chains holding the same
 * ticker stay separate positions rather than silently summing into one.
 *
 * **Flare contributes its `flr` total rather than the individual forms.** Moving
 * FLR from unwrapped to delegated is not accrual, and a per-form series would
 * report that move as a large gain on one form and a matching loss on another —
 * or, worse, as a gain alone if only the earning forms were tracked. The total is
 * immune to shuffling between forms, which is exactly the property wanted here.
 *
 * **Unclaimed validator rewards are added into that same total**, for the same
 * reason and not as a key of their own. They are FLR that has been earned and is
 * waiting in a reward manager, so leaving them out would mean a month of staking
 * rewards counted as nothing until the day they were claimed, and then as a
 * one-day spike. Tracking them separately would fix the first half and worsen
 * the second: a claim moves the balance from one key to the other, which two
 * independent series read as a collapse and a windfall. Summed, a claim is
 * invisible — which is correct, because nothing was earned by claiming.
 */
export async function readAccrualForecast(owner: Owner): Promise<AccrualForecast | null> {
  /* Sorted newest-first and reversed, rather than fetched oldest-first: with an
     ascending sort the limit drops the *newest* rows once someone has more
     history than it, and the forecast would quietly freeze in the past while
     still looking current. Truncating the far end of the history instead only
     shortens the measured window, which the page already states. */
  const [flareRows, defiRows] = await Promise.all([
    dbFlareSnapshots.fetch(owner.filter, { sort: { day: -1 }, limit: 400 }),
    dbDefiSnapshots.fetch(owner.filter, { sort: { day: -1 }, limit: 1200 }),
  ]).then(([flare, defi]) => [flare.reverse(), defi.reverse()] as const);

  const readings = new Map<string, Record<string, number>>();
  const meta: Record<string, AccrualKeyMeta> = {};

  const put = (day: string, key: string, quantity: number) => {
    const bucket = readings.get(day) ?? {};
    bucket[key] = quantity;
    readings.set(day, bucket);
  };

  /* Prices come from the latest day that recorded one, not from the day being
     valued: the whole series is deliberately held at today's price so that price
     movement cannot leak into a yield figure. A day whose feed was down
     contributes its quantities and nothing else. */
  const latestFlarePrices = flareRows.reduce<{ flr: number | null; xrp: number | null }>(
    (acc, row) => ({
      flr: row.flrPriceUsd ?? acc.flr,
      xrp: row.xrpPriceUsd ?? acc.xrp,
    }),
    { flr: null, xrp: null },
  );

  if (flareRows.length > 0) {
    meta['flare:flr'] = { label: 'FLR held and earned', priceUsd: latestFlarePrices.flr };
    meta['flare:poolFlr'] = { label: 'FLR as FAsset collateral', priceUsd: latestFlarePrices.flr };
    meta['flare:rflr'] = { label: 'rFLR in RNat', priceUsd: latestFlarePrices.flr };
    meta['flare:fxrp'] = { label: 'FXRP', priceUsd: latestFlarePrices.xrp };

    for (const row of flareRows) {
      // Plus unclaimed validator rewards, so that claiming them is not mistaken
      // for earning them — see the header.
      put(row.day, 'flare:flr', row.flr + (row.stakingUnclaimed ?? 0));
      put(row.day, 'flare:poolFlr', row.poolFlr);
      put(row.day, 'flare:rflr', row.rflr);
      put(row.day, 'flare:fxrp', row.fxrp);
    }
  }

  for (const row of defiRows) {
    for (const asset of row.assets) {
      const key = `${row.chain}:${asset.symbol}`;
      put(row.day, key, asset.quantity);
      /* Rows arrive in day order, so the last write wins and that is the latest
         price on record. A later null does not erase an earlier price — a feed
         outage is not new information about value. */
      meta[key] = {
        label: `${asset.symbol} on ${row.chain}`,
        priceUsd: asset.priceUsd ?? meta[key]?.priceUsd ?? null,
        /* Sticky across days, and matched by name as well as by flag: the flag
           is additive and every row written before it existed has no opinion,
           but `Converted XPR` was derived on all of them. One day marking a key
           derived marks it derived — a position does not stop being a ratio
           conversion because a later writer forgot to say so. */
        derived:
          asset.derived === true || asset.symbol === 'Converted XPR' || meta[key]?.derived === true,
      };
    }
  }

  const series: AccrualReading[] = [...readings.entries()].map(([day, quantities]) => ({
    day,
    quantities,
  }));

  /* Disclosed rather than measured. `kineticUsd` is a dollar figure — the
     protocol reports a supplied balance in USD — so there is no quantity to
     difference. Only mentioned when the owner has actually had a position:
     naming a protocol nobody uses as "excluded" is noise, not candour. */
  const valueOnly = flareRows.some((row) => (row.kineticUsd ?? 0) !== 0)
    ? ['Kinetic lending on Flare']
    : [];

  return computeAccrualForecast(series, meta, valueOnly);
}
