/**
 * XRP Ledger transaction history — ingestion and classification.
 *
 * The Flare ingester reads three explorer endpoints and stitches them together.
 * XRPL needs nothing of the kind: `account_tx` returns every transaction that
 * touched the account, each carrying its full `meta`, and `meta` contains the
 * before-and-after of every ledger object the transaction changed. So instead of
 * interpreting each transaction type's own fields — `Amount` on a Payment,
 * `TakerPays` on an OfferCreate, `Amount`/`Amount2` on an AMMDeposit — this file
 * computes what moved from **balance deltas** and treats the transaction type as
 * a label for *why* it moved.
 *
 * That is not a stylistic preference. Reading declared fields is wrong often
 * enough to matter:
 *
 * - a Payment with `tfPartialPayment` delivers less than `Amount` says;
 * - an OfferCreate crossing the book moves amounts that appear nowhere in the
 *   transaction, because they come from whichever offers it happened to consume;
 * - an AMMDeposit's LP token amount is not in the transaction at all;
 * - a transaction that failed with `tec…` still charged a fee and moved nothing,
 *   while its declared fields describe what it *would* have done.
 *
 * Balance deltas are immune to all four, because they are the ledger's own
 * accounting rather than the sender's intent.
 *
 * ## The fee trap — the highest-consequence line in this file
 *
 * On XRPL the fee is deducted from the same XRP balance as everything else, so
 * the delta for a sender is `movement − fee`. A TrustSet moves nothing, yet its
 * delta is a real −12 drops. Booking that as movement would give this account
 * **thousands of phantom XRP outflows** — one per transaction — and many of them
 * (TrustSets, cancelled offers, NFT offers) would be *pure* fee with no movement
 * at all, each one arriving in the cost-basis engine as a micro-disposal of XRP.
 * So the fee is added back to the XRP leg whenever the account is the sender,
 * and the leg is dropped if what remains is zero. The fee still exists — it is
 * reported in its own field, once, which is where a fee total should come from.
 *
 * ## What this cannot see, and says so
 *
 * XRPL AMM trading fees accrue *inside the pool*: an LP's share grows without
 * any transaction ever being written. There is no claim event to record, which
 * means the claims tracker will be empty for XRP and that is the truthful
 * answer rather than an oversight. Likewise many XRPL projects distribute
 * rewards as ordinary Payments, indistinguishable by shape from a payment from
 * a friend — those are recorded as received, at low confidence, for the user to
 * reclassify. Both are in `XRPL_KNOWN_GAPS`.
 */

import { LedgerKind, LedgerConfidence, sanitizeSymbol } from '@/shared/ledger';
import { xrplRpc } from './chains';
import { dbLedgerEntries, dbWallets } from './db';
import type { IngestResult } from './flareLedger';
import {
  NATIVE_ASSET,
  XRPL_TOKENS,
  decodeXrplCurrency,
  isLpCurrencyCode,
  shortAsset,
  xrplAssetId,
} from './ledgerAssets';
import type { Owner } from './owner';

const DROPS_PER_XRP = 1_000_000;

/**
 * Seconds between the Unix epoch and the Ripple epoch (2000-01-01). Every
 * `date` field on the ledger counts from the latter.
 */
const RIPPLE_EPOCH_OFFSET = 946_684_800;

/** rippled caps a public `account_tx` page at 400. */
const PAGE_SIZE = 400;

/**
 * 21 pages covers a typical account's whole multi-year history with room to spare. The cap exists so an account with an
 * extraordinary history fails visibly — reporting what it could not reach —
 * rather than holding a request open indefinitely.
 */
const MAX_PAGES = 60;

const THROTTLE_MS = 150;

/** Below this, a delta is float noise from summing ledger decimals, not value. */
const DUST = 1e-9;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/* --------------------------------------------------------------- raw shapes --- */

interface RawMetaNode {
  LedgerEntryType?: string;
  FinalFields?: Record<string, any>;
  NewFields?: Record<string, any>;
  PreviousFields?: Record<string, any>;
}

interface RawTransaction {
  meta?: {
    AffectedNodes?: Record<string, RawMetaNode>[];
    TransactionResult?: string;
    /** Present on partial payments; the authoritative delivered amount. */
    delivered_amount?: unknown;
  };
  /** rippled's older field name. `tx_json` is the newer API 2 shape. */
  tx?: Record<string, any>;
  tx_json?: Record<string, any>;
  /** API 2 moves these out of the transaction body. */
  hash?: string;
  ledger_index?: number;
  close_time_iso?: string;
  validated?: boolean;
}

