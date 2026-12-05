/**
 * One owner's DeFi conditions worth acting on.
 *
 * The reading half of `shared/defiActionItems.ts`: it takes the overviews the
 * chain readers produced, hands them to the pure derivation, and owns no rules
 * of its own. Nothing is recomputed here — the overviews already carry
 * `loanRisk`'s drops, `xprStaking`'s vote status and `flarePools`' `inRange`, and
 * this file is not allowed a second opinion on any of them.
 *
 * Owner-scoped and UI-free, so the same list can be rendered on the overview
 * today and delivered by a scheduled alert job later without the two being able
 * to disagree. It takes the branded `Owner` every other store read in this
 * codebase takes rather than a raw id string, which is the mistake `owner.ts`
 * exists to make impossible; a cron job builds one the same way a request does.
 */

import type { FxRate } from '@/shared/currency';
import {
  deriveDefiActionItems,
  deriveUnreadChains,
  type DefiActionChain,
  type DefiActionInput,
  type DefiActionItem,
  type UnreadChain,
} from '@/shared/defiActionItems';

import { readDisplayFx } from './displayPrefs';
import { readDefiOverviews, type DefiOverviews } from './defiOverviews';
import type { Owner } from './owner';

/**
 * Which chains produced nothing at all, from the fan-out's own outcome.
 *
 * A null overview means `Promise.allSettled` rejected for that chain, and
 * nothing else: every reader early-returns an empty overview when the owner has
 * no wallets on it (see `readFlareStaking`), so null cannot mean "not
 * applicable". That is what makes this safe to report as a failure rather than
 * as a shrug — an owner with no Flare wallets can never be told Flare is
 * unreadable.
 */
function failedChains(overviews: DefiOverviews): DefiActionChain[] {
  const failed: DefiActionChain[] = [];
  if (!overviews.flare) failed.push('flare');
  if (!overviews.xpr) failed.push('xpr');
  if (!overviews.ethereum) failed.push('ethereum');
  return failed;
}

/**
 * The overviews in the shape the pure derivations want.
 *
 * One builder for both of them, because the whole point of
 * `deriveUnreadChains` is that it sees exactly what `deriveDefiActionItems`
 * saw. Two builders would let the warning drift away from the list it is
 * warning about.
 */
function toInput(overviews: DefiOverviews, fx?: FxRate): DefiActionInput {
  return {
    fx,
    xprStaking: overviews.xpr?.staking ?? null,
    loanStaking: overviews.xpr?.loanStaking ?? null,
    snipverse: overviews.xpr?.snipverse ?? null,
    metalXLending: overviews.xpr?.positions ?? [],
    flarePools: overviews.flare?.pools ?? null,
    aave: overviews.ethereum?.positions ?? [],
    xprPriceUsd: overviews.xpr?.xprPriceUsd ?? null,
    failedChains: failedChains(overviews),
  };
}

/**
 * Derivation only — separate so the snapshot can reuse one fan-out.
 *
 * `fx` is an argument rather than something looked up here, because this runs
 * once per owner inside the alert cron. See `DefiActionInput.fx`.
 */
export function deriveFromOverviews(
  overviews: DefiOverviews,
  fx?: FxRate
): DefiActionItem[] {
  return deriveDefiActionItems(toInput(overviews, fx));
}

/**
 * What the list above is missing, from the same reading.
 *
 * Not folded into `deriveFromOverviews`: the alert cron calls that one, and an
 * email about an RPC timeout is noise the reader cannot act on. Only the
 * overview asks this question, because only the overview is claiming to show a
 * complete board.
 */
export function unreadFromOverviews(overviews: DefiOverviews): UnreadChain[] {
  return deriveUnreadChains(toInput(overviews));
}

/**
 * The owner's items, in the owner's own display currency.
 *
 * The rate is read here rather than passed in because every caller of this
 * function wants the same thing — the list as this one person should see it —
 * and the two reads are independent, so they overlap.
 */
export async function getDefiActionItems(owner: Owner): Promise<DefiActionItem[]> {
  const [overviews, fx] = await Promise.all([
    readDefiOverviews(owner),
    readDisplayFx(owner),
  ]);
  return deriveFromOverviews(overviews, fx);
}
