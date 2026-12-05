/**
 * Where an owner's XPR actually is — the form split, slice 76.
 *
 * The brief: *"liquid, staked, unstaking, claimable staking rewards, supplied to
 * LOAN, in Metal X farms (XPR-equivalent), idle/other. Disjoint forms, no
 * double-count, refuse partial totals when a price is missing."*
 *
 * ## Why this is a real feature and not a restatement
 *
 * Hawkfolio already counts every one of these dollars. What it cannot currently
 * say is *which of them you could spend this minute*. Four of the forms below
 * arrive from the balance sweep as a **single** XPR row — `chains.ts` folds
 * liquid, staked, claimable and unstaking into one holding on purpose, because
 * they are the same token and the price feed keys off the symbol — and the other
 * forms arrive as separate XPR-denominated rows from three other contracts. So
 * the split is the one view the ledger structurally cannot give.
 *
 * ## Disjoint by custody, which is what makes it addable
 *
 * Each form is held by a different party, and that is the argument that no
 * dollar appears twice:
 *
 *  - liquid / staked / claimable / unstaking — the account itself, via `eosio`'s
 *    `votersxpr` and `refundsxpr`. Four states of one balance, and the four
 *    sources are distinct fields, not overlapping views.
 *  - supplied — held by `lending.loan`. Absent from `get_currency_balance`.
 *  - farm liquidity — held by `yield.farms`, as LP tokens, expressed in XPR by
 *    the constant-product identity (a pool with an XPR leg is worth twice that
 *    leg).
 *  - locked LOAN — held by `lock.token`, expressed in XPR at the measured pool
 *    ratio.
 *  - pending lending rewards — held by nobody. An accrual `lending.loan` has not
 *    yet written into a balance.
 *  - pending farm rewards — likewise held by nobody, accrued by `yield.farms`,
 *    expressed in XPR at the measured pool ratio of whatever token pays them
 *    (slice 79). A separate form from the lending accrual rather than one
 *    "rewards" bucket, because they are two contracts and either can be refused
 *    on its own.
 *  - SNIPS — liquid SNIPS sits in the account but is *not* XPR, so the sweep's
 *    XPR figure cannot contain it; staked SNIPS is held by `snipstke`. Both are
 *    expressed in XPR at the measured pool ratio and summed into one form,
 *    because to this breakdown they are one token in one protocol.
 *
 * Three things are deliberately **not** forms here:
 *
 *  - **SLOAN staked in `yield.farms`.** It is a receipt for the locked LOAN
 *    already counted, so listing it would double the same tokens. Its absence is
 *    not an omission and must not be reported as one.
 *  - **Borrowed XPR.** It is spendable, so it is already inside `liquid`, and it
 *    is owed back. It travels alongside the split as a liability figure, never as
 *    a form — folding a debt into an asset breakdown is the one mistake that
 *    makes a breakdown worse than no breakdown.
 *  - **Unclaimed SNIPS rewards.** `snipstke` settles a stake's reward only when
 *    the account touches that stake, so the stored figure is a floor of known age
 *    rather than a balance. It is not in net worth, so it is not a form — see
 *    `snipverse.ts`.
 *
 * ## Refusing the total
 *
 * A form whose XPR-equivalent cannot be measured — a pool with no XPR leg, LOAN
 * the price guards refused, an account that failed to read — takes the **total**
 * away with it. `totalXpr` and `totalUsd` go null and `omissions` says what is
 * missing, in words. The alternative is a total that reads as "all your XPR"
 * while quietly being some of it, which is the failure mode this codebase treats
 * as worse than a blank.
 *
 * Individual forms are never suppressed: everything measurable is still shown
 * with its own figure. It is only the sum that refuses.
 */

import type {
  LoanStakingOverview,
  ProtonLoanPosition,
  SnipverseOverview,
  XprFarmsOverview,
  XprFormSlice,
  XprFormSplit,
  XprStakingOverview,
} from '../../shared/portfolio';

/** Below this an XPR figure is a rounding remainder, not a position. */
const DUST_XPR = 1e-4;

/**
 * Forms whose XPR figure is a *conversion* rather than XPR itself — LP via the
 * constant-product identity, LOAN and METAL via a measured pool ratio. They move
 * with a second price, and the page marks them so a reader knows which.
 */
const DERIVED_FORMS = new Set<XprFormSlice['key']>([
  'farms',
  'locked',
  'rewards',
  'farmRewards',
  'snips',
]);

export interface XprFormInput {
  staking: XprStakingOverview;
  loanPositions: ProtonLoanPosition[];
  farms: XprFarmsOverview;
  loanStaking: LoanStakingOverview;
  snipverse: SnipverseOverview;
  /** Pending LOAN across every lending account, in LOAN. */
  pendingRewardLoan: number;
  /** The above in XPR. Null when the LOAN price or a depth guard refused. */
  pendingRewardXpr: number | null;
  xprPriceUsd: number | null;
}

