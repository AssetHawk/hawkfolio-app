/**
 * DeFi conditions worth doing something about.
 *
 * A read-and-derive layer, and nothing more. Every fact below is already
 * computed by the chain readers — `flarePools` decides `inRange`, `loanRisk`
 * derives the drop to liquidation, `xprStaking` decides `qualified`,
 * `loanStaking` decides `unlockable` — and this module's whole job is to notice
 * which of those facts a person would want to act on and put them in one list.
 * Nothing here re-reads a chain and nothing here recomputes a risk figure; if a
 * number appears in an item, a reader can find the same number on the page the
 * item links to.
 *
 * Pure, so the same derivation serves the overview panel today and a scheduled
 * alert job later without either one being able to drift from the other. The
 * server half — reading the overviews for one owner — lives in
 * `server/portfolio/defiActionItems.ts`.
 *
 * Two things this deliberately does *not* do:
 *
 * - **It does not invent an onset.** `sinceIso` is set only where the chain
 *   itself records when the condition began: a lock's `unlocksAt`, an unstake's
 *   ready time. Nothing records the day an account stopped voting or a range
 *   position drifted out, so those items carry no `sinceIso` rather than a
 *   plausible-looking guess, and the sort degrades to a stable order instead of
 *   pretending to know which came first.
 * - **It does not compare FXRP vault rates.** A vault's `rate` is FXRP per
 *   share measured against that vault's own launch at exactly 1.000000, so a
 *   lower rate means a younger vault at least as often as it means a worse one.
 *   Ranking two vaults by it would be a number that looks like a comparison and
 *   isn't. It needs a per-vault start date this app does not have; noted as a
 *   follow-up, not shipped as a guess.
 */

import { formatQuantity } from '@/client/lib/format';
import { USD_RATE, formatMoney, type FxRate } from '@/shared/currency';
import type {
  AaveWalletPosition,
  FlarePoolsOverview,
  LoanStakingOverview,
  ProtonLoanPosition,
  SnipverseOverview,
  XprStakingOverview,
} from '@/shared/portfolio';

/**
 * The chains an item can belong to.
 *
 * These are the app's own DeFi routes, not a list of ledgers. FXRP is not one
 * of them on purpose: FXRP vaults and FAsset pools live on Flare, are inside
 * Flare's totals already, and giving them a chain of their own would show the
 * same dollars twice.
 */
export type DefiActionChain = 'flare' | 'xrp' | 'xpr' | 'ethereum';

export type DefiActionSeverity = 'info' | 'warning' | 'critical';

/** One condition, one row, one place to go and see it. */
export interface DefiActionItem {
  /**
   * `${chain}:${kind}:${positionId}` — stable across reads, so the same
   * condition keeps the same id and a later alert job can tell "still true"
   * from "true again".
   */
  id: string;
  chain: DefiActionChain;
  severity: DefiActionSeverity;
  /** One line, sentence case, naming the position and the condition. */
  headline: string;
  /** What acting on it is worth, or what it costs to leave. Optional. */
  detail?: string;
  /** Deep link to the section that explains it — never just the page top. */
  href: string;
  /** Only when the chain records when the condition began. */
  sinceIso?: string;
}

/**
 * Everything the derivation needs, already read.
 *
 * Each field is nullable because chains fail independently: a Flare RPC outage
 * must cost the reader their Flare items, not their XPR ones.
 */
export interface DefiActionInput {
  xprStaking: XprStakingOverview | null;
  loanStaking: LoanStakingOverview | null;
  snipverse: SnipverseOverview | null;
  metalXLending: ProtonLoanPosition[];
  flarePools: FlarePoolsOverview | null;
  aave: AaveWalletPosition[];
  /** For pricing the XPR a non-voting account is giving up. Null is fine. */
  xprPriceUsd: number | null;
  /**
   * Chains whose **whole** read rejected, so none of the fields above carry
   * anything for them.
   *
   * This cannot be inferred here and must be told. A null `flarePools` and a
   * Flare read that rejected look identical from inside this module, and the
   * difference between them is the difference between "no conditions" and "no
   * information" — which is the one distinction `deriveUnreadChains` exists to
   * preserve. `server/portfolio/defiActionItems.ts` fills it from the
   * `allSettled` outcome that produced the overviews.
   */
  failedChains?: DefiActionChain[];
  /**
   * The currency the money in these headlines should read in.
   *
   * Passed in rather than read from anywhere, because this module runs in two
   * places with different answers: on the client for one reader, and inside the
   * alert cron for *many* readers in a single pass. A module-level "current
   * currency" would leak one person's setting into another person's email.
   *
   * Optional, and USD when omitted — the figures are stored in dollars, so
   * omitting it is not a default so much as the identity conversion.
   */
  fx?: FxRate;
}

