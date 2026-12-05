/**
 * The Blockscout ingestion engine, shared by every EVM chain we read history
 * for.
 *
 * ## Why this file exists
 *
 * All of this was written for Flare and lived in `flareLedger.ts`. When
 * Ethereum needed the same history, the choice was to copy ~250 lines of
 * assembly logic or to name the parts of it that are actually about Flare and
 * lift out the rest. Copying loses: the assembly is where the subtle bugs are,
 * and they are the kind that produce a confident wrong number rather than a
 * crash. The `transactionHash`-not-`hash` trap on `txlistinternal` once turned
 * hundreds of separate internal transfers into a single huge "reward"; a second
 * copy of that code is a second place for it to come back.
 *
 * So: everything here is true of any Blockscout instance. Everything that is
 * true of a *particular* chain — which contracts matter, what `deposit()` means
 * on it, which tokens are trusted — is supplied by a {@link BlockscoutSpec} and
 * lives in that chain's own file.
 *
 * ## What Blockscout gives us
 *
 * Three endpoints, each showing a different slice of the same transactions:
 *
 * - `txlist` — every transaction the address sent or received. Carries gas and
 *   the 4-byte `methodId`, but **not** a decoded function name.
 * - `tokentx` — every ERC-20 movement. Carries the token, the amount, and —
 *   crucially — Blockscout's *decoded* `functionName` for the parent call.
 * - `txlistinternal` — native coin moved *inside* a call. Not optional on any
 *   chain: unwrapping WETH or WFLR returns the native coin this way, as do
 *   Flare's validator rewards, and without it those arrive as calls with no
 *   amount attached.
 *
 * The asymmetry drives the design. `txlist` knows a call happened but not what
 * it was called; `tokentx` knows what it was called but only for transactions
 * that moved a token. Rather than hardcode a table of selectors and hope, the
 * engine **learns the selector→name mapping from `tokentx` during the same
 * ingest** and applies it back to `txlist` rows. The account's own history
 * teaches us what its own selectors mean, which is both more accurate than
 * guessing and self-maintaining as new protocols appear.
 *
 * ## Trust
 *
 * Token symbols come from the chain and are attacker-chosen. Registry tokens
 * keep their real symbol; everything else is either a plain ASCII ticker that
 * survived `sanitizeSymbol` or, failing that, the bare contract address.
 * Nothing outside the registry is ever marked `verified`, and nothing
 * unverified may be priced or summed.
 */

import {
  LEDGER_KIND_LABELS,
  sanitizeSymbol,
  type LedgerChain,
  type LedgerConfidence,
  type LedgerKind,
} from '@/shared/ledger';
import { dbLedgerEntries } from './db';
import { getJson, sleep } from './http';
import type { Owner } from './owner';

/**
 * XDC's Cloudflare rule taught us that Node's fetch sends no user-agent and
 * some explorers reject that outright. Cheap insurance, applied everywhere.
 */
const HEADERS = { 'user-agent': 'Hawkfolio/1.0' };

export const ZERO = '0x0000000000000000000000000000000000000000';

/** Blockscout's page ceiling. Larger values are silently clamped. */
const PAGE_SIZE = 1000;

/**
 * How many pages of each endpoint to walk. At 1,000 rows a page this covers
 * 8,000 transactions per address per endpoint — a bound rather than an
 * open-ended loop against a keyless API.
 */
const MAX_PAGES = 8;

/** Courtesy gap between explorer calls. Keyless, so we behave. */
const THROTTLE_MS = 400;

/* ------------------------------------------------------------ chain spec --- */

/**
 * Contracts whose identity changes what a call *means*.
 *
 * `inboundKind` is the classification to apply when the user *received*
 * something from this contract; omitting it means the contract is only being
 * named, not classified, and the function-name rules decide.
 */
export interface KnownContract {
  label: string;
  inboundKind?: LedgerKind;
}

/** The minimum a registry entry has to say for the ledger to use it. */
export interface TokenSpec {
  symbol: string;
  decimals: number;
}

export interface Classification {
  kind: LedgerKind;
  confidence: LedgerConfidence;
}

/** Everything a chain's classifier gets to look at. */
export interface ClassifyInput {
  /** Decoded function name, lower-cased. Empty string when unknown. */
  name: string;
  /** The contract called, lower-cased. Empty when unknowable. */
  to: string;
  assets: MovedAsset[];
  inflow: boolean;
  outflow: boolean;
  mintedFromZero: boolean;
  burnedToZero: boolean;
}