export function xprFormSplit(input: XprFormInput): XprFormSplit {
  const omissions: string[] = [];

  let liquid = 0;
  let staked = 0;
  let unstaking = 0;
  let claimable = 0;
  for (const account of input.staking.accounts) {
    if (account.error) {
      // A stake that did not read is not a zero stake. Naming the account is the
      // difference between "you hold nothing there" and "we could not look".
      omissions.push(`${account.account}'s native stake could not be read`);
      continue;
    }
    liquid += account.liquidXpr;
    staked += account.stakedXpr;
    unstaking += account.unstakingXpr;
    claimable += account.claimableXpr;
  }
  if (input.staking.error) omissions.push('native staking could not be read');

  let supplied = 0;
  let borrowed = 0;
  for (const position of input.loanPositions) {
    if (position.error) {
      omissions.push(`${position.account}'s lending position could not be read`);
      continue;
    }
    for (const market of position.markets) {
      if (market.symbol !== 'XPR') continue;
      supplied += market.supplied;
      borrowed += market.borrowed;
    }
  }

  let farmXpr = 0;
  let farmRewardXpr = 0;
  for (const position of input.farms.positions) {
    if (position.error) {
      omissions.push(`${position.address}'s farm position could not be read`);
      continue;
    }
    for (const stake of position.stakes) {
      // Rewards are a separate accrual from the LP they accrued on, so they are
      // summed separately and refuse separately — a shallow pool for one reward
      // token must not take the pool liquidity's figure with it.
      for (const reward of stake.pending) {
        if (reward.xprEquivalent === null) {
          omissions.push(
            `${formatAmount(reward.quantity)} pending ${reward.symbol} could not be priced`
          );
          continue;
        }
        farmRewardXpr += reward.xprEquivalent;
      }

      if (stake.xprEquivalent !== null) {
        farmXpr += stake.xprEquivalent;
        continue;
      }
      // A *pool* we could not express in XPR is a genuine hole. A staked token
      // that is not LP at all — SLOAN — is knowingly excluded above and must not
      // be reported here, or the page cries about a gap it closed on purpose.
      if (stake.pool && stake.staked + stake.unstaked > DUST_XPR) {
        omissions.push(`${stake.pool.pair} liquidity has no XPR side`);
      }
    }
  }
  if (input.farms.error) omissions.push('Metal X farms could not be read');

  let lockedXpr = 0;
  let unpricedLockedLoan = 0;
  for (const position of input.loanStaking.positions) {
    if (position.error) {
      omissions.push(`${position.address}'s locked LOAN could not be read`);
      continue;
    }
    for (const lock of position.locks) {
      if (lock.xprEquivalent === null) unpricedLockedLoan += lock.loan;
      else lockedXpr += lock.xprEquivalent;
    }
  }
  if (unpricedLockedLoan > DUST_XPR) {
    omissions.push(`${formatAmount(unpricedLockedLoan)} locked LOAN could not be priced`);
  }
  if (input.loanStaking.error) omissions.push('locked LOAN could not be read');

  let snipsXpr = 0;
  let unpricedSnips = 0;
  for (const account of input.snipverse.accounts) {
    if (account.error) {
      omissions.push(`${account.account}'s SNIPS could not be read`);
      continue;
    }
    // Rewards are excluded on purpose and are not an omission — they are not in
    // net worth, so a split that named them would be describing a different sum.
    const held = account.liquid + account.staked;
    if (account.xprEquivalent === null) unpricedSnips += held;
    else snipsXpr += account.xprEquivalent;
  }
  if (unpricedSnips > DUST_XPR) {
    omissions.push(`${formatAmount(unpricedSnips)} SNIPS could not be priced`);
  }
  if (input.snipverse.error) omissions.push('SNIPS could not be read');

  let rewardXpr = 0;
  if (input.pendingRewardXpr !== null) {
    rewardXpr = input.pendingRewardXpr;
  } else if (input.pendingRewardLoan > DUST_XPR) {
    omissions.push(`${formatAmount(input.pendingRewardLoan)} pending LOAN could not be priced`);
  }

  const price = input.xprPriceUsd;
  const slice = (
    key: XprFormSlice['key'],
    label: string,
    detail: string,
    xpr: number
  ): XprFormSlice => ({
    key,
    label,
    detail,
    xpr,
    valueUsd: price === null ? null : xpr * price,
    /** XPR-equivalent forms are conversions, and the page marks them as such. */
    derived: DERIVED_FORMS.has(key),
  });

  const all: XprFormSlice[] = [
    slice('liquid', 'Liquid', 'Spendable now, and earning nothing while it sits.', liquid),
    slice('staked', 'Staked', 'Earning only while the account votes.', staked),
    slice('unstaking', 'Unstaking', 'Still yours, locked until the cooldown ends.', unstaking),
    slice('claimable', 'Staking rewards', 'Credited by the chain, waiting to be claimed.', claimable),
    slice('supplied', 'Supplied to lending', 'Held by Metal X Lending, earning supply yield.', supplied),
    slice('farms', 'Farm liquidity', 'Your share of Metal X pools, expressed in XPR.', farmXpr),
    slice('locked', 'Locked LOAN', 'LOAN locked for sLOAN, at the measured pool ratio.', lockedXpr),
    slice(
      'rewards',
      'Lending rewards',
      'LOAN earned by supplying, accrued but not yet claimed.',
      rewardXpr
    ),
    slice(
      'farmRewards',
      'Farm rewards',
      'Accrued by Metal X farms every half second, not yet claimed.',
      farmRewardXpr
    ),
    slice(
      'snips',
      'SNIPS on Snipverse',
      'Held and staked SNIPS, at the measured pool ratio.',
      snipsXpr
    ),
  ];

  // Zero forms are dropped rather than listed as zero: an owner who never
  // farmed does not need a farm row, and nine rows of nothing buries the two
  // that matter.
  const forms = all.filter((form) => form.xpr > DUST_XPR).sort((a, b) => b.xpr - a.xpr);

  const complete = omissions.length === 0;
  const sum = forms.reduce((total, form) => total + form.xpr, 0);

  return {
    forms,
    // Null rather than a smaller truth. See the header.
    totalXpr: complete ? sum : null,
    totalUsd: complete && price !== null ? sum * price : null,
    borrowedXpr: borrowed,
    omissions,
    complete,
  };
}

/** Enough decimals to be checkable on an explorer, without a wall of zeroes. */
function formatAmount(amount: number): string {
  return amount.toLocaleString('en-US', { maximumFractionDigits: 4 });
}