/**
 * How long a condition has been true, in words, or nothing.
 *
 * Lives here rather than in the email renderer because it formats a field of
 * `DefiActionItem`, and the overview and the digest must not disagree about how
 * old the same condition is. It was private to `shared/alerts.ts` until the
 * overview needed it too; that was the moment it stopped being an email detail.
 *
 * Only ever a whole number of days or hours, never a minute count: `sinceIso` is
 * set from when a *read* first saw the condition, not from the block that caused
 * it, so precision below an hour would be precision this app does not have.
 * Anything younger than an hour, or dated in the future by a clock skew, says
 * nothing at all rather than "0 hours".
 */
export function sinceLabel(sinceIso: string | undefined, now: Date): string | null {
  if (!sinceIso) return null;
  const began = Date.parse(sinceIso);
  if (!Number.isFinite(began)) return null;
  const hours = Math.floor((now.getTime() - began) / 3_600_000);
  if (hours < 1) return null;
  if (hours < 48) return `True for ${hours} hour${hours === 1 ? '' : 's'}`;
  return `True for ${Math.floor(hours / 24)} days`;
}

/**
 * How close to liquidation is close enough to say something.
 *
 * A 15% fall in one collateral asset is an ordinary week in crypto, so a
 * position that cannot survive one is worth a row on the overview.
 */
export const RISK_DROP_PCT = 15;

/** Anchors on the chain pages. Ids are set on the sections themselves. */
const HREF = {
  xprStaking: '/defi/xpr#xpr-staking',
  loanStaking: '/defi/xpr#loan-staking',
  snipverse: '/defi/xpr#snipverse',
  metalXLending: '/defi/xpr#metalx-lending',
  flarePools: '/defi/flare#flare-pools',
  aave: '/defi/ethereum#aave-lending',
} as const;

/**
 * Money in the reader's currency, from an input that carries the rate.
 *
 * Every dollar figure in every headline goes through here. With no `fx` it is
 * byte-for-byte `formatUsd` — same bands, same rounding — so the USD output of
 * this module is unchanged by the currency feature existing.
 */
function money(input: DefiActionInput, usd: number | null): string {
  return formatMoney(usd, input.fx ?? USD_RATE);
}

const SEVERITY_RANK: Record<DefiActionSeverity, number> = {
  critical: 0,
  warning: 1,
  info: 2,
};

/**
 * The rate a *non-voting* account is missing out on.
 *
 * It cannot be that account's own `measuredApyPct` — it earned nothing, so its
 * measurement is either null or zero, and quoting zero would say the condition
 * costs nothing. It also cannot be a network APY: `xprStaking.ts` refuses to
 * publish one because the pool figure understates what lands in accounts.
 *
 * What is left is the owner's own evidence — the accounts of theirs that *do*
 * vote, weighted by the stake that produced each measurement. Null when they
 * have no qualified account measured yet, in which case the item stays
 * qualitative rather than borrowing a number from somewhere else.
 */
export function measuredStakingApyPct(staking: XprStakingOverview | null): number | null {
  if (!staking) return null;

  let weighted = 0;
  let stake = 0;
  for (const account of staking.accounts) {
    if (!account.qualified || account.measuredApyPct === null) continue;
    if (account.stakedXpr <= 0) continue;
    weighted += account.measuredApyPct * account.stakedXpr;
    stake += account.stakedXpr;
  }

  return stake > 0 ? weighted / stake : null;
}

/** XPR staked into an account that votes for too few producers to earn. */
function notVotingItems(input: DefiActionInput): DefiActionItem[] {
  const staking = input.xprStaking;
  if (!staking) return [];

  const apyPct = measuredStakingApyPct(staking);
  const minVotes = staking.network?.minProducerVotes ?? 4;

  return staking.accounts
    .filter((account) => account.stakedXpr > 0 && !account.qualified)
    .map((account) => {
      /* Monthly rather than annual: the fix takes a minute, so the interesting
         horizon is the next one, not the next year. */
      const missedXprPerMonth = apyPct === null ? null : (account.stakedXpr * apyPct) / 100 / 12;
      const missedUsd =
        missedXprPerMonth !== null && input.xprPriceUsd !== null
          ? missedXprPerMonth * input.xprPriceUsd
          : null;

      let detail: string;
      if (missedXprPerMonth === null) {
        detail = `${formatQuantity(account.stakedXpr)} XPR is locked and earning nothing. Voting for ${minVotes} producers starts the rewards; nothing has to be unstaked.`;
      } else {
        const value = missedUsd === null ? '' : ` (${money(input, missedUsd)})`;
        detail = `${formatQuantity(account.stakedXpr)} XPR is locked and earning nothing — about ${formatQuantity(missedXprPerMonth)} XPR a month${value} at the rate your voting accounts are measured at. Voting for ${minVotes} producers starts it; nothing has to be unstaked.`;
      }

      return {
        id: `xpr:not_voting:${account.account}`,
        chain: 'xpr' as const,
        severity: 'warning' as const,
        headline: `${account.label} is staked but not voting`,
        detail,
        href: HREF.xprStaking,
      };
    });
}