/**
 * One chain's answer to "what does this explorer's data mean here".
 *
 * Everything chain-shaped is in this object so the engine below never has to
 * ask which chain it is running on.
 */
export interface BlockscoutSpec {
  /**
   * Stored on every row and used as part of the upsert identity.
   *
   * Typed as `LedgerChain` rather than `string`, which means a new chain cannot
   * be ingested until it is also in `LEDGER_CHAIN_META` — i.e. until the pages
   * know it exists. That is the drift this type is here to prevent.
   */
  chain: LedgerChain;
  /** Base URL of the Blockscout instance, no trailing slash. */
  explorer: string;
  /** Native coin ticker, e.g. `FLR` or `ETH`. */
  nativeSymbol: string;
  /** Pseudo-address the native coin is recorded under. */
  nativeAddress: string;
  /** Trusted tokens, keyed by lower-cased contract address. */
  tokens: Record<string, TokenSpec>;
  /** Contracts worth naming, keyed by lower-cased address. */
  knownContracts: Record<string, KnownContract>;
  /** Last-resort protocol naming by decoded function name, lower-cased keys. */
  functionProtocols: Record<string, string>;
  /** Selectors we recognise without help from `tokentx`. */
  staticSelectors: Record<string, string>;
  /**
   * Decide what a transaction was. Rules should be ordered by how much
   * evidence they rest on, strongest first — see the wrap/mint ordering in
   * `flareLedger.ts` for why that ordering is the whole algorithm.
   */
  classify(input: ClassifyInput): Classification;
}

/* ----------------------------------------------------------------- types --- */

export interface RawTx {
  hash: string;
  blockNumber: string;
  timeStamp: string;
  from: string;
  to: string;
  value: string;
  gasUsed: string;
  gasPrice: string;
  methodId?: string;
  isError?: string;
}

export interface RawTokenTx {
  hash: string;
  blockNumber: string;
  timeStamp: string;
  from: string;
  to: string;
  value: string;
  contractAddress: string;
  tokenSymbol?: string;
  tokenDecimal?: string;
  methodId?: string;
  functionName?: string;
}

/**
 * A native-coin move inside a call.
 *
 * **The parent transaction is `transactionHash`, not `hash`.** `txlist` and
 * `tokentx` both call it `hash`; this endpoint alone does not. Reading the
 * wrong field does not throw — every row simply groups under `undefined`, and
 * the whole account's internal value lands on one invented entry. On the Flare
 * account this was first written against, that produced a single "validator
 * reward" equal to the sum of hundreds of internal transfers, which is
 * wrong by orders of magnitude. Testing caught it; nothing else would have.
 *
 * `isError` matters here in a way it does not on `txlist`: a reverted internal
 * call still appears, and counting its value would credit the user with coins
 * they never received.
 */
export interface RawInternalTx {
  transactionHash: string;
  blockNumber: string;
  timeStamp: string;
  from: string;
  to: string;
  value: string;
  isError?: string;
  type?: string;
}

export interface MovedAsset {
  address: string;
  symbol: string | null;
  amount: number;
  direction: 'in' | 'out';
  verified: boolean;
}

/* ------------------------------------------------------------- fetching --- */

async function fetchPaged<T>(
  explorer: string,
  action: string,
  address: string
): Promise<T[]> {
  const out: T[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const url =
      `${explorer}/api?module=account&action=${action}&address=${address}` +
      `&page=${page}&offset=${PAGE_SIZE}&sort=desc`;
    const body = await getJson(url, HEADERS, 30_000);
    const rows: T[] = Array.isArray(body?.result) ? body.result : [];
    out.push(...rows);
    if (rows.length < PAGE_SIZE) break;
    await sleep(THROTTLE_MS);
  }
  return out;
}

/* -------------------------------------------------------------- decoding --- */

/**
 * Convert a raw integer string to a number, given decimals.
 *
 * Deliberately goes through `BigInt` rather than `Number(raw) / 10 ** dec`: a
 * value like an 18-decimal balance exceeds `Number.MAX_SAFE_INTEGER` long
 * before it exceeds any real balance, and the naive form loses precision
 * silently. Splitting into whole and fractional parts keeps every significant
 * digit that a float can represent.
 */
