/**
 * One owner's display currency, resolved into a usable rate.
 *
 * The rate is returned alongside the preference rather than fetched separately
 * by the client, for the same reason Kinetic moved inside the Flare read: two
 * fetches can disagree. A page that has the currency but not yet the rate would
 * render every figure as an em dash for a moment, which looks exactly like a
 * broken feed.
 */

import {
  DEFAULT_CURRENCY,
  USD_RATE,
  isDisplayCurrency,
  type DisplayCurrency,
  type FxRate,
} from '@/shared/currency';

import { dbDisplayPrefs } from './db';
import { fxRatesFetchedAt, getFxRates } from './fxRates';
import type { Owner } from './owner';

export async function readDisplayCurrency(owner: Owner): Promise<DisplayCurrency> {
  const row = await dbDisplayPrefs.findOne(owner.filter);
  /* Validated on read, not just on write. The allowlist can shrink — a
     currency withdrawn from `DISPLAY_CURRENCIES` must not leave an account
     stuck rendering against a rate nothing fetches any more. */
  return isDisplayCurrency(row?.currency) ? row.currency : DEFAULT_CURRENCY;
}

/** The rate for one currency, or a null rate if it could not be read. */
export async function resolveFxRate(currency: DisplayCurrency): Promise<FxRate> {
  if (currency === 'USD') return USD_RATE;
  const rates = await getFxRates();
  const rate = rates[currency];
  return {
    currency,
    rate: typeof rate === 'number' ? rate : null,
    fetchedAt: fxRatesFetchedAt(),
  };
}

export async function readDisplayFx(owner: Owner): Promise<FxRate> {
  return resolveFxRate(await readDisplayCurrency(owner));
}

export async function saveDisplayCurrency(
  owner: Owner,
  currency: DisplayCurrency
): Promise<FxRate> {
  await dbDisplayPrefs.upsertOne(owner.filter, {
    $set: { currency, updatedAt: new Date() },
    $setOnInsert: { ...owner.stamp },
  });
  return resolveFxRate(currency);
}