/** A concentrated-liquidity position the price has left behind. */
function outOfRangeItems(input: DefiActionInput): DefiActionItem[] {
  const pools = input.flarePools;
  if (!pools) return [];

  const items: DefiActionItem[] = [];
  for (const wallet of pools.wallets) {
    for (const position of wallet.positions) {
      /* Unverified positions are rendered collapsed and unvalued on the Flare
         page, so an item about one would point at a row that states nothing. */
      if (position.inRange || !position.verified) continue;

      /* Symbols are non-null on a verified position by construction, but the
         fallback is cheap and "null/USDT" on a screen is not. */
      const pair = `${position.token0.symbol ?? 'token'}/${position.token1.symbol ?? 'token'}`;
      const subject =
        position.valueUsd === null
          ? 'The liquidity'
          : `${money(input, position.valueUsd)} of liquidity`;
      items.push({
        id: `flare:pool_out_of_range:${position.tokenId}`,
        chain: 'flare',
        severity: 'warning',
        headline: `${pair} position is out of range on ${position.venue}`,
        detail: `${subject} has converted to one side and is earning no fees until the price comes back or the range is moved.`,
        href: HREF.flarePools,
      });
    }
  }
  return items;
}

/** Metal X Lending: how far one deposit can fall before liquidation. */
function metalXRiskItems(input: DefiActionInput): DefiActionItem[] {
  const items: DefiActionItem[] = [];

  for (const position of input.metalXLending) {
    if (position.borrowedUsd <= 0) continue;

    /* `collateralDrops` is already the answer, per asset, from `loanRisk.ts`.
       The tightest non-null one is the condition; nulls mean no fall in that
       asset alone can reach the threshold, which is not a warning. */
    const tightest = position.collateralDrops
      .filter((drop) => drop.dropPct !== null)
      .sort((a, b) => (a.dropPct ?? 0) - (b.dropPct ?? 0))[0];

    const liquidatable = position.healthFactor !== null && position.healthFactor < 1;
    if (!liquidatable && (!tightest || (tightest.dropPct ?? 100) > RISK_DROP_PCT)) continue;

    if (liquidatable) {
      items.push({
        id: `xpr:lending_liquidatable:${position.account}`,
        chain: 'xpr',
        severity: 'critical',
        headline: `${position.label} can be liquidated on Metal X Lending now`,
        detail: `${money(input, position.borrowedUsd)} borrowed against a limit of ${money(input, position.borrowLimitUsd)}. Repaying or adding collateral is the only thing that moves it.`,
        href: HREF.metalXLending,
      });
      continue;
    }

    const drop = tightest as (typeof position.collateralDrops)[number];
    items.push({
      id: `xpr:lending_risk:${position.account}`,
      chain: 'xpr',
      severity: 'warning',
      headline: `${position.label} is close to liquidation on Metal X Lending`,
      detail: `A ${Math.round(drop.dropPct ?? 0)}% fall in ${drop.symbol} alone reaches the threshold, with every other price held still.`,
      href: HREF.metalXLending,
    });
  }

  return items;
}

/**
 * Aave: the same question, answered from the health factor.
 *
 * Aave gives no per-asset sensitivity, so this is the uniform case — every
 * deposit falling together — which is exact arithmetic rather than a summary of
 * per-asset drops: liquidation arrives when collateral × threshold × (1 − d)
 * equals the debt, so d = 1 − 1 ÷ HF. The wording says "together", because that
 * is the assumption doing the work.
 */