export function scale(raw: string, decimals: number): number {
  let value: bigint;
  try {
    value = BigInt(raw);
  } catch {
    return 0;
  }
  if (value === 0n) return 0;
  const negative = value < 0n;
  if (negative) value = -value;
  const divisor = 10n ** BigInt(decimals);
  const whole = value / divisor;
  const fraction = value % divisor;
  const result = Number(whole) + Number(fraction) / Number(divisor);
  return negative ? -result : result;
}

/**
 * Resolve one token transfer into a displayable asset.
 *
 * The registry wins outright — a real `USD₮0` shows its real symbol, and its
 * decimals come from our own record rather than the contract's claim. Outside
 * the registry we fall back to the chain's `tokenSymbol`, but only after
 * `sanitizeSymbol` has had a chance to reject it, and never marked verified.
 * A rejected symbol becomes `null` and the UI shows the address.
 */
export function resolveAsset(
  row: RawTokenTx,
  direction: 'in' | 'out',
  tokens: Record<string, TokenSpec>
): MovedAsset {
  const address = (row.contractAddress || '').toLowerCase();
  const spec = tokens[address];

  if (spec) {
    return {
      address,
      symbol: spec.symbol,
      amount: scale(row.value, spec.decimals),
      direction,
      verified: true,
    };
  }

  const decimals = Number(row.tokenDecimal);
  return {
    address,
    symbol: sanitizeSymbol(row.tokenSymbol),
    amount: scale(row.value, Number.isFinite(decimals) ? decimals : 18),
    direction,
    verified: false,
  };
}

/**
 * The sentence shown on the row.
 *
 * Built from the classification and the assets rather than from the raw
 * function name, so that two protocols spelling the same action differently
 * still read the same way. Unverified tokens contribute a shortened address,
 * never their claimed symbol.
 */
export function describe(
  kind: LedgerKind,
  assets: MovedAsset[],
  protocol: string | null
): string {
  const show = (a: MovedAsset) => {
    const amount =
      a.amount >= 1000
        ? a.amount.toLocaleString('en-US', { maximumFractionDigits: 2 })
        : Number(a.amount.toPrecision(6)).toString();
    const symbol = a.symbol ?? `${a.address.slice(0, 6)}…${a.address.slice(-4)}`;
    return `${amount} ${symbol}`;
  };

  const ins = assets.filter((a) => a.direction === 'in');
  const outs = assets.filter((a) => a.direction === 'out');
  const base = LEDGER_KIND_LABELS[kind];
  const via = protocol ? ` · ${protocol}` : '';

  switch (kind) {
    case 'swap':
      if (outs.length && ins.length) {
        return `Swap ${outs.map(show).join(' + ')} → ${ins.map(show).join(' + ')}${via}`;
      }
      break;
    case 'reward_claim':
    case 'reward_auto':
      if (ins.length) {
        return `${base} ${ins.map(show).join(' + ')}${via}`;
      }
      break;
    case 'wrap':
    case 'unwrap':
    case 'stake':
    case 'unstake':
    case 'lp_add':
    case 'lp_remove':
    case 'fasset_mint':
    case 'fasset_redeem':
    case 'borrow':
    case 'repay': {
      const parts = [...outs, ...ins];
      if (parts.length) return `${base} ${parts.map(show).join(' + ')}${via}`;
      break;
    }
    case 'transfer_in':
      if (ins.length) return `Received ${ins.map(show).join(' + ')}`;
      break;
    case 'transfer_out':
      if (outs.length) return `Sent ${outs.map(show).join(' + ')}`;
      break;
    default:
      break;
  }
  return protocol ? `${base}${via}` : base;
}

/* -------------------------------------------------------------- ingestion --- */

export interface IngestResult {
  address: string;
  scanned: number;
  written: number;
  error: string | null;
}

/**
 * Read one address's whole history off a Blockscout instance and write it to
 * the ledger.
 *
 * Idempotent: identity is `(userId, chain, txHash, address)`, and a re-run
 * updates the classification while preserving anything the user has edited.
 * That split is why the upsert names its `$set` fields explicitly instead of
 * replacing the document — a blanket replace would silently discard a label
 * the user typed.
 */