/** The transaction body, whichever field name this node used for it. */
function bodyOf(row: RawTransaction): Record<string, any> {
  return row.tx ?? row.tx_json ?? {};
}

/* ------------------------------------------------------------------ deltas --- */

interface Delta {
  /** `native`, or `xrplAssetId(currency, issuer)`. */
  id: string;
  /** Raw currency code, kept so the symbol and LP tests can run on it. */
  currency: string | null;
  issuer: string | null;
  /** Signed. Positive is into the tracked account. */
  amount: number;
}

/**
 * Every balance change this transaction made to the tracked account.
 *
 * Two ledger object types matter. `AccountRoot` holds the XRP balance.
 * `RippleState` holds one trust line's balance, and its sign convention is the
 * trap: the stored value is always from the perspective of the *low* account of
 * the pair, so when the tracked address is the high side every delta must be
 * negated. Getting that backwards would invert the direction of every issued
 * currency this account has ever held — receipts would read as sends.
 */
function deltasFor(row: RawTransaction, account: string): Delta[] {
  const out: Delta[] = [];

  for (const wrapper of row.meta?.AffectedNodes ?? []) {
    const key = Object.keys(wrapper)[0];
    if (!key) continue;
    const node = wrapper[key];
    const fields = node.FinalFields ?? node.NewFields ?? {};
    const previous = node.PreviousFields ?? {};
    // A node that was just created has no previous balance; one that was
    // modified without its balance changing has no `PreviousFields.Balance`,
    // and must read as zero movement rather than as a move from zero.
    const created = key === 'CreatedNode';

    if (node.LedgerEntryType === 'AccountRoot') {
      if (fields.Account !== account) continue;
      const after = Number(fields.Balance ?? 0);
      const before =
        previous.Balance !== undefined ? Number(previous.Balance) : created ? 0 : after;
      if (after === before) continue;
      out.push({
        id: NATIVE_ASSET,
        currency: null,
        issuer: null,
        amount: (after - before) / DROPS_PER_XRP,
      });
      continue;
    }

    if (node.LedgerEntryType !== 'RippleState') continue;

    const low = fields.LowLimit?.issuer;
    const high = fields.HighLimit?.issuer;
    if (low !== account && high !== account) continue;

    const currency = String(fields.Balance?.currency ?? '');
    if (!currency) continue;
    const issuer = low === account ? high : low;
    if (typeof issuer !== 'string') continue;

    const after = Number(fields.Balance?.value ?? 0);
    const before =
      previous.Balance !== undefined ? Number(previous.Balance.value ?? 0) : created ? 0 : after;
    // The negation described above: when we are the high account, the ledger's
    // number runs the other way.
    const sign = low === account ? 1 : -1;
    const amount = (after - before) * sign;
    if (!Number.isFinite(amount) || amount === 0) continue;

    out.push({ id: xrplAssetId(currency, issuer), currency, issuer, amount });
  }

  return out;
}

/* ------------------------------------------------------------------- assets --- */

interface MovedAsset {
  address: string;
  symbol: string | null;
  amount: number;
  direction: 'in' | 'out';
  verified: boolean;
}

/**
 * Decide how a delta should be described, given what we know about the issuer.
 *
 * `lpIssuers` holds accounts confirmed to be AMMs — see `confirmLpIssuers`. An
 * LP token is marked verified despite having no price feed, which is deliberate:
 * "we know exactly what this is, and there is no market quote for it" is a
 * different statement from "we do not know what this is", and the two produce
 * different explanations on the claims and cost-basis pages. It also matters
 * mechanically — the basis engine only opens lots for verified assets, and an
 * unverified LP token would break the chain that carries a deposit's basis into
 * the pool and back out again.
 */