function aaveRiskItems(input: DefiActionInput): DefiActionItem[] {
  const items: DefiActionItem[] = [];

  for (const position of input.aave) {
    const hf = position.healthFactor;
    if (hf === null || position.debtUsd <= 0) continue;

    if (hf < 1) {
      items.push({
        id: `ethereum:lending_liquidatable:${position.address}`,
        chain: 'ethereum',
        severity: 'critical',
        headline: `${position.label} can be liquidated on Aave now`,
        detail: `Health factor ${hf.toFixed(2)}, with ${money(input, position.debtUsd)} borrowed against ${money(input, position.collateralUsd)} of collateral.`,
        href: HREF.aave,
      });
      continue;
    }

    const dropPct = (1 - 1 / hf) * 100;
    if (dropPct > RISK_DROP_PCT) continue;

    items.push({
      id: `ethereum:lending_risk:${position.address}`,
      chain: 'ethereum',
      severity: 'warning',
      headline: `${position.label} is close to liquidation on Aave`,
      detail: `Health factor ${hf.toFixed(2)} — a ${Math.round(dropPct)}% fall across every deposit together reaches the threshold.`,
      href: HREF.aave,
    });
  }

  return items;
}

/** A LOAN tranche whose term has passed and is still sitting in the contract. */
function unlockedLoanItems(input: DefiActionInput): DefiActionItem[] {
  const staking = input.loanStaking;
  if (!staking) return [];

  const items: DefiActionItem[] = [];
  for (const position of staking.positions) {
    if (position.unlockableLoan <= 0) continue;

    const unlocked = position.locks.filter((lock) => lock.unlockable);
    /* A real onset, not a guess: the contract records when each term ended, and
       the earliest one is when this condition started being true. */
    const sinceIso = unlocked
      .map((lock) => lock.unlocksAt)
      .sort()
      .at(0);

    const valued = unlocked.reduce<number | null>(
      (sum, lock) => (sum === null || lock.valueUsd === null ? null : sum + lock.valueUsd),
      0
    );
    const worth = valued === null ? '' : ` (${money(input, valued)})`;

    items.push({
      id: `xpr:loan_unlocked:${position.address}`,
      chain: 'xpr',
      severity: 'warning',
      headline: `${formatQuantity(position.unlockableLoan)} LOAN is unlocked and unclaimed`,
      detail: `${unlocked.length === 1 ? 'One tranche' : `${unlocked.length} tranches`} on ${position.label} finished their term${worth} and can be withdrawn or locked again for a fresh multiplier.`,
      href: HREF.loanStaking,
      ...(sinceIso ? { sinceIso } : {}),
    });
  }

  return items;
}

/**
 * A SNIPS stake whose lock term has ended and is still sitting in the contract.
 *
 * The same condition as an unlocked LOAN tranche, and phrased with the same
 * care. What it claims is only what the contract records: the term is over, so
 * the tokens can be withdrawn or locked again. It does **not** claim the stake
 * has stopped earning or dropped a multiplier — `snipstke` publishes no evidence
 * either way, and "you are losing rewards" would be this app guessing at a
 * contract's internals and calling it a warning.
 *
 * Only `info`, for that reason. Nothing is at risk; there is simply a choice
 * available that a holder may not know is available.
 *
 * A *future* unlock is not an item at all. Nothing can be done about it, and a
 * list of things to do is worth less for every line on it that cannot be acted
 * on. The date is on the page, where a countdown belongs.
 */
function unlockedSnipsItems(input: DefiActionInput): DefiActionItem[] {
  const snipverse = input.snipverse;
  if (!snipverse) return [];

  const items: DefiActionItem[] = [];
  for (const account of snipverse.accounts) {
    const unlocked = account.staked - account.locked;
    /* Guarded against float dust rather than `> 0`: `staked` and `locked` are
       summed separately, so an entirely locked stake can subtract to 1e-11. */
    if (!(unlocked > 1) || account.error) continue;

    /* SNIPS is priced as an XPR equivalent, and `valueUsd` covers liquid and
       staked together, so the unlocked slice has no dollar figure of its own to
       quote. It is left out rather than apportioned — a share of a total is not
       a measurement of a part. */
    items.push({
      id: `xpr:snips_unlocked:${account.account}`,
      chain: 'xpr',
      severity: 'info',
      headline: `${formatQuantity(unlocked)} SNIPS is out of its lock term`,
      detail: `On ${account.label}. It can be withdrawn, or locked again for a longer term and a higher multiplier${
        snipverse.maxMultiplier !== null ? ` — up to ${snipverse.maxMultiplier}×` : ''
      }.`,
      href: HREF.snipverse,
      ...(account.unlockedSince ? { sinceIso: account.unlockedSince } : {}),
    });
  }

  return items;
}

