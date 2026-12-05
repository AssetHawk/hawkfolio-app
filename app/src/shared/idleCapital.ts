/**
 * Idle capital — which positions are earning nothing, and what the alternative
 * is actually worth.
 *
 * Hawkfolio already tells you *that* FLR is idle (the Flare page's five-way form
 * split, and the nudge under it). This module answers the question that follows:
 * how much is that costing? It exists so the answer is computed in one place,
 * with one set of refusals, rather than in the copy of whichever card is being
 * written that week.
 *
 * ## Where the projected difference comes from
 *
 * Not an advertised APY, and not a network average — this app publishes neither,
 * for the reasons `xprStaking.ts` sets out. The rate is **the one the owner's own
 * earning FLR has actually been earning**, taken from the measured accrual
 * forecast (`server/portfolio/accrual.ts`), divided by the quantity that was
 * earning it:
 *
 *     usdPerFlrPerDay = measuredUsdPerDay / (delegated + validator + liquid)
 *
 * So "moving this would earn about $X" means "at the rate your own delegated FLR
 * has been paying". Every input is a reading. When either input is missing the
 * card still names the idle position and the fix, and simply carries no number —
 * an unnumbered true statement beats a numbered guess.
 *
 * ## Thresholds exist so this surface stays high-signal
 *
 * A card is a claim on attention. Nagging about 4 FLR would teach the reader to
 * ignore the surface, which is worse than never having built it, so a contact has
 * to clear `MIN_IDLE_USD`, and where a projection exists it also has to clear
 * `MIN_PROJECTED_USD` over the horizon. Nothing clearing the bar means no cards
 * at all — never an empty container explaining that it is empty.
 */

/** Idle capital worth less than this is not worth a card. */
export const MIN_IDLE_USD = 25;

/**
 * A projected horizon gain under this is not worth acting on, so publishing it
 * would be inviting a transaction that costs more than it returns.
 */
export const MIN_PROJECTED_USD = 1;

/** How far ahead the projected difference is stated. Matches the forecast river. */
export const IDLE_HORIZON_DAYS = 30;

/** One radar contact: a specific idle position and the specific thing to do. */
export interface IdleContact {
  /** Stable across refreshes, so React keys and entrance animations don't churn. */
  id: string;
  /** Ticker, as held. */
  asset: string;
  /** The form it is in right now — the reason it earns nothing. */
  form: string;
  quantity: number;
  usdValue: number;
  /** Where it would earn instead. Named, not "a better venue". */
  venue: string;
  /** What the owner would actually have to do. Imperative, one step. */
  action: string;
  /**
   * Projected extra over `IDLE_HORIZON_DAYS`, at the owner's own measured rate,
   * or `null` when no rate has been measured yet.
   */
  projectedUsd: number | null;
  /** Where the numbers behind this card live. */
  to: string;
}

/** What the spotlight publishes. An empty `contacts` means: render nothing. */
export interface IdleSpotlight {
  contacts: IdleContact[];
  horizonDays: number;
  /**
   * Plain-language statement of where the rate came from, or `null` when no
   * contact carries a projection. Shown next to the numbers, because a
   * projection without its basis is just a number with an air of authority.
   */
  basis: string | null;
  /** Day key of the reading these quantities came from. */
  asOf: string | null;
}

/** The Flare reading this module needs, already flattened. */
export interface FlareIdleInput {
  /** Wrapped FLR with nobody's vote power pointed at it. Earns nothing. */
  wrappedIdle: number;
  /** Plain FLR. Carries no vote power at all until it is wrapped. */
  native: number;
  /** The three earning forms, which set the denominator of the measured rate. */
  delegated: number;
  validator: number;
  liquid: number;
  flrPriceUsd: number | null;
  /** Measured USD/day of accrual across all FLR forms, or null. */
  accrualUsdPerDay: number | null;
  asOf: string | null;
}

/**
 * The per-token, per-day rate the owner's own FLR is measurably earning.
 *
 * Exported for its tests, and because the guard clauses *are* the contract:
 * without a price the value is unknowable, and without an earning quantity the
 * division is meaningless rather than merely uncertain.
 */
export function measuredUsdPerFlrPerDay(input: FlareIdleInput): number | null {
  if (input.accrualUsdPerDay === null || input.accrualUsdPerDay <= 0) return null;
  const earning = input.delegated + input.validator + input.liquid;
  if (earning <= 0) return null;
  return input.accrualUsdPerDay / earning;
}

/**
 * Both idle states of FLR, as separate contacts.
 *
 * Separate because the fixes are different — unwrapped FLR needs a wrap *then* a
 * delegation, wrapped-but-undelegated needs only the delegation — and a single
 * card saying "some FLR isn't earning" would leave the reader to work out which
 * situation they are in from a number that reads the same either way.
 */
export function buildFlareIdleContacts(input: FlareIdleInput): IdleContact[] {
  const price = input.flrPriceUsd;
  // Fail closed on price, exactly as net worth does: an unpriced position is
  // omitted, never valued at zero and never sorted as though it were small.
  if (price === null || !(price > 0)) return [];

  const perFlrPerDay = measuredUsdPerFlrPerDay(input);

  const candidates: Array<Omit<IdleContact, 'usdValue' | 'projectedUsd'>> = [
    {
      id: 'flare-wrapped-idle',
      asset: 'FLR',
      form: 'wrapped, not delegated',
      quantity: input.wrappedIdle,
      venue: 'FTSO delegation',
      action: 'Point its vote power at an FTSO provider',
      to: '/defi/flare',
    },
    {
      id: 'flare-native',
      asset: 'FLR',
      form: 'unwrapped',
      quantity: input.native,
      venue: 'WFLR, then FTSO delegation',
      action: 'Wrap it to WFLR, then delegate',
      to: '/defi/flare',
    },
  ];

  return candidates
    .map((candidate) => {
      const usdValue = candidate.quantity * price;
      const projectedUsd =
        perFlrPerDay === null ? null : candidate.quantity * perFlrPerDay * IDLE_HORIZON_DAYS;
      return { ...candidate, usdValue, projectedUsd };
    })
    .filter((contact) => {
      if (contact.usdValue < MIN_IDLE_USD) return false;
      if (contact.projectedUsd !== null && contact.projectedUsd < MIN_PROJECTED_USD) return false;
      return true;
    })
    // Largest opportunity first: the surface is glanceable, so the top card has
    // to be the one worth reading if only one is read.
    .sort((a, b) => (b.projectedUsd ?? b.usdValue) - (a.projectedUsd ?? a.usdValue));
}

/** Assembles the published shape from whatever chains had something to say. */
export function buildIdleSpotlight(flare: FlareIdleInput | null): IdleSpotlight {
  const contacts = flare ? buildFlareIdleContacts(flare) : [];
  const projected = contacts.some((contact) => contact.projectedUsd !== null);

  return {
    contacts,
    horizonDays: IDLE_HORIZON_DAYS,
    basis: projected
      ? 'At the rate your own delegated and staked FLR has actually been earning over the days recorded.'
      : null,
    asOf: flare?.asOf ?? null,
  };
}
