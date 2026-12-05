/**
 * XPR Network native staking — read-only.
 *
 * Staked XPR is not a separate asset. The wallet reader in `chains.ts` already
 * folds liquid, staked, claimable and unstaking XPR into one holding, because
 * all four are the same token and slice 28 groups by symbol. So this file adds
 * **no value to the portfolio** — it explains a number that is already there.
 * That is worth doing anyway, for one reason:
 *
 * ## Staking without voting earns nothing, and says nothing
 *
 * XPR pays staking rewards only to accounts that vote for at least
 * `globalsxpr.min_bp_reward` block producers (four, today). An account that
 * stakes and never votes carries the full lock-up, shows a healthy staked
 * balance in every wallet UI, and accrues exactly zero — permanently, with no
 * warning anywhere. Sampling 400 `votersxpr` rows found six such accounts, one
 * of them holding a large balance. `isqualified` is the flag, and surfacing it is
 * most of the point of this module.
 *
 * ## Where the numbers come from
 *
 * All from the `eosio` system contract:
 *  - `votersxpr` — `staked`, `isqualified`, `claimamount`, `lastclaim`
 *  - `voters`    — the producers this account voted for
 *  - `refundsxpr`— XPR mid-unstake, with the request time
 *  - `globalsd`  — network totals and the current distribution pool
 *  - `globalsxpr`— the protocol's periods: unstake, claim, distribution
 *
 * ## Why there is no network APY here
 *
 * The obvious derivation — `pool ÷ totalrstaked`, annualised over
 * `process_interval` — comes out at 2.79%, and it is wrong. Compared against
 * observed accrual it understates the real rate by a consistent factor:
 * accounts across several distribution cohorts land on the same ratio to four
 * significant figures, which rules out noise and means the model is right in
 * *shape* and off by a single scale factor somewhere in how `pool` is stored
 * between rounds. Two readings fit that factor equally well — the stored
 * `pool` is a net figure that gets grossed up, or the distribution runs more
 * often than `process_interval` claims — and this code cannot distinguish them
 * without a history node. (The interval reading is the weaker of the two:
 * `processtime` had not advanced for longer than the interval after the last round, which is
 * only consistent with a period longer than that.)
 *
 * So rather than publish a rate built on an unexplained constant, this returns
 * the raw distribution facts and, per account, a **measured** yield: rewards
 * actually accrued, over the stake that earned them, over the elapsed time.
 * That needs no model at all. The measured yield lands higher than that naive
 * figure (around 3–4% in observed periods).
 */

import type {
  XprStakingAccount,
  XprStakingNetwork,
  XprStakingOverview,
  XprStakingVote,
} from '@/shared/portfolio';

import {
  XPR_TOKEN_CONTRACT,
  XPR_UNITS,
  cleanXprAccount,
  fetchXprSystemRow,
  xprChainCall,
  xprTableRows,
} from './chains';
import { dbWallets } from './db';
import type { Owner } from './owner';

const SECONDS_PER_YEAR = 365 * 24 * 60 * 60;

/**
 * Rewards land in `claimamount` in discrete rounds, not continuously, so a
 * window shorter than a couple of rounds measures rounding rather than yield.
 * A day is two rounds at the current twelve-hour cadence.
 */
const MIN_MEASURE_SECONDS = 24 * 60 * 60;

/** A stake this small cannot produce a meaningful rate — it produces noise. */
const MIN_MEASURE_STAKE = 1;

/**
 * Protocol state is identical for every account, so it is read once per minute
 * and shared. Same arrangement, and same reasoning, as `protonLoan.ts`.
 */
const PROTOCOL_TTL_MS = 60_000;

interface Protocol {
  network: XprStakingNetwork;
  /** Producer name → its published URL, for linking a vote somewhere useful. */
  producerUrls: Map<string, string>;
}

let cached: { at: number; value: Promise<Protocol> } | null = null;

function loadProtocol(): Promise<Protocol> {
  const now = Date.now();
  if (cached && now - cached.at < PROTOCOL_TTL_MS) return cached.value;
  const value = readProtocol().catch((error) => {
    // Drop the failed promise so the next caller retries. Caching a rejection
    // would turn one bad minute into a bad hour.
    cached = null;
    throw error;
  });
  cached = { at: now, value };
  return value;
}