function toAsset(delta: Delta, lpIssuers: Set<string>): MovedAsset {
  const direction = delta.amount > 0 ? 'in' : 'out';
  const amount = Math.abs(delta.amount);

  if (delta.id === NATIVE_ASSET) {
    return { address: NATIVE_ASSET, symbol: 'XRP', amount, direction, verified: true };
  }

  const spec = XRPL_TOKENS[delta.id];
  if (spec) {
    return { address: delta.id, symbol: spec.symbol, amount, direction, verified: true };
  }

  if (delta.currency && delta.issuer && isLpCurrencyCode(delta.currency) && lpIssuers.has(delta.issuer)) {
    // Named for the pool that issued it, so five different pools do not all
    // show up as an indistinguishable "LP".
    return {
      address: delta.id,
      symbol: `LP-${delta.issuer.slice(1, 5)}`,
      amount,
      direction,
      verified: true,
    };
  }

  // Everything else: the issuer's chosen currency code, and only if it survives
  // the same all-or-nothing test the Flare ingester uses. Rejection falls back
  // to the identifier, which is unforgeable.
  const decoded = delta.currency ? decodeXrplCurrency(delta.currency) : null;
  return {
    address: delta.id,
    symbol: sanitizeSymbol(decoded),
    amount,
    direction,
    verified: false,
  };
}

/**
 * Ask the ledger which of these issuers are AMM accounts.
 *
 * An AMM's account carries an `AMMID` field on its `AccountRoot`; nothing else
 * does. The `0x03` currency-code prefix is only a hint — any issuer could
 * choose it — so this is the step that turns the hint into a fact. One call per
 * candidate issuer, and there are a handful.
 */
async function confirmLpIssuers(candidates: Set<string>): Promise<Set<string>> {
  const confirmed = new Set<string>();
  for (const issuer of candidates) {
    try {
      const info = await xrplRpc('account_info', { account: issuer, ledger_index: 'validated' });
      if (info?.account_data?.AMMID) confirmed.add(issuer);
    } catch {
      // A node that will not answer is not evidence either way. The token stays
      // unverified and displays its issuer, which is the safe default.
    }
    await sleep(THROTTLE_MS);
  }
  return confirmed;
}

/* --------------------------------------------------------------- classify --- */

interface Classification {
  kind: LedgerKind;
  confidence: LedgerConfidence;
}

/**
 * What happened, from the transaction type and the shape of what moved.
 *
 * The type says what was attempted and the deltas say what resulted, and both
 * are needed: an `OfferCreate` that crossed the book is a trade, while one that
 * came to rest changed only the order book, and the transaction is identical
 * apart from its consequences.
 */
function classify(
  type: string,
  succeeded: boolean,
  hasIn: boolean,
  hasOut: boolean
): Classification {
  // A failed transaction cost a fee and moved nothing. Recording it as whatever
  // it attempted would put an event in the history that never happened.
  if (!succeeded) return { kind: 'contract_call', confidence: 'high' };

  switch (type) {
    case 'Payment':
      // Both directions means the payment converted through the DEX on its way
      // — a cross-currency payment, which is economically a trade.
      if (hasIn && hasOut) return { kind: 'swap', confidence: 'high' };
      if (hasIn) return { kind: 'transfer_in', confidence: 'low' };
      if (hasOut) return { kind: 'transfer_out', confidence: 'high' };
      return { kind: 'contract_call', confidence: 'medium' };

    case 'OfferCreate':
      if (hasIn && hasOut) return { kind: 'swap', confidence: 'high' };
      // Placed and resting, or killed by its own flags. Either way the book
      // changed and the balances did not.
      if (!hasIn && !hasOut) return { kind: 'offer_create', confidence: 'high' };
      // One-sided: a partial fill whose other leg we could not see. Worth
      // saying "trade" with the confidence turned down rather than inventing
      // a transfer.
      return { kind: 'swap', confidence: 'low' };

    case 'OfferCancel':
      return { kind: 'offer_cancel', confidence: 'high' };

    case 'TrustSet':
      return { kind: 'trustline', confidence: 'high' };

    case 'AMMDeposit':
    case 'AMMCreate':
      return { kind: 'lp_add', confidence: 'high' };

    case 'AMMWithdraw':
    case 'AMMDelete':
      return { kind: 'lp_remove', confidence: 'high' };

    case 'AMMBid':
    case 'AMMVote':
      return { kind: 'contract_call', confidence: 'high' };

    case 'EscrowCreate':
      return { kind: 'escrow_lock', confidence: 'high' };

    case 'EscrowFinish':
    case 'EscrowCancel':
      return { kind: 'escrow_release', confidence: 'high' };

    case 'NFTokenAcceptOffer':
      return { kind: 'nft_trade', confidence: 'high' };

    case 'NFTokenMint':
    case 'NFTokenBurn':
    case 'NFTokenCreateOffer':
    case 'NFTokenCancelOffer':
      return { kind: 'contract_call', confidence: 'high' };

    case 'CheckCash':
      return { kind: hasIn ? 'transfer_in' : 'contract_call', confidence: 'medium' };

    case 'PaymentChannelClaim':
      if (hasIn) return { kind: 'transfer_in', confidence: 'medium' };
      if (hasOut) return { kind: 'transfer_out', confidence: 'medium' };
      return { kind: 'contract_call', confidence: 'medium' };

    case 'AccountSet':
    case 'AccountDelete':
    case 'SetRegularKey':
    case 'SignerListSet':
    case 'DepositPreauth':
    case 'TicketCreate':
    case 'CheckCreate':
    case 'CheckCancel':
    case 'DIDSet':
    case 'DIDDelete':
      return { kind: 'contract_call', confidence: 'high' };

    default:
      // An amendment we have not met. Say what moved, admit we cannot name it.
      if (hasIn && hasOut) return { kind: 'swap', confidence: 'low' };
      if (hasIn) return { kind: 'transfer_in', confidence: 'low' };
      if (hasOut) return { kind: 'transfer_out', confidence: 'low' };
      return { kind: 'unclassified', confidence: 'low' };
  }
}