/**
 * Every condition worth acting on, worst first.
 *
 * The secondary sort is by how long the condition has persisted, oldest first —
 * but only where the chain records an onset. Items without one sort after those
 * with one and then by id, which is stable across reads: an item must not
 * change places on the screen just because a refetch happened.
 */
export function deriveDefiActionItems(input: DefiActionInput): DefiActionItem[] {
  const items = [
    ...notVotingItems(input),
    ...outOfRangeItems(input),
    ...metalXRiskItems(input),
    ...aaveRiskItems(input),
    ...unlockedLoanItems(input),
    ...unlockedSnipsItems(input),
  ];

  /* Dedupe on id, so a wallet read twice cannot double a warning. */
  const unique = new Map<string, DefiActionItem>();
  for (const item of items) {
    if (!unique.has(item.id)) unique.set(item.id, item);
  }

  return [...unique.values()].sort((a, b) => {
    const bySeverity = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (bySeverity !== 0) return bySeverity;

    if (a.sinceIso && b.sinceIso && a.sinceIso !== b.sinceIso) {
      return a.sinceIso < b.sinceIso ? -1 : 1;
    }
    if (a.sinceIso && !b.sinceIso) return -1;
    if (!a.sinceIso && b.sinceIso) return 1;

    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/* ------------------------------------------------ what could not be read --- */

/**
 * A chain whose conditions are **not fully represented** in the derived list.
 *
 * The reason this type exists at all: every field on `DefiActionInput` is
 * nullable so that chains fail independently, and the consequence is that a
 * failed read and a clean board produce the same empty list. On a surface whose
 * whole job is "is anything wrong", those two must never look alike. A reader
 * who is told nothing is wrong when in fact nothing was read has been misled by
 * the app, and they will find out from the liquidation rather than from here.
 */
export interface UnreadChain {
  chain: DefiActionChain;
  /**
   * True when the chain produced nothing at all — its reader rejected. False
   * when part of it answered and part did not, which is the commoner case: one
   * address in five timing out, or a protocol-wide read failing while the
   * per-account ones succeeded.
   */
  whole: boolean;
}

/**
 * Chains that can produce an item at all.
 *
 * XRP is deliberately absent. Nothing in `DefiActionInput` carries XRPL data,
 * because no condition here is derived from an AMM position — so reporting the
 * XRP Ledger as "unread, conditions may be missing" would raise an alarm about
 * a list that has never contained an XRP row and never could. A false alarm on
 * a trust surface costs more than the silence it replaces. If an XRPL condition
 * is ever added, add `'xrp'` here in the same slice.
 */
const ITEM_BEARING_CHAINS: DefiActionChain[] = ['flare', 'xpr', 'ethereum'];

/** Any truthy error across a list of things that each report their own. */
function anyError(entries: Array<{ error: string | null }> | undefined): boolean {
  return (entries ?? []).some((entry) => entry.error !== null);
}

/**
 * Which chains this list is incomplete for, in `ITEM_BEARING_CHAINS` order.
 *
 * Pure, and deliberately separate from `deriveDefiActionItems` rather than
 * folded into its return: the alert cron consumes the items and must not start
 * emailing people about read failures, while the overview consumes both. One
 * function returning both would have made the cron's correct behaviour the
 * result of ignoring a field, which is the kind of correctness that lasts until
 * the next refactor.
 *
 * Partial failure counts. An overview-level `error` and a single account's
 * `error` are both reasons an item might be missing, and the reader is owed the
 * same warning either way — only the wording differs.
 */
export function deriveUnreadChains(input: DefiActionInput): UnreadChain[] {
  const failed = new Set(input.failedChains ?? []);

  const partial: Record<DefiActionChain, boolean> = {
    flare: input.flarePools?.error != null || anyError(input.flarePools?.wallets),
    xpr:
      input.xprStaking?.error != null ||
      input.loanStaking?.error != null ||
      input.snipverse?.error != null ||
      anyError(input.xprStaking?.accounts) ||
      anyError(input.loanStaking?.positions) ||
      anyError(input.snipverse?.accounts) ||
      anyError(input.metalXLending),
    ethereum: anyError(input.aave),
    /* Never set: see `ITEM_BEARING_CHAINS`. Present so the record is total and
       a new chain cannot be added without deciding this. */
    xrp: false,
  };

  return ITEM_BEARING_CHAINS.filter(
    (chain) => failed.has(chain) || partial[chain]
  ).map((chain) => ({ chain, whole: failed.has(chain) }));
}