export async function ingestBlockscoutAddress(
  owner: Owner,
  walletId: string,
  rawAddress: string,
  spec: BlockscoutSpec
): Promise<IngestResult> {
  const address = rawAddress.toLowerCase();

  let txs: RawTx[];
  let tokenTxs: RawTokenTx[];
  let internalTxs: RawInternalTx[];
  try {
    txs = await fetchPaged<RawTx>(spec.explorer, 'txlist', address);
    await sleep(THROTTLE_MS);
    tokenTxs = await fetchPaged<RawTokenTx>(spec.explorer, 'tokentx', address);
    await sleep(THROTTLE_MS);
    internalTxs = await fetchPaged<RawInternalTx>(spec.explorer, 'txlistinternal', address);
  } catch (error) {
    return {
      address,
      scanned: 0,
      written: 0,
      error: error instanceof Error ? error.message : 'Explorer unavailable',
    };
  }

  /**
   * Learn selector → function name from the rows Blockscout decoded for us,
   * then apply it to the ones it did not. `txlist` never carries a decoded
   * name; `tokentx` does, and both carry `methodId`. So any selector the
   * account has ever used alongside a token transfer becomes readable
   * everywhere — including on the calls where nothing moved.
   */
  const selectorNames = new Map<string, string>();
  for (const row of tokenTxs) {
    const id = row.methodId ? `0x${row.methodId.replace(/^0x/, '')}` : null;
    const name = row.functionName?.split('(')[0]?.trim();
    if (id && name && !selectorNames.has(id)) selectorNames.set(id, name);
  }

  /** Group token movements by their parent transaction. */
  const movementsByHash = new Map<string, RawTokenTx[]>();
  for (const row of tokenTxs) {
    const list = movementsByHash.get(row.hash) ?? [];
    list.push(row);
    movementsByHash.set(row.hash, list);
  }

  /**
   * Group native internal moves the same way, dropping the ones that reverted
   * and the ones that do not touch this address. Contract-to-contract hops
   * inside a swap are real but none of the user's business.
   */
  const internalByHash = new Map<string, RawInternalTx[]>();
  for (const row of internalTxs) {
    if (row.isError === '1') continue;
    const from = (row.from || '').toLowerCase();
    const to = (row.to || '').toLowerCase();
    if (from !== address && to !== address) continue;
    const list = internalByHash.get(row.transactionHash) ?? [];
    list.push(row);
    internalByHash.set(row.transactionHash, list);
  }

  /**
   * Every hash we know about. Token transfers and internal payouts can arrive
   * without a matching `txlist` row when the user was not the sender — a
   * reward pushed to them by an executor, for instance — so the union of all
   * three sources is the real event set.
   */
  const byHash = new Map<string, RawTx | null>();
  for (const tx of txs) byHash.set(tx.hash, tx);
  for (const hash of movementsByHash.keys()) {
    if (!byHash.has(hash)) byHash.set(hash, null);
  }
  for (const hash of internalByHash.keys()) {
    if (!byHash.has(hash)) byHash.set(hash, null);
  }

  const operations: (() => Promise<unknown>)[] = [];
  let written = 0;

  for (const [hash, tx] of byHash) {
    const movements = movementsByHash.get(hash) ?? [];
    const internals = internalByHash.get(hash) ?? [];
    const reference = tx ?? movements[0] ?? internals[0];
    if (!reference) continue;

    /* --- assets --- */
    const assets: MovedAsset[] = [];
    let mintedFromZero = false;
    let burnedToZero = false;

    for (const row of movements) {
      const from = (row.from || '').toLowerCase();
      const to = (row.to || '').toLowerCase();
      if (from === ZERO) mintedFromZero = true;
      if (to === ZERO) burnedToZero = true;
      // A self-transfer would otherwise produce two opposing rows that cancel
      // visually but read as a swap; count it once, as neither.
      if (to === address && from !== address) {
        assets.push(resolveAsset(row, 'in', spec.tokens));
      } else if (from === address && to !== address) {
        assets.push(resolveAsset(row, 'out', spec.tokens));
      }
    }

    /**
     * The native coin, which `tokentx` cannot see.
     *
     * Two sources, summed rather than picked between: the value carried by the
     * outer call (`txlist.value`) and every internal move touching this
     * address. They are genuinely separate legs of the same transaction — an
     * unwrap sends 0 with the call and receives the coin internally — so
     * taking one and ignoring the other loses a real amount either way.
     */
    let nativeIn = 0;
    let nativeOut = 0;

    if (tx) {
      const value = scale(tx.value || '0', 18);
      if (value > 0) {
        const from = (tx.from || '').toLowerCase();
        const to = (tx.to || '').toLowerCase();
        if (to === address && from !== address) nativeIn += value;
        else if (from === address && to !== address) nativeOut += value;
      }
    }

    for (const row of internals) {
      const value = scale(row.value || '0', 18);
      if (value <= 0) continue;
      const from = (row.from || '').toLowerCase();
      const to = (row.to || '').toLowerCase();
      if (to === address && from !== address) nativeIn += value;
      else if (from === address && to !== address) nativeOut += value;
    }

    // Netted, because a call that pays the coin out and refunds part of it back
    // is one movement to the user, not two that read as a swap of ETH for ETH.
    const nativeNet = nativeIn - nativeOut;
    if (nativeNet > 0) {
      assets.push({
        address: spec.nativeAddress,
        symbol: spec.nativeSymbol,
        amount: nativeNet,
        direction: 'in',
        verified: true,
      });
    } else if (nativeNet < 0) {
      assets.push({
        address: spec.nativeAddress,
        symbol: spec.nativeSymbol,
        amount: -nativeNet,
        direction: 'out',
        verified: true,
      });
    }

    /**
     * Identity of the call.
     *
     * Deliberately **not** falling back to a token transfer's `to` — on an
     * executor-triggered claim there is no `txlist` row and that field is the
     * user's own address, which would name the user as their own counterparty
     * and lose the protocol entirely. Where the outer call is invisible to us,
     * the contract that paid is the better answer: the sender of whatever
     * arrived.
     */
    const inboundSource =
      internals.find((r) => (r.to || '').toLowerCase() === address)?.from ??
      movements.find(
        (r) =>
          (r.to || '').toLowerCase() === address &&
          (r.from || '').toLowerCase() !== ZERO
      )?.from;
    const target = (tx?.to || inboundSource || '').toLowerCase();

    const methodId = tx?.methodId
      ? `0x${tx.methodId.replace(/^0x/, '')}`
      : movements[0]?.methodId
        ? `0x${movements[0].methodId.replace(/^0x/, '')}`
        : null;

    const decodedName =
      movements.find((m) => m.functionName)?.functionName?.split('(')[0]?.trim() ||
      (methodId
        ? selectorNames.get(methodId) ?? spec.staticSelectors[methodId] ?? null
        : null);

    const { kind, confidence } = spec.classify({
      name: (decodedName ?? '').toLowerCase(),
      to: target,
      assets,
      inflow: assets.some((a) => a.direction === 'in'),
      outflow: assets.some((a) => a.direction === 'out'),
      mintedFromZero,
      burnedToZero,
    });

    const protocol =
      spec.knownContracts[target]?.label ??
      spec.functionProtocols[(decodedName ?? '').toLowerCase()] ??
      null;

    /**
     * Gas is only the user's cost when the user sent the transaction. A reward
     * pushed to them was paid for by someone else, and attributing it here
     * would invent an expense they never had.
     */
    const isSender = (tx?.from || '').toLowerCase() === address;
    const fee =
      tx && isSender
        ? scale((BigInt(tx.gasUsed || '0') * BigInt(tx.gasPrice || '0')).toString(), 18)
        : 0;

    const timestamp = new Date(Number(reference.timeStamp) * 1000);

    operations.push(() =>
      dbLedgerEntries.upsertOne(
        { ...owner.filter, chain: spec.chain, txHash: hash, address },
        {
          $set: {
            walletId,
            blockNumber: Number(reference.blockNumber),
            timestamp,
            kind,
            confidence,
            protocol,
            counterparty: target || null,
            methodId,
            assets,
            fee,
            autoLabel: describe(kind, assets, protocol),
            ingestedAt: new Date(),
          },
          /**
           * Only on insert. A re-ingest must not reach into fields the user
           * owns — `userLabel`, `internalTransfer` and `kindOverride` are
           * theirs, and silently resetting an edit would be worse than not
           * refreshing at all.
           */
          $setOnInsert: {
            ...owner.stamp,
            chain: spec.chain,
            txHash: hash,
            address,
          },
        }
      )
    );
    written++;
  }

  // Thunks, not promises: pushing `upsertOne(...)` directly would start all
  // ~2,400 writes the moment they were queued and exhaust the connection pool
  // before the first `await`. Deferring lets the batching below mean something.
  const BATCH = 100;
  for (let i = 0; i < operations.length; i += BATCH) {
    await Promise.all(operations.slice(i, i + BATCH).map((run) => run()));
  }

  return { address, scanned: byHash.size, written, error: null };
}