/**
 * Protocols worth naming by counterparty. XRPL has no contracts, so there is no
 * address-to-protocol map to build — an AMM is the only thing on the ledger that
 * behaves like one, and it is identified by the transaction type instead.
 */
function protocolFor(type: string): string | null {
  if (type.startsWith('AMM')) return 'XRPL AMM';
  if (type.startsWith('NFToken')) return 'XRPL NFT';
  if (type === 'OfferCreate' || type === 'OfferCancel') return 'XRPL DEX';
  return null;
}

/** Plain-language summary. Mirrors the Flare ingester's `describe`. */
function describe(
  kind: LedgerKind,
  assets: MovedAsset[],
  protocol: string | null,
  failure: string | null
): string {
  const name = (asset: MovedAsset) => asset.symbol ?? shortAsset('xrp', asset.address);
  const show = (asset: MovedAsset) =>
    `${asset.amount.toLocaleString('en-US', { maximumFractionDigits: 6 })} ${name(asset)}`;
  const ins = assets.filter((asset) => asset.direction === 'in');
  const outs = assets.filter((asset) => asset.direction === 'out');

  if (failure) return `Failed — ${failure}`;

  switch (kind) {
    case 'swap':
      if (outs.length && ins.length) return `Traded ${show(outs[0])} for ${show(ins[0])}`;
      break;
    case 'lp_add':
      if (outs.length) return `Added ${outs.map(show).join(' + ')} to an AMM pool`;
      break;
    case 'lp_remove':
      if (ins.length) return `Removed ${ins.map(show).join(' + ')} from an AMM pool`;
      break;
    case 'transfer_in':
      if (ins.length) return `Received ${ins.map(show).join(', ')}`;
      break;
    case 'transfer_out':
      if (outs.length) return `Sent ${outs.map(show).join(', ')}`;
      break;
    case 'nft_trade':
      if (outs.length) return `Bought an NFT for ${show(outs[0])}`;
      if (ins.length) return `Sold an NFT for ${show(ins[0])}`;
      return 'NFT trade';
    case 'escrow_lock':
      return outs.length ? `Locked ${show(outs[0])} in escrow` : 'Escrow created';
    case 'escrow_release':
      return ins.length ? `Released ${show(ins[0])} from escrow` : 'Escrow released';
    case 'trustline':
      return 'Trust line set';
    case 'offer_create':
      return 'Order placed on the XRPL DEX';
    case 'offer_cancel':
      return 'Order cancelled';
    default:
      break;
  }

  const moved = [...outs.map((a) => `−${show(a)}`), ...ins.map((a) => `+${show(a)}`)];
  if (moved.length) return `${protocol ?? 'XRP Ledger'}: ${moved.join(', ')}`;
  return protocol ?? 'XRP Ledger transaction';
}

/* -------------------------------------------------------------- ingestion --- */

interface FetchedHistory {
  rows: RawTransaction[];
  /** True when the page cap stopped us before the account's history ran out. */
  truncated: boolean;
}