/** `int64` arrives as a number when it fits and a string when it does not. */
function toNumber(value: unknown): number {
  const parsed = typeof value === 'string' ? Number(value) : Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Raw integer units → whole XPR. */
function toXpr(value: unknown): number {
  return toNumber(value) / XPR_UNITS;
}

/** Parses an Antelope asset string such as `"120.0000 XPR"`. */
function parseXprAsset(value: unknown): number {
  if (typeof value !== 'string') return 0;
  const [amount, ticker] = value.trim().split(/\s+/);
  // A different symbol is a different token, not a rounding difference.
  if (ticker !== 'XPR') return 0;
  const parsed = Number(amount);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Unix seconds → ISO, treating 0 and nonsense as "never". */
function secondsToIso(value: number): string | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  return new Date(value * 1000).toISOString();
}

/**
 * `time_point_sec` arrives as `"2026-01-15T12:00:00"` with no zone marker, and
 * it is UTC. Without the `Z` the runtime reads it as local time.
 */
function parseChainTimeSeconds(value: unknown): number {
  if (typeof value !== 'string') return 0;
  const ms = Date.parse(/[Zz]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value}Z`);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

async function readProtocol(): Promise<Protocol> {
  const [totals, params, producers] = await Promise.all([
    xprChainCall('get_table_rows', {
      json: true, code: 'eosio', scope: 'eosio', table: 'globalsd', limit: 1,
    }),
    xprChainCall('get_table_rows', {
      json: true, code: 'eosio', scope: 'eosio', table: 'globalsxpr', limit: 1,
    }),
    // Bounded on purpose. Only the producers an account actually voted for get
    // rendered, and nobody votes for a producer outside the ranked set.
    xprTableRows('eosio', 'eosio', 'producers', 200),
  ]);

  const g = totals?.rows?.[0] ?? {};
  const p = params?.rows?.[0] ?? {};

  const cycleSeconds = toNumber(p.process_interval) || 43_200;
  const lastDistribution = toNumber(g.processtime);

  const producerUrls = new Map<string, string>();
  for (const row of producers) {
    const url = typeof row?.url === 'string' ? row.url.trim() : '';
    // Producers self-report this field; anything that is not an https URL is
    // not going in an href.
    if (row?.owner && /^https:\/\/\S+$/i.test(url)) producerUrls.set(String(row.owner), url);
  }

  return {
    network: {
      totalStakedXpr: toXpr(g.totalstaked),
      qualifiedStakedXpr: toXpr(g.totalrstaked),
      qualifiedVoters: toNumber(g.totalrvoters),
      poolPerCycleXpr: toXpr(g.pool),
      cycleSeconds,
      lastDistributionAt: secondsToIso(lastDistribution),
      nextDistributionAt: secondsToIso(lastDistribution + cycleSeconds),
      unstakeSeconds: toNumber(p.unstake_period) || 86_400,
      claimIntervalSeconds: toNumber(p.voters_claim_interval) || 86_400,
      minProducerVotes: toNumber(p.min_bp_reward) || 4,
    },
    producerUrls,
  };
}

interface WalletRef {
  walletId: string;
  label: string;
  address: string;
}

function emptyAccount(wallet: WalletRef, account: string): XprStakingAccount {
  return {
    walletId: wallet.walletId,
    label: wallet.label,
    account,
    liquidXpr: 0,
    stakedXpr: 0,
    claimableXpr: 0,
    unstakingXpr: 0,
    unstakeReadyAt: null,
    qualified: false,
    producers: [],
    lastClaimAt: null,
    claimableFrom: null,
    measuredApyPct: null,
    measuredOverDays: null,
    totalXpr: 0,
    error: null,
  };
}

async function readAccount(wallet: WalletRef, protocol: Protocol): Promise<XprStakingAccount> {
  const account = cleanXprAccount(wallet.address);
  const empty = emptyAccount(wallet, account);

  try {
    const [balances, staker, votes, refund] = await Promise.all([
      xprChainCall('get_currency_balance', {
        code: XPR_TOKEN_CONTRACT,
        account,
        symbol: 'XPR',
      }),
      fetchXprSystemRow('votersxpr', account),
      fetchXprSystemRow('voters', account),
      fetchXprSystemRow('refundsxpr', account),
    ]);

    const liquidXpr = parseXprAsset(Array.isArray(balances) ? balances[0] : null);
    const stakedXpr = toXpr(staker?.staked);
    const claimableXpr = toXpr(staker?.claimamount);
    const unstakingXpr = parseXprAsset(refund?.quantity);

    const requestedAt = parseChainTimeSeconds(refund?.request_time);
    const lastClaim = toNumber(staker?.lastclaim);

    const votedFor: string[] = (Array.isArray(votes?.producers) ? votes.producers : []).map(
      (name: unknown) => String(name)
    );
    const producers: XprStakingVote[] = votedFor.map((producer) => ({
      producer,
      url: protocol.producerUrls.get(producer) ?? null,
    }));

    /*
     * The realised rate, and the only yield figure on this page that is an
     * observation rather than a model: rewards the chain actually credited,
     * over the stake that earned them, over the wall-clock it took.
     *
     * It is an average across the window, so a stake that changed size or a
     * network rate that drifted both blur it — which is why the window length
     * travels with it rather than being hidden.
     */
    const elapsed = Math.floor(Date.now() / 1000) - lastClaim;
    const measurable =
      lastClaim > 0 &&
      elapsed >= MIN_MEASURE_SECONDS &&
      stakedXpr >= MIN_MEASURE_STAKE &&
      claimableXpr > 0;

    return {
      ...empty,
      liquidXpr,
      stakedXpr,
      claimableXpr,
      unstakingXpr,
      unstakeReadyAt:
        unstakingXpr > 0 && requestedAt > 0
          ? secondsToIso(requestedAt + protocol.network.unstakeSeconds)
          : null,
      // Absent from `votersxpr` entirely means never staked, which is not the
      // same as staking and failing to qualify — but it earns the same nothing,
      // and the UI only shows this next to a non-zero stake.
      qualified: Boolean(staker?.isqualified),
      producers,
      lastClaimAt: secondsToIso(lastClaim),
      // Never claimed means there is no cooldown to report, not a cooldown that
      // expired in 1970.
      claimableFrom:
        lastClaim > 0 ? secondsToIso(lastClaim + protocol.network.claimIntervalSeconds) : null,
      measuredApyPct: measurable
        ? (claimableXpr / stakedXpr) * (SECONDS_PER_YEAR / elapsed) * 100
        : null,
      measuredOverDays: measurable ? elapsed / 86_400 : null,
      totalXpr: liquidXpr + stakedXpr + claimableXpr + unstakingXpr,
    };
  } catch (error) {
    // One unreadable account must not blank the others, same as the lending
    // reader. The card renders with its own error line.
    return { ...empty, error: (error as Error).message };
  }
}

/**
 * One account's stake, without needing a wallet record for it.
 *
 * The seam any "look up any XPR account" feature would use, and the one this
 * module's live checks go through.
 */
export async function readXprStakingAccount(account: string): Promise<XprStakingAccount> {
  const name = cleanXprAccount(account);
  return readAccount({ walletId: '', label: name, address: name }, await loadProtocol());
}

/**
 * Native staking for every connected XPR account.
 *
 * Never throws: a protocol-level failure comes back on `error` with an empty
 * account list, because this is one section of a page and the lending half
 * below it is perfectly capable of rendering without it.
 */
export async function readXprStaking(owner: Owner): Promise<XprStakingOverview> {
  const wallets = await dbWallets.fetch({ ...owner.filter, chain: 'xpr' }, { limit: 20 });
  if (wallets.length === 0) {
    return { accounts: [], network: null, error: null };
  }

  let protocol: Protocol;
  try {
    protocol = await loadProtocol();
  } catch (error) {
    return { accounts: [], network: null, error: (error as Error).message };
  }

  const accounts = await Promise.all(
    wallets.map((wallet) =>
      readAccount(
        {
          walletId: wallet._id.toString(),
          label: wallet.label,
          address: wallet.address,
        },
        protocol
      )
    )
  );

  return { accounts, network: protocol.network, error: null };
}
