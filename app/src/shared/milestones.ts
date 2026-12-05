/**
 * The milestones that earn the mark a moment.
 *
 * A **fixed, enumerated** set, not a scheme. An open-ended one ("any round
 * number") would fire on $200k, $300k, $400k and stop meaning anything, and
 * every rule added by hand later would need its own migration to keep the
 * already-fired record honest. Eleven types, closed set, one row each per user.
 *
 * Ordered by significance, most significant first. Only ever one moment is
 * shown, so when a user qualifies for several at once — importing a large
 * portfolio does exactly that — this order decides which one they see.
 */
export const MILESTONE_TYPES = [
  'net_worth_1m',
  'net_worth_100k',
  'net_worth_10k',
  'first_year_anniversary',
  'hundred_positions',
  /**
   * One chain's recorded DeFi footprint reached $100k, then $10k.
   *
   * Deliberately **per chain, and never a sum across chains**. Each chain records
   * its footprint on its own schedule, so adding four of them together produces a
   * figure measured at four different moments — the same reason the overview's
   * DeFi section shows no aggregate total. A milestone that fires on a number the
   * app refuses to display anywhere would be unverifiable by the person receiving
   * it.
   */
  'defi_footprint_100k',
  'defi_footprint_10k',
  /** Capital at work on three chains at once. */
  'defi_three_chains',
  /**
   * Three asset classes held at once — a portfolio rather than a position.
   *
   * Below `defi_three_chains` on purpose. Capital deployed across three chains
   * is a thing the owner went and did; holding three classes can happen by
   * connecting one wallet that already had them. Worth a mark, not the loudest
   * one available.
   */
  'three_asset_classes',
  /** The first DeFi position of any size, on any chain. */
  'first_defi_position',
  'first_wallet_connected',
] as const;

export type MilestoneType = (typeof MILESTONE_TYPES)[number];

/** What the server needs to know to decide. All of it already recorded. */
export interface MilestoneFacts {
  /** Latest recorded total value, or null with no history yet. */
  totalValue: number | null;
  /** Positions in that same reading. */
  positions: number;
  /** Whether any wallet is connected. */
  hasWallet: boolean;
  /** Days between the first recorded day and today. */
  trackedDays: number;
  /**
   * The largest single chain's latest recorded DeFi footprint, in USD. Null when
   * no chain has a priced day — which is not the same as zero, and must not fire
   * anything.
   */
  largestChainDefiUsd: number | null;
  /**
   * Chains with a recorded DeFi day. Counted from recorded days rather than from
   * a live read, so deciding a milestone never costs an RPC call.
   */
  defiChains: number;
  /**
   * Asset classes carrying a **priced** value in the latest recorded reading.
   *
   * Priced, because `byClass` is zero-filled across every class the app knows
   * about — an unpriced holding leaves its class sitting at zero, and counting
   * zeroes would fire this on a portfolio the app cannot actually value. A
   * class the owner holds but the app has not priced yet does not count until
   * it does.
   */
  assetClasses: number;
}

/**
 * Which milestones the facts satisfy, in significance order.
 *
 * Pure, and deliberately says nothing about what has already fired — that is the
 * server-side record's job. Keeping the two separate is what makes the condition
 * testable without a database.
 */
export function qualifyingMilestones(facts: MilestoneFacts): MilestoneType[] {
  const value = facts.totalValue ?? 0;
  /* Null means unmeasured, and an unmeasured footprint fires nothing. Zero is the
     safe stand-in *only* because both thresholds are well above it. */
  const defiUsd = facts.largestChainDefiUsd ?? 0;

  return MILESTONE_TYPES.filter((type) => {
    switch (type) {
      case 'net_worth_1m':
        return value >= 1_000_000;
      case 'net_worth_100k':
        return value >= 100_000;
      case 'net_worth_10k':
        return value >= 10_000;
      case 'first_year_anniversary':
        /* A *full* year of tracking, so 364 days does not count. Measured from
           the first recorded day rather than from signup: this is about the
           history the user has, not about how long ago they made an account. */
        return facts.trackedDays >= 365;
      case 'hundred_positions':
        return facts.positions >= 100;
      case 'defi_footprint_100k':
        return defiUsd >= 100_000;
      case 'defi_footprint_10k':
        return defiUsd >= 10_000;
      case 'defi_three_chains':
        /* Three, not four: four would require Ethereum *and* XRP *and* XPR *and*
           Flare, which is a configuration coincidence rather than an achievement. */
        return facts.defiChains >= 3;
      case 'three_asset_classes':
        /* Three is where a holding becomes a portfolio. Two is a pair — crypto
           and cash is the default state of anyone who has bought anything —
           and four would put this behind a class most owners never hold. */
        return facts.assetClasses >= 3;
      case 'first_defi_position':
        /* Counted in chains, not dollars, on purpose — the first position is worth
           marking even on a chain whose footprint the app cannot price yet. */
        return facts.defiChains > 0;
      case 'first_wallet_connected':
        return facts.hasWallet;
    }
  });
}