/**
 * Page through `account_tx` from `fromLedger` forward.
 *
 * Forward order is what makes the incremental resync below safe: rows are
 * written oldest-first, so the highest ledger index we have stored is always a
 * point below which nothing is missing. Walking backwards would leave a gap in
 * the middle if a run were interrupted, and no later run would know.
 */
async function fetchHistory(account: string, fromLedger: number): Promise<FetchedHistory> {
  const rows: RawTransaction[] = [];
  let marker: unknown = undefined;
  let pages = 0;

  while (pages < MAX_PAGES) {
    const result = await xrplRpc('account_tx', {
      account,
      ledger_index_min: fromLedger > 0 ? fromLedger : -1,
      ledger_index_max: -1,
      limit: PAGE_SIZE,
      forward: true,
      ...(marker ? { marker } : {}),
    });

    const page = result?.transactions;
    if (!Array.isArray(page)) throw new Error('XRP Ledger returned no transaction list');
    rows.push(...(page as RawTransaction[]));
    pages++;

    marker = result.marker;
    if (!marker) return { rows, truncated: false };
    await sleep(THROTTLE_MS);
  }

  return { rows, truncated: true };
}

/**
 * The highest ledger index already stored for this address.
 *
 * Returned as-is rather than incremented, so the newest ledger is re-read on
 * the next run. The upsert is idempotent, so re-reading costs one page; missing
 * a transaction that shared a ledger with the last one we saw would be silent
 * and permanent.
 */
async function highWaterMark(owner: Owner, address: string): Promise<number> {
  const newest = await dbLedgerEntries.fetch(
    { ...owner.filter, chain: 'xrp', address },
    { sort: { blockNumber: -1 }, limit: 1 }
  );
  return newest[0]?.blockNumber ?? 0;
}

async function ingestAddress(
  owner: Owner,
  walletId: string,
  address: string
): Promise<IngestResult & { truncated: boolean }> {
  let history: FetchedHistory;
  try {
    const from = await highWaterMark(owner, address);
    history = await fetchHistory(address, from);
  } catch (error) {
    return {
      address,
      scanned: 0,
      written: 0,
      truncated: false,
      error: error instanceof Error ? error.message : 'XRP Ledger unavailable',
    };
  }

  /*
   * Two passes. The first computes deltas and collects the issuers whose
   * currency codes look like AMM liquidity tokens; those are confirmed against
   * the ledger once, before the second pass turns deltas into assets. Doing it
   * per-row would mean one RPC call per AMM transaction — dozens on a busy account —
   * for an answer that is the same every time.
   */
  interface Prepared {
    row: RawTransaction;
    body: Record<string, any>;
    hash: string;
    ledgerIndex: number;
    timestamp: Date;
    fee: number;
    deltas: Delta[];
    succeeded: boolean;
  }

  const prepared: Prepared[] = [];
  const lpCandidates = new Set<string>();

  for (const row of history.rows) {
    const body = bodyOf(row);
    const hash = String(row.hash ?? body.hash ?? '');
    const ledgerIndex = Number(row.ledger_index ?? body.ledger_index ?? body.inLedger ?? 0);
    if (!hash || !ledgerIndex) continue;

    const result = String(row.meta?.TransactionResult ?? '');
    const succeeded = result === 'tesSUCCESS';

    const isSender = body.Account === address;
    // Charged in drops, and only to the account that signed. A transaction
    // pushed to this account was paid for by someone else, and attributing it
    // here would invent an expense the user never had.
    const fee = isSender ? Number(body.Fee ?? 0) / DROPS_PER_XRP : 0;

    let deltas = deltasFor(row, address);
    if (fee > 0) {
      /*
       * The fee trap. See the file header: XRPL takes the fee out of the same
       * balance as the transfer, so the raw XRP delta is movement minus fee.
       * Adding it back separates the two, and dropping what rounds to nothing
       * is what keeps 581 fee-only transactions from becoming 581 disposals.
       */
      deltas = deltas
        .map((delta) =>
          delta.id === NATIVE_ASSET ? { ...delta, amount: delta.amount + fee } : delta
        )
        .filter((delta) => Math.abs(delta.amount) > DUST);
    }

    for (const delta of deltas) {
      if (delta.currency && delta.issuer && isLpCurrencyCode(delta.currency)) {
        lpCandidates.add(delta.issuer);
      }
    }

    const dateSeconds = Number(body.date ?? 0);
    const timestamp = row.close_time_iso
      ? new Date(row.close_time_iso)
      : new Date((dateSeconds + RIPPLE_EPOCH_OFFSET) * 1000);

    prepared.push({ row, body, hash, ledgerIndex, timestamp, fee, deltas, succeeded });
  }

  const lpIssuers = await confirmLpIssuers(lpCandidates);

  const operations: (() => Promise<unknown>)[] = [];

  for (const item of prepared) {
    const type = String(item.body.TransactionType ?? 'unknown');
    const assets = item.deltas.map((delta) => toAsset(delta, lpIssuers));
    const hasIn = assets.some((asset) => asset.direction === 'in');
    const hasOut = assets.some((asset) => asset.direction === 'out');
    const { kind, confidence } = classify(type, item.succeeded, hasIn, hasOut);
    const protocol = protocolFor(type);
    const failure = item.succeeded ? null : String(item.row.meta?.TransactionResult ?? 'rejected');

    /*
     * The counterparty is the other side of the transaction, which for a
     * received payment is its sender and for a sent one its destination. Left
     * null when both are this account — a self-payment through the DEX has no
     * counterparty worth naming, and repeating the user's own address there
     * reads as though we failed to resolve it.
     */
    const sender = typeof item.body.Account === 'string' ? item.body.Account : null;
    const destination =
      typeof item.body.Destination === 'string' ? item.body.Destination : null;
    const counterparty =
      sender && sender !== address ? sender : destination && destination !== address ? destination : null;

    operations.push(() =>
      dbLedgerEntries.upsertOne(
        { ...owner.filter, chain: 'xrp', txHash: item.hash, address },
        {
          $set: {
            walletId,
            blockNumber: item.ledgerIndex,
            timestamp: item.timestamp,
            kind,
            confidence,
            protocol,
            counterparty,
            // XRPL has no method selectors; the transaction type is the closest
            // equivalent and is what a user would search for.
            methodId: type,
            assets,
            fee: item.fee,
            autoLabel: describe(kind, assets, protocol, failure),
            ingestedAt: new Date(),
          },
          // Never on update: these three belong to the user, and a resync that
          // reset them would discard a correction they made on purpose.
          $setOnInsert: {
            ...owner.stamp,
            chain: 'xrp',
            txHash: item.hash,
            address,
          },
        }
      )
    );
  }

  // Thunks rather than promises, for the reason the Flare ingester gives:
  // constructing 8,143 upserts eagerly would start all of them before the first
  // await and exhaust the connection pool.
  const BATCH = 100;
  for (let index = 0; index < operations.length; index += BATCH) {
    await Promise.all(operations.slice(index, index + BATCH).map((run) => run()));
  }

  return {
    address,
    scanned: history.rows.length,
    written: operations.length,
    truncated: history.truncated,
    error: null,
  };
}

/**
 * Ingest every XRPL wallet the owner has.
 *
 * Per-address results rather than a throw, so one unreachable node does not
 * lose the addresses that read cleanly.
 */
export async function ingestXrplLedger(
  owner: Owner
): Promise<(IngestResult & { truncated: boolean })[]> {
  const wallets = await dbWallets.fetch({ ...owner.filter, chain: 'xrp' }, { limit: 20 });

  const results: (IngestResult & { truncated: boolean })[] = [];
  for (const wallet of wallets) {
    // Addresses are stored as entered; XRPL base58 is case-carrying, so unlike
    // the Flare ingester there is no lower-casing step here. Doing it would
    // produce an address the ledger has never heard of.
    results.push(await ingestAddress(owner, String(wallet._id), wallet.address));
  }
  return results;
}

/**
 * What XRPL history cannot tell us, recorded so it stays a known gap rather
 * than becoming a silent zero.
 */
export const XRPL_KNOWN_GAPS = [
  'XRPL AMM trading fees accrue inside the pool rather than being claimed, so they appear as growth in a position rather than as reward events.',
  'Many XRPL projects distribute rewards as ordinary payments, which look exactly like a payment from another person — those arrive as "Received" for you to reclassify.',
  'An NFT itself is not a fungible balance, so an NFT trade records the XRP that moved and not the token that changed hands.',
  'Issued tokens outside the verified registry show their issuer instead of a trusted name and are never priced, because a currency code is chosen by whoever issued it.',
  'An escrow released to you that you did not fund looks identical to your own escrow returning, so releases are never counted as acquisitions — reclassify the row as "Received" if the escrow came from someone else.',
] as const;
