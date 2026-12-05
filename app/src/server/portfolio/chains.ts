/**
 * Read-only balance readers for the non-Solana chains.
 *
 * Watch-only by construction, same as `solana.ts`: every function here can do
 * exactly one thing — ask a public node what an address holds. Nothing in this
 * file accepts a key, signs, or submits.
 *
 * Every endpoint here works **without an API key**. That constraint also caps
 * what we can see: keyless EVM RPC has no "list the tokens this address holds"
 * call at all, so for Ethereum, XDC and Flare we read the native coin plus a
 * curated contract list, and say so in the UI instead of pretending the number
 * is complete. Each chain's honest limits live in `WALLET_CHAIN_META.coverage`.
 */

import { createHash } from 'node:crypto';

import { keccak_256 } from '@noble/hashes/sha3.js';

import type { WalletChain, WalletNotice } from '@/shared/portfolio';

import {
  isExtendedPublicKey,
  scanExtendedKey,
  type AddressStats,
  type AddressWindowReader,
} from './bitcoinHd';

/** One position read off a chain. Shared with `solana.ts`. */
export interface WalletAsset {
  /** Chain-native asset id — a contract/mint address, or 'native' for the coin. */
  chainAsset: string;
  symbol: string;
  name: string;
  /** CoinGecko coin id — passed straight to the price feed, so a wallet token
   *  is never mis-resolved by ticker search.
   *
   *  Omitted only when the token genuinely has no listing *and* the reader has
   *  measured a price itself — see `unitPrice`. Leaving it out without one would
   *  drop the row into ticker search, which is the exact path that once priced
   *  `METAL` on `xtokens` as Metal DAO's `XMT`. */
  coinId?: string;
  quantity: number;
  /**
   * USD per unit, measured by the reader, for tokens no price feed lists.
   *
   * `syncWallet` stores this as `manualPrice` — the same slot a hand-typed price
   * uses, and the same one the exchange sync writes a venue's own quote into.
   * "Manual" is the storage mode, not a claim about where the number came from:
   * it means *this row carries its own price* rather than pointing at a feed.
   *
   * Re-measured on every sync, so it is as fresh as the balance beside it. A
   * reader that cannot measure one this time must leave it undefined rather than
   * send a stale or zero figure — `syncWallet` then clears the stored price, and
   * the row shows a quantity with no value, which is the honest answer.
   */
  unitPrice?: number;
}

export interface WalletBalances {
  assets: WalletAsset[];
  /**
   * Things the account holds that we deliberately did not import: tokens
   * outside our verified registry, trust lines, HTS tokens. Counted so the UI
   * can admit the gap rather than imply the balance is the whole story.
   */
  unknownTokens: number;
  /**
   * A chain-derived reason this wallet reads the way it does — see
   * `WALLET_NOTICE_COPY`. Set only when the chain actually said something
   * diagnostic; never a guess, and never a substitute for an error.
   */
  notice?: WalletNotice;
}

const TIMEOUT_MS = 12_000;

/**
 * Node's fetch sends no User-Agent at all, and several of these endpoints sit
 * behind Cloudflare rules that reject that outright (XDC's RPC answers 403).
 * Identifying ourselves is also just good manners on a free public node.
 */
const REQUEST_HEADERS = { 'user-agent': 'Hawkfolio/1.0' };

/* ------------------------------------------------------------- transport --- */

/** Sentinel for "the node answered, and this account simply isn't there". */
const NOT_FOUND = Symbol('notFound');

/**
 * POSTs the same JSON body to each endpoint until one answers. Public nodes
 * rate-limit and occasionally drop out entirely, so every chain here gets at
 * least one fallback where a second keyless node exists.
 */
async function postJson(
  chain: string,
  endpoints: string[],
  body: unknown,
  /**
   * Lets a caller claim an error response as a definitive "not there" rather
   * than a transport failure. Antelope nodes answer an unknown account with a
   * 400 or a 500 depending on which node software is running, so for XPR the
   * status code alone cannot tell "this account does not exist" from "this node
   * is unwell" — and retrying every mirror to end in a misleading "node
   * unreachable" is the wrong answer to a name that was simply mistyped.
   */
  isNotFound?: (status: number, payload: unknown) => boolean,
): Promise<any> {
  let lastError: Error | null = null;

  for (const endpoint of endpoints) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...REQUEST_HEADERS },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) {
        if (isNotFound) {
          const payload = await res.json().catch(() => null);
          if (isNotFound(res.status, payload)) return NOT_FOUND;
        }
        throw new Error(
          res.status === 429
            ? `${chain} node rate limit reached`
            : `${chain} node responded ${res.status}`,
        );
      }
      return await res.json();
    } catch (error) {
      lastError = error as Error;
      console.warn(`[${chain}] request failed via ${endpoint}: ${lastError.message}`);
    }
  }

  throw lastError ?? new Error(`${chain} node unreachable`);
}

/**
 * GETs a REST path from each host until one answers. A 404 is an answer, not a
 * failure — retrying another mirror would give the same result.
 */
async function getJson(
  chain: string,
  hosts: string[],
  path: string,
): Promise<any | typeof NOT_FOUND> {
  let lastError: Error | null = null;

  for (const host of hosts) {
    try {
      const res = await fetch(`${host}${path}`, {
        headers: { accept: 'application/json', ...REQUEST_HEADERS },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.status === 404 || res.status === 400) return NOT_FOUND;
      if (!res.ok) {
        throw new Error(
          res.status === 429
            ? `${chain} API rate limit reached`
            : `${chain} API responded ${res.status}`,
        );
      }
      return await res.json();
    } catch (error) {
      lastError = error as Error;
      console.warn(`[${chain}] request failed via ${host}: ${lastError.message}`);
    }
  }

  throw lastError ?? new Error(`${chain} API unreachable`);
}

/* ------------------------------------------------------------- encodings --- */

/** Generic base58 decode. The alphabet differs per chain (Ripple uses its own). */
export function decodeBase58(input: string, alphabet: string): Uint8Array | null {
  if (input.length === 0) return null;
  const values = new Map([...alphabet].map((char, index) => [char, index]));

  const bytes: number[] = [];
  for (const char of input) {
    const digit = values.get(char);
    if (digit === undefined) return null;

    let carry: number = digit;
    for (let i = 0; i < bytes.length; i++) {
      const next: number = bytes[i] * 58 + carry;
      bytes[i] = next & 0xff;
      carry = next >> 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }

  // A leading zero-digit character encodes a leading zero byte.
  for (const char of input) {
    if (char !== alphabet[0]) break;
    bytes.push(0);
  }

  return new Uint8Array(bytes.reverse());
}

function sha256(bytes: Uint8Array): Uint8Array {
  return new Uint8Array(createHash('sha256').update(bytes).digest());
}

/**
 * base58check: payload followed by the first 4 bytes of double-SHA256.
 * Unlike Solana, this means a mistyped XRP address is *rejected* rather than
 * silently resolving to some stranger's empty account.
 */
function decodeBase58Check(input: string, alphabet: string): Uint8Array | null {
  const decoded = decodeBase58(input, alphabet);
  if (!decoded || decoded.length < 5) return null;

  const payload = decoded.subarray(0, decoded.length - 4);
  const checksum = decoded.subarray(decoded.length - 4);
  const expected = sha256(sha256(payload)).subarray(0, 4);

  for (let i = 0; i < 4; i++) {
    if (checksum[i] !== expected[i]) return null;
  }
  return payload;
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function decodeBase32(input: string): Uint8Array | null {
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;

  for (const char of input) {
    const value = BASE32_ALPHABET.indexOf(char);
    if (value < 0) return null;
    buffer = (buffer << 5) | value;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return new Uint8Array(bytes);
}

const BECH32_ALPHABET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32_CONST = 1;
const BECH32M_CONST = 0x2bc830a3;

/** BCH-code checksum shared by bech32 and bech32m. */
function bech32Polymod(values: number[]): number {
  const generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let checksum = 1;
  for (const value of values) {
    const top = checksum >>> 25;
    checksum = ((checksum & 0x1ffffff) << 5) ^ value;
    for (let i = 0; i < 5; i++) {
      if ((top >>> i) & 1) checksum ^= generators[i];
    }
  }
  return checksum;
}

interface Bech32Decoded {
  hrp: string;
  /** The 5-bit groups, checksum stripped. */
  words: number[];
  /** bech32m is required from witness version 1 (taproot) onwards. */
  isBech32m: boolean;
}

/**
 * Decodes a bech32 or bech32m string and verifies its checksum. Mixed case is
 * invalid by spec, which is what lets us treat case as insignificant elsewhere.
 */
function decodeBech32(input: string): Bech32Decoded | null {
  if (input !== input.toLowerCase() && input !== input.toUpperCase()) return null;

  const lower = input.toLowerCase();
  const split = lower.lastIndexOf('1');
  if (split < 1 || split + 7 > lower.length || lower.length > 90) return null;

  const hrp = lower.slice(0, split);
  const dataPart = lower.slice(split + 1);

  const data: number[] = [];
  for (const char of dataPart) {
    const value = BECH32_ALPHABET.indexOf(char);
    if (value < 0) return null;
    data.push(value);
  }

  // The checksum covers the expanded human-readable part plus the data.
  const expanded = [
    ...[...hrp].map((char) => char.charCodeAt(0) >> 5),
    0,
    ...[...hrp].map((char) => char.charCodeAt(0) & 31),
  ];
  const checksum = bech32Polymod([...expanded, ...data]);
  if (checksum !== BECH32_CONST && checksum !== BECH32M_CONST) return null;

  return { hrp, words: data.slice(0, -6), isBech32m: checksum === BECH32M_CONST };
}

/** Regroups 5-bit bech32 words into bytes, rejecting invalid padding. */
function wordsToBytes(words: number[]): Uint8Array | null {
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;

  for (const word of words) {
    buffer = (buffer << 5) | word;
    bits += 5;
    while (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  if (bits >= 5 || ((buffer << (8 - bits)) & 0xff) !== 0) return null;

  return new Uint8Array(bytes);
}

/** CRC16-XModem, the checksum Stellar's StrKey format uses. */
function crc16Xmodem(bytes: Uint8Array): number {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

/* ---------------------------------------------------------- XRP Ledger ----- */

const XRPL_ALPHABET = 'rpshnaf39wBUDNEGHJKLM4PQRST7VWXYZ2bcdeCg65jkm8oFqi1tuvAxyz';
const DROPS_PER_XRP = 1_000_000;
const XRPL_ENDPOINTS = [
  'https://xrplcluster.com/',
  'https://s1.ripple.com:51234/',
  // Added when `amm_info` started intermittently failing: xrplcluster is a load
  // balancer over many nodes and occasionally routes to one that answers
  // `InsufficientNetworkMode`. Two independent fallbacks make that a retry
  // rather than a missing position.
  'https://s2.ripple.com:51234/',
];

/**
 * rippled errors that mean "the answer is no", as opposed to "ask someone
 * else". Retrying these on another node produces the same answer more slowly.
 *
 * Everything not on this list — `InsufficientNetworkMode`, `noNetwork`,
 * `noCurrent`, `tooBusy`, `amendmentBlocked` — is a statement about the *node*,
 * not about the ledger, and is worth re-asking elsewhere.
 */
const XRPL_TERMINAL_ERRORS = new Set([
  'actNotFound',
  'actMalformed',
  'invalidParams',
  'unknownCmd',
  'entryNotFound',
  'issueMalformed',
  'badSeed',
]);

/**
 * A classic XRPL address is base58check over a 0x00 version byte plus a
 * 20-byte account id. X-addresses (starting with 'X') encode a destination tag
 * as well and are not accepted — they'd need decoding before we could query.
 */
export function isValidXrpAddress(address: string): boolean {
  if (!address.startsWith('r')) return false;
  const payload = decodeBase58Check(address, XRPL_ALPHABET);
  return payload !== null && payload.length === 21 && payload[0] === 0x00;
}

export async function fetchXrpBalances(address: string): Promise<WalletBalances> {
  let result: Record<string, any>;
  try {
    result = await xrplRpc('account_info', { account: address, ledger_index: 'validated' });
  } catch (error) {
    if (isXrplAccountNotFound(error)) {
      throw new Error('This account is not on the XRP Ledger yet — it has never been funded');
    }
    throw error;
  }

  const drops = Number(result?.account_data?.Balance ?? 0);
  const xrp = Number.isFinite(drops) ? drops / DROPS_PER_XRP : 0;

  return {
    assets:
      xrp > 0
        ? [{ chainAsset: 'native', symbol: 'XRP', name: 'XRP', coinId: 'ripple', quantity: xrp }]
        : [],
    // OwnerCount counts the ledger objects this account owns — trust lines
    // holding issued tokens, open offers, escrows. We don't value any of them,
    // so surface the count instead of implying XRP is everything.
    unknownTokens: Number(result?.account_data?.OwnerCount ?? 0),
  };
}

/**
 * One rippled JSON-RPC call, with endpoint fallback that understands rippled.
 *
 * `postJson` already retries on transport failure, but that is not enough here:
 * rippled reports most problems *inside* `result` with an HTTP 200, so a node
 * that is up but unable to serve the request looks like success to the
 * transport layer. `amm_info` hits this in practice — xrplcluster balances over
 * many nodes and some answer `InsufficientNetworkMode`, which cost a real
 * liquidity position on the first live run.
 *
 * So error classification happens here instead: a verdict about the *ledger*
 * throws immediately, and a verdict about the *node* moves to the next one.
 */
export async function xrplRpc(
  method: string,
  params: Record<string, unknown>,
): Promise<Record<string, any>> {
  let lastError: Error | null = null;

  for (const endpoint of XRPL_ENDPOINTS) {
    let result: any;
    try {
      const body = await postJson('XRP', [endpoint], { method, params: [params] });
      result = body?.result;
    } catch (error) {
      lastError = error as Error;
      continue;
    }

    /*
     * A 200 with no `result` at all is a node problem, not an answer.
     *
     * Returning `{}` here — which is what this did before — makes a malformed
     * response indistinguishable from an empty one, and the endpoint rotation
     * below never gets a chance to find a node that works. `account_tx` is
     * where this became visible: under load these hosts intermittently reply
     * with a bare error string, which would have surfaced as an account with no
     * transaction history rather than as a failed sync.
     */
    if (result === undefined || result === null) {
      lastError = new Error('XRP Ledger node returned no result');
      continue;
    }

    if (!result.error) return result;

    const error = new Error(String(result.error_message ?? result.error));
    // The rippled code, kept alongside the human message: callers branch on
    // `actNotFound`, and `error_message` for it is the untestable "Account not
    // found." Losing the code would make that branch unreachable.
    (error as XrplError).xrplError = String(result.error);
    if (XRPL_TERMINAL_ERRORS.has(String(result.error))) throw error;
    lastError = error;
  }

  throw lastError ?? new Error('XRP Ledger did not answer');
}

/** An Error carrying the rippled error code that produced it. */
interface XrplError extends Error {
  xrplError?: string;
}

/** Whether a thrown error was rippled saying "no such account". */
export function isXrplAccountNotFound(error: unknown): boolean {
  return (error as XrplError)?.xrplError === 'actNotFound';
}

/** One NFT collection held by an XRPL account, as the ledger describes it. */
export interface XrpNftGroup {
  /** Issuing account. With `taxon`, this is the collection's only on-chain id. */
  issuer: string;
  taxon: number;
  pieces: number;
  /** A representative NFTokenID from the group. */
  sampleTokenId: string;
  /** Decoded metadata URI of the sample token, if any token in the group has one. */
  metadataUri: string | null;
}

/**
 * Every NFT (XLS-20) the account holds, grouped into collections.
 *
 * Two things about XLS-20 shape this:
 *
 * 1. **There is no collection name on the ledger.** A token carries an
 *    `Issuer` and an `NFTokenTaxon` and nothing else human-readable, so
 *    `issuer + taxon` has to serve as the collection identity and the name has
 *    to come from off-ledger metadata.
 * 2. **`URI` is hex.** It decodes to anything from an `ipfs://` CID to a bare
 *    `<cid>/373.json` — normalizing that is `walletNfts.ts`'s job.
 *
 * Paginated via `marker`; 400 is the ledger's maximum page size.
 *
 * Goes through `xrplRpc` rather than `postJson` so a node answering
 * `InsufficientNetworkMode` is retried elsewhere instead of failing the sync —
 * which is exactly what was happening intermittently to NFT reads.
 */
export async function fetchXrpNfts(address: string): Promise<XrpNftGroup[]> {
  const groups = new Map<string, XrpNftGroup>();
  let marker: unknown = undefined;

  // Bounded rather than while(true): a marker loop that never terminates
  // would hang a sync on a malfunctioning node. 10 pages is 4,000 NFTs.
  for (let page = 0; page < 10; page++) {
    let result: Record<string, any>;
    try {
      result = await xrplRpc('account_nfts', {
        account: address,
        ledger_index: 'validated',
        limit: 400,
        ...(marker ? { marker } : {}),
      });
    } catch (error) {
      // An account with no NFTs still exists — the balance reader already
      // established that, so this only means the account has never held one.
      if (isXrplAccountNotFound(error)) return [];
      throw error;
    }

    const tokens: any[] = Array.isArray(result?.account_nfts) ? result.account_nfts : [];
    for (const token of tokens) {
      const issuer = String(token?.Issuer ?? '');
      const tokenId = String(token?.NFTokenID ?? '');
      if (!issuer || !tokenId) continue;

      const taxon = Number(token?.NFTokenTaxon ?? 0);
      const key = `${issuer}:${taxon}`;
      const uri = decodeXrplUri(token?.URI);

      const existing = groups.get(key);
      if (!existing) {
        groups.set(key, { issuer, taxon, pieces: 1, sampleTokenId: tokenId, metadataUri: uri });
      } else {
        existing.pieces += 1;
        // Prefer a token that actually has a URI as the sample: some tokens in
        // a collection carry metadata and others don't, and the one we keep
        // decides whether the collection can ever resolve a name.
        if (!existing.metadataUri && uri) {
          existing.metadataUri = uri;
          existing.sampleTokenId = tokenId;
        }
      }
    }

    marker = result?.marker;
    if (!marker) break;
  }

  return [...groups.values()].sort((a, b) => b.pieces - a.pieces);
}

/** One individual NFT held by an XRPL account. */
export interface XrpNftPiece {
  tokenId: string;
  metadataUri: string | null;
  /** `nft_serial` — the mint order within the collection. Useful as a label. */
  serial: number | null;
}

/**
 * The individual pieces of one collection (`issuer` + `taxon`) an account holds.
 *
 * Deliberately reads the **ledger**, not an indexer. Two reasons:
 *
 * 1. `account_nfts` is the authoritative answer to "what does this account hold
 *    right now", and it needs no third party and no API key.
 * 2. Every indexer route wants its own collection identifier — xrpl.to's
 *    `/nft/collections/{slug}/nfts` needs a slug that only exists once a floor
 *    lookup has run, and plenty of held collections have no slug at all. The
 *    ledger keys on issuer + taxon, which is exactly what is already stored.
 *
 * Checked both ways on the same collection, the indexer can lag the ledger
 * by a piece or two, so the indexer is also not complete.
 *
 * There is no server-side filter for taxon, so this pages the account's whole
 * NFT list and filters locally — the same work `fetchXrpNfts` already does.
 */
export async function fetchXrpNftPieces(
  address: string,
  issuer: string,
  taxon: number,
): Promise<XrpNftPiece[]> {
  const pieces: XrpNftPiece[] = [];
  let marker: unknown = undefined;

  for (let page = 0; page < 10; page++) {
    let result: Record<string, any>;
    try {
      result = await xrplRpc('account_nfts', {
        account: address,
        ledger_index: 'validated',
        limit: 400,
        ...(marker ? { marker } : {}),
      });
    } catch (error) {
      if (isXrplAccountNotFound(error)) return [];
      throw error;
    }

    const tokens: any[] = Array.isArray(result?.account_nfts) ? result.account_nfts : [];
    for (const token of tokens) {
      if (String(token?.Issuer ?? '') !== issuer) continue;
      if (Number(token?.NFTokenTaxon ?? 0) !== taxon) continue;

      const tokenId = String(token?.NFTokenID ?? '');
      if (!tokenId) continue;

      const serial = Number(token?.nft_serial);
      pieces.push({
        tokenId,
        metadataUri: decodeXrplUri(token?.URI),
        serial: Number.isFinite(serial) ? serial : null,
      });
    }

    marker = result?.marker;
    if (!marker) break;
  }

  // Mint order, so the same collection lists the same way every time. The
  // ledger's own order is by NFTokenID, which is close but not identical.
  return pieces.sort((a, b) => (a.serial ?? 0) - (b.serial ?? 0));
}

/** XLS-20 stores the metadata URI as hex. Returns null for absent or junk. */
function decodeXrplUri(value: unknown): string | null {
  if (typeof value !== 'string' || !/^[0-9a-fA-F]+$/.test(value) || value.length % 2 !== 0) {
    return null;
  }
  const decoded = Buffer.from(value, 'hex').toString('utf8').trim();
  // Reject anything with control characters: that's a mis-encoded URI, not a
  // link, and following it would only produce a confusing error later.
  return decoded && !/[\u0000-\u001f]/.test(decoded) ? decoded : null;
}

/* ------------------------------------------------------------- Stellar ----- */

const HORIZON_HOSTS = ['https://horizon.stellar.org'];

/**
 * Stellar StrKey: base32 over a version byte + 32-byte key + CRC16 checksum.
 * Version 6 << 3 (0x30) is 'G', an ed25519 public key. Muxed ('M') and contract
 * ('C') addresses are rejected — Horizon's /accounts endpoint won't take them.
 */
export function isValidStellarAddress(address: string): boolean {
  // base32 has no lowercase, so case is not information here — tolerate it.
  const key = address.trim().toUpperCase();
  if (key.length !== 56 || !key.startsWith('G')) return false;

  const decoded = decodeBase32(key);
  if (!decoded || decoded.length !== 35) return false;
  if (decoded[0] !== 0x30) return false;

  const payload = decoded.subarray(0, 33);
  const checksum = decoded[33] | (decoded[34] << 8); // little-endian
  return crc16Xmodem(payload) === checksum;
}

export async function fetchStellarBalances(address: string): Promise<WalletBalances> {
  const body = await getJson('Stellar', HORIZON_HOSTS, `/accounts/${address}`);
  if (body === NOT_FOUND) {
    throw new Error('This account does not exist on Stellar yet — it has never been funded');
  }

  const balances: any[] = Array.isArray(body?.balances) ? body.balances : [];
  const assets: WalletAsset[] = [];
  let unknownTokens = 0;

  for (const entry of balances) {
    const amount = Number(entry?.balance ?? 0);
    if (entry?.asset_type === 'native') {
      // The 1 XLM base reserve plus 0.5 per trust line is locked but still part
      // of the balance Horizon reports, and every explorer shows it that way.
      if (amount > 0) {
        assets.push({
          chainAsset: 'native',
          symbol: 'XLM',
          name: 'Stellar Lumens',
          coinId: 'stellar',
          quantity: amount,
        });
      }
    } else if (Number.isFinite(amount) && amount > 0) {
      // Issued assets are identified by code + issuer, and the same code from a
      // different issuer is a different asset. Valuing them needs a curated
      // issuer registry, so for now they're counted, not imported.
      unknownTokens += 1;
    }
  }

  return { assets, unknownTokens };
}

/* ----------------------------------------------------------------- EVM ----- */

interface EvmToken {
  address: string;
  symbol: string;
  name: string;
  coinId: string;
  decimals: number;
}

interface EvmChainConfig {
  label: string;
  endpoints: string[];
  native: { symbol: string; name: string; coinId: string };
  /**
   * Contracts worth an extra `eth_call`. Keyless RPC cannot enumerate an
   * address's tokens, so this list is the entire token coverage for the chain —
   * kept deliberately short and verified rather than long and speculative.
   */
  tokens: EvmToken[];
}

/**
 * Majors only, and every symbol + decimals here was read off-chain before being
 * hardcoded. The list is short on purpose: a long speculative list means more
 * `eth_call`s per sync and more chances to mis-price a token whose ticker is
 * shared by something worthless. Add a contract when someone actually holds it.
 *
 * Exported because `ethereumLedger.ts` needs the same allowlist. It is the same
 * question in both places — "which token contracts on Ethereum do we trust
 * enough to name and to price" — and a second copy would drift the moment a
 * token is added to one and not the other.
 */
export const ETHEREUM_TOKENS: EvmToken[] = [
  {
    address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
    symbol: 'USDC',
    name: 'USD Coin',
    decimals: 6,
    coinId: 'usd-coin',
  },
  {
    address: '0xdac17f958d2ee523a2206206994597c13d831ec7',
    symbol: 'USDT',
    name: 'Tether',
    decimals: 6,
    coinId: 'tether',
  },
  {
    address: '0x6b175474e89094c44da98b954eedeac495271d0f',
    symbol: 'DAI',
    name: 'Dai',
    decimals: 18,
    coinId: 'dai',
  },
  {
    /**
     * Aave's own stablecoin, and it is here because of a measurement rather
     * than a guess. Reconciling a live Aave account against the protocol's
     * own totals, this registry accounted for all of the collateral but
     * only part of the debt — the missing part was GHO, which exists
     * almost entirely as Aave borrowings and so appears in no "majors" list.
     * An unpriced debt makes someone look richer than they are, which is the
     * one direction this app must not round in.
     *
     * Symbol, decimals and address all read off-chain; the address was taken
     * from the pool's own `getReservesList()`, not from memory.
     */
    address: '0x40d16fc0246ad3160ccc09b8d0d3a2cd28ae6c2f',
    symbol: 'GHO',
    name: 'GHO',
    decimals: 18,
    coinId: 'gho',
  },
  {
    address: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
    symbol: 'WETH',
    name: 'Wrapped Ether',
    decimals: 18,
    coinId: 'weth',
  },
  {
    address: '0x2260fac5e5542a773aa44fbcfedf7c193bc2c599',
    symbol: 'WBTC',
    name: 'Wrapped Bitcoin',
    decimals: 8,
    coinId: 'wrapped-bitcoin',
  },
  {
    address: '0xae7ab96520de3a18e5e111b5eaab095312d7fe84',
    symbol: 'stETH',
    name: 'Lido Staked Ether',
    decimals: 18,
    coinId: 'staked-ether',
  },
  {
    /**
     * The wrapper is what people actually hold once stETH has been anywhere —
     * used as collateral, bridged, or put in an L2 pool — because stETH's
     * rebasing balance breaks most contracts that expect a fixed one. Holding
     * only the stETH entry meant those balances read as zero.
     *
     * **Priced on its own feed, unlike WFLR.** This looks like the WNat case and
     * is the opposite of it: wstETH is a *share* token, not a 1:1 claim.
     * `stEthPerToken()` is greater than 1 (and rises over time), so one wstETH
     * is more than one stETH and borrowing stETH's quote would understate the
     * row by a growing margin — not a rounding drift but a material fraction of
     * the position. The dedicated `wrapped-steth` feed tracks that ratio, and
     * checks out against the contract rather than wandering the way thin
     * wrapped listings do. So the rule from WFLR still holds; it just resolves
     * the other way here, because the underlying relationship is different.
     *
     * Symbol, name and decimals read off-chain from the contract, per the note
     * above this list.
     */
    address: '0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0',
    symbol: 'wstETH',
    name: 'Wrapped Liquid Staked Ether',
    decimals: 18,
    coinId: 'wrapped-steth',
  },
  {
    address: '0x514910771af9ca656af840dff83e8264ecf986ca',
    symbol: 'LINK',
    name: 'Chainlink',
    decimals: 18,
    coinId: 'chainlink',
  },
  {
    address: '0x1f9840a85d5af5bf1d1762f925bdaddc4201f984',
    symbol: 'UNI',
    name: 'Uniswap',
    decimals: 18,
    coinId: 'uniswap',
  },
  {
    address: '0x7fc66500c84a76ad7e9c93437bfc5ac33e2ddae9',
    symbol: 'AAVE',
    name: 'Aave',
    decimals: 18,
    coinId: 'aave',
  },
];

const EVM_CHAINS = {
  ethereum: {
    label: 'Ethereum',
    // Both keyless and both confirmed answering eth_getBalance. Several better
    // known public endpoints now demand a key (Ankr) or are simply down
    // (llamarpc returned 521), so don't add one back without testing it.
    endpoints: ['https://ethereum-rpc.publicnode.com', 'https://1rpc.io/eth'],
    native: { symbol: 'ETH', name: 'Ethereum', coinId: 'ethereum' },
    tokens: ETHEREUM_TOKENS,
  },
  xdc: {
    label: 'XDC',
    endpoints: ['https://erpc.xinfin.network', 'https://rpc.xinfin.network'],
    native: { symbol: 'XDC', name: 'XDC Network', coinId: 'xdce-crowd-sale' },
    tokens: [],
  },
  flare: {
    label: 'Flare',
    endpoints: ['https://flare-api.flare.network/ext/C/rpc', 'https://flare.public-rpc.com'],
    native: { symbol: 'FLR', name: 'Flare', coinId: 'flare-networks' },
    tokens: [
      {
        // Wrapping is a prerequisite for FTSO delegation, so most real Flare
        // holders keep a large part of their FLR here. Omitting it would
        // understate their balance badly. Symbol and decimals read off-chain.
        address: '0x1d80c49bbbcd1c0911346656b529df9e5c2f783d',
        symbol: 'WFLR',
        name: 'Wrapped Flare',
        decimals: 18,
        /**
         * FLR's feed, not `wrapped-flare`'s — deliberately.
         *
         * WNat mints and burns at exactly 1:1 on demand, so a WFLR is a claim
         * on a FLR and cannot be worth anything else for longer than it takes
         * someone to unwrap it. CoinGecko lists `wrapped-flare` anyway, off a
         * market thin enough to drift: measured 2026-08-01, it quoted $0.005583
         * against FLR's $0.006186 — 9.7% low, with a 24h change of -11.2% vs
         * -2.2%. On an account holding 150k WFLR that is a $91 error in net
         * worth, and a wobble in the chart that never happened.
         *
         * Consequence: WFLR and FLR rows share a quote key, which is correct —
         * they are the same asset in two wrappers.
         */
        coinId: 'flare-networks',
      },
    ],
  },
} satisfies Record<string, EvmChainConfig>;

export type EvmChainKey = keyof typeof EVM_CHAINS;

const HEX40 = /^[0-9a-f]{40}$/;

/** Extracts the 40 hex characters from an `0x…` or `xdc…` address. */
export function evmHexBody(address: string): string | null {
  const lower = address.toLowerCase();
  const body =
    lower.startsWith('0x') || lower.startsWith('xdc')
      ? lower.slice(lower.startsWith('0x') ? 2 : 3)
      : lower;
  return HEX40.test(body) ? body : null;
}

/**
 * EIP-55: uppercase a hex letter when the matching nibble of keccak256 of the
 * lowercase address is >= 8. Node's crypto can't do keccak256 (its `sha3-256`
 * is a different function), hence the `@noble/hashes` dependency.
 */
function toEip55(body: string): string {
  const hash = keccak_256(new TextEncoder().encode(body));
  return [...body]
    .map((char, index) => {
      const nibble = index % 2 === 0 ? hash[index >> 1] >> 4 : hash[index >> 1] & 0x0f;
      return nibble >= 8 ? char.toUpperCase() : char;
    })
    .join('');
}

/**
 * Any 20-byte hex string is a syntactically valid address, so a typo that stays
 * hex is still "valid" and will simply read as empty — the failure mode we can't
 * fix. What we *can* do is honour EIP-55: a mixed-case address carries a
 * checksum, so verify it and reject a mistyped one. Wallets export mixed case,
 * so this catches the common paste. An all-lowercase address carries no
 * checksum information and has to be accepted as-is.
 */
export function isValidEvmAddress(address: string): boolean {
  const body = evmHexBody(address);
  if (!body) return false;

  const typed = address.trim().replace(/^(0x|0X|xdc|XDC)/, '');
  const isMixedCase = typed !== typed.toLowerCase() && typed !== typed.toUpperCase();
  return !isMixedCase || typed === toEip55(body);
}

/**
 * Canonical `0x…` form with EIP-55 casing — how every Ethereum tool displays an
 * address. Deterministic, so it's still safe to dedupe on. Must only be applied
 * *after* validation: re-casing an address would repair a bad checksum and
 * silently undo the check above.
 */
export function toChecksumEvmAddress(address: string): string | null {
  const body = evmHexBody(address);
  return body === null ? null : `0x${toEip55(body)}`;
}

/** Converts hex wei to whole units without losing the integer part to floats. */
export function hexToUnits(hex: unknown, decimals: number): number {
  if (typeof hex !== 'string' || !hex.startsWith('0x')) return 0;
  let raw: bigint;
  try {
    raw = BigInt(hex);
  } catch {
    return 0;
  }
  const base = 10n ** BigInt(decimals);
  return Number(raw / base) + Number(raw % base) / Number(base);
}

async function evmRpc(config: EvmChainConfig, method: string, params: unknown[]): Promise<unknown> {
  const body = await postJson(config.label, config.endpoints, {
    jsonrpc: '2.0',
    id: 1,
    method,
    params,
  });
  if (body?.error) {
    throw new Error(String(body.error.message ?? `${config.label} RPC error`));
  }
  return body?.result;
}

/**
 * Raw JSON-RPC against Flare's C-Chain, reusing this file's endpoint failover,
 * timeout and User-Agent.
 *
 * Exported for `flare.ts`, which reads delegation and staking state that has no
 * equivalent on the other chains and so doesn't belong in the generic
 * `fetchEvmBalances` path. Routing it through here rather than letting that
 * file open its own connections keeps every Flare request on one set of
 * endpoints — swap the RPC list once and everything follows.
 */
export async function flareRpc(method: string, params: unknown[]): Promise<unknown> {
  return evmRpc(EVM_CHAINS.flare, method, params);
}

/**
 * The same door for Ethereum, exported for `aave.ts`.
 *
 * An Aave position is invisible to `fetchEvmBalances` for the same structural
 * reason a Flare validator stake is — the tokens are held by the pool, not by
 * the account — so it needs raw `eth_call`, and it should go out over the same
 * two endpoints with the same failover rather than opening its own.
 */
export async function ethereumRpc(method: string, params: unknown[]): Promise<unknown> {
  return evmRpc(EVM_CHAINS.ethereum, method, params);
}

export async function fetchEvmBalances(
  chain: EvmChainKey,
  address: string,
): Promise<WalletBalances> {
  const config: EvmChainConfig = EVM_CHAINS[chain];
  const body = evmHexBody(address);
  if (!body) throw new Error(`Not a valid ${config.label} address`);
  const hexAddress = `0x${body}`;

  // One request per asset, in parallel. A JSON-RPC batch would be one round trip
  // instead of ten, but 1rpc.io answers 502 to batched bodies, so batching would
  // cost Ethereum its fallback endpoint. Parallel calls each fall back
  // independently, which is the more useful property.
  const [nativeWei, ...tokenResults] = await Promise.all([
    evmRpc(config, 'eth_getBalance', [hexAddress, 'latest']),
    ...config.tokens.map((token) =>
      // balanceOf(address) — selector 0x70a08231, argument left-padded to 32 bytes.
      evmRpc(config, 'eth_call', [
        { to: token.address, data: `0x70a08231${body.padStart(64, '0')}` },
        'latest',
      ]).catch((error) => {
        console.warn(`[${chain}] ${token.symbol} balanceOf failed: ${(error as Error).message}`);
        return null;
      }),
    ),
  ]);

  const assets: WalletAsset[] = [];

  const native = hexToUnits(nativeWei, 18);
  if (native > 0) {
    assets.push({
      chainAsset: 'native',
      symbol: config.native.symbol,
      name: config.native.name,
      coinId: config.native.coinId,
      quantity: native,
    });
  }

  config.tokens.forEach((token, index) => {
    const quantity = hexToUnits(tokenResults[index], token.decimals);
    if (quantity > 0) {
      assets.push({
        chainAsset: token.address,
        symbol: token.symbol,
        name: token.name,
        coinId: token.coinId,
        quantity,
      });
    }
  });

  // Other tokens are invisible to us here, so we can't even count them —
  // WALLET_CHAIN_META carries the coverage note the UI shows instead.
  return { assets, unknownTokens: 0 };
}

/* -------------------------------------------------------------- Hedera ----- */

const HEDERA_HOSTS = [
  'https://mainnet-public.mirrornode.hedera.com',
  'https://mainnet.mirrornode.hedera.com',
];
const TINYBARS_PER_HBAR = 100_000_000;

/** Hedera identifies accounts as `shard.realm.num`, e.g. `0.0.1234`. */
export function isValidHederaAccountId(id: string): boolean {
  return /^\d{1,10}\.\d{1,10}\.\d{1,12}$/.test(id);
}

export async function fetchHederaBalances(accountId: string): Promise<WalletBalances> {
  const body = await getJson('Hedera', HEDERA_HOSTS, `/api/v1/accounts/${accountId}`);
  if (body === NOT_FOUND) {
    throw new Error('No such account on Hedera mainnet');
  }
  if (body?.deleted) {
    throw new Error('This Hedera account has been deleted');
  }

  const tinybars = Number(body?.balance?.balance ?? 0);
  const hbar = Number.isFinite(tinybars) ? tinybars / TINYBARS_PER_HBAR : 0;

  // Staking on Hedera doesn't move funds out of the account, so this balance is
  // complete for HBAR — unlike Solana, there's no separate stake account.
  return {
    assets:
      hbar > 0
        ? [
            {
              chainAsset: 'native',
              symbol: 'HBAR',
              name: 'Hedera',
              coinId: 'hedera-hashgraph',
              quantity: hbar,
            },
          ]
        : [],
    unknownTokens: Array.isArray(body?.balance?.tokens) ? body.balance.tokens.length : 0,
  };
}

/* --------------------------------------------------------- XPR Network ----- */

/**
 * XPR Network (formerly Proton) is an Antelope chain, and two of its quirks
 * shape everything below.
 *
 * **An address is a human-readable name.** `mywallet` and `mywa1let` are both
 * perfectly valid accounts, so unlike Bitcoin or Stellar there is no checksum to
 * catch a typo — a mistyped name silently watches a stranger, or an account that
 * exists and holds nothing. Hence the `typoRisk` copy in `WALLET_CHAIN_META`.
 *
 * **The chain's core symbol is SYS, not XPR.** `get_account` reports resources
 * as `"10.0000 SYS"` and omits `core_liquid_balance` entirely, so the field that
 * looks like the balance on every other Antelope chain is a dead end here. The
 * XPR balance has to come from the `eosio.token` contract directly.
 *
 * The other thing worth knowing: most XPR on an active account is **staked**,
 * and staked XPR does not appear in the token balance at all. Reading only the
 * liquid balance would under-report a staker's holding by most of its value, so
 * this reader adds the stake, the accrued-but-unclaimed rewards, and anything
 * mid-unstake. See `fetchXprBalances` for why they end up as one row.
 */
const XPR_HOSTS = [
  // eosusa answers a missing account with a clean 400 + `account_query_exception`;
  // greymass returns a 500 with the same fact buried in an exception detail.
  // Preferring the well-behaved one keeps the common case on the tidy path.
  'https://proton.eosusa.io',
  'https://api.protonnz.com',
  'https://proton.greymass.com',
];

/** XPR carries 4 decimals, and the system tables store raw integer units. */
export const XPR_UNITS = 10_000;

export const XPR_TOKEN_CONTRACT = 'eosio.token';

function xprEndpoints(path: string): string[] {
  return XPR_HOSTS.map((host) => `${host}${path}`);
}

/**
 * One `/v1/chain/*` call against the XPR node pool, with the same failover the
 * balance reader gets.
 *
 * Exported for `protonLoan.ts`, which reads lending state that has no analogue
 * on the other chains. Routing it through here rather than letting that file
 * open its own connections keeps every XPR request on one host list — swap
 * `XPR_HOSTS` once and everything follows. Same arrangement as `flareRpc`.
 */
export async function xprChainCall(path: string, body: unknown): Promise<any> {
  return postJson('XPR', xprEndpoints(`/v1/chain/${path}`), body);
}

/**
 * Every row of a contract table, following `more`/`next_key` to the end.
 *
 * Bounded at 20 pages. A table this walks is a market list or a config list —
 * tens of rows, not millions — so hitting the cap means something changed
 * shape, and looping forever against a public node is the worse failure.
 */
export async function xprTableRows(
  code: string,
  scope: string,
  table: string,
  limit = 200,
): Promise<any[]> {
  const rows: any[] = [];
  let lowerBound = '';
  for (let page = 0; page < 20; page += 1) {
    const body = await xprChainCall('get_table_rows', {
      json: true,
      code,
      scope,
      table,
      limit,
      ...(lowerBound ? { lower_bound: lowerBound } : {}),
    });
    if (Array.isArray(body?.rows)) rows.push(...body.rows);
    if (!body?.more || !body?.next_key) break;
    lowerBound = String(body.next_key);
  }
  return rows;
}

/**
 * One row of a contract table keyed by account name, or null.
 *
 * `key_type: 'name'` is not optional decoration. Antelope names may be made
 * entirely of the digits 1–5, and without it the node parses a bound like
 * `"1115"` as the *integer* 1115 instead of the name-encoded key — returning no
 * row and silently reporting a staker's balance as zero. Alphabetic names happen
 * to work either way, which is exactly what makes the bug easy to ship: it only
 * bites accounts whose names are all digits.
 *
 * `keyField` differs by contract: `lending.loan` calls it `account`, the `eosio`
 * system tables call it `owner`, some contracts call it `key`. Whatever the name,
 * the field holds the account. Bounds are inclusive so the row should already
 * be the right one, but confirming the owner costs nothing and means a node that
 * ever returns the *next* key cannot attribute a stranger's balance here.
 */
export async function xprRowByAccount(
  code: string,
  scope: string,
  table: string,
  account: string,
  keyField: 'account' | 'owner' | 'key' = 'account',
): Promise<any | null> {
  const body = await xprChainCall('get_table_rows', {
    json: true,
    code,
    scope,
    table,
    key_type: 'name',
    index_position: 1,
    lower_bound: account,
    upper_bound: account,
    limit: 1,
  });
  const row = Array.isArray(body?.rows) ? body.rows[0] : null;
  return row?.[keyField] === account ? row : null;
}

/**
 * *Every* row of a table belonging to one account, via a secondary index.
 *
 * The sibling of `xprRowByAccount`, for the contracts that let an account hold
 * more than one row. `lock.token`'s `stakes` is the case that prompted it: one
 * row per lock tranche, all sharing an `account` on secondary index 2, with the
 * primary key being a global stake counter. Reading it any other way would mean
 * paging the entire contract table — hundreds of thousands of strangers' locks —
 * to find two of them.
 *
 * The same `key_type: 'name'` warning applies as on `xprRowByAccount`, and for
 * the same reason: an all-digit Antelope name parsed as an integer bound returns
 * nothing, and "nothing" here reads as "this account has no stake".
 *
 * Owner is re-checked on every row. Bounds are inclusive so they should all
 * match, but a node that ever returned one past the end would otherwise
 * attribute a stranger's lock to this user, and that is a worse failure than
 * missing a row.
 *
 * **Deliberately does not paginate, and throws instead.** On a secondary index
 * every row here shares one key, so `next_key` comes back equal to the bound we
 * already sent — following it re-reads the same page forever. The alternative
 * would be to silently keep the first page, and a truncated list of locks is an
 * understated position presented as a complete one. Refusing is the honest
 * failure: the caller turns it into a visible read error for that account.
 */
export async function xprRowsByAccountIndex(
  code: string,
  scope: string,
  table: string,
  account: string,
  indexPosition: number,
  limit = 500,
): Promise<any[]> {
  const body = await xprChainCall('get_table_rows', {
    json: true,
    code,
    scope,
    table,
    key_type: 'name',
    index_position: indexPosition,
    lower_bound: account,
    upper_bound: account,
    limit,
  });
  if (body?.more) {
    throw new Error(
      `${code}.${table} has more than ${limit} rows for ${account} — refusing a partial read`,
    );
  }
  const rows = Array.isArray(body?.rows) ? body.rows : [];
  return rows.filter((row: any) => row?.account === account);
}

/**
 * Proton wallets display account names as `@alice`, and that is what people
 * paste. Case is not information in an Antelope name — uppercase is simply not
 * in the alphabet — so folding it is a repair, not a mask over a typo.
 */
export function cleanXprAccount(value: string): string {
  return value.trim().toLowerCase().replace(/^@/, '');
}

/**
 * Antelope names: 1–12 characters from `a–z`, `1–5` and `.`, with the dot only
 * ever between other characters. Digits 6–9 and 0 are genuinely not in the
 * alphabet, which is the one class of typo this can catch.
 */
export function isValidXprAccount(name: string): boolean {
  return /^[a-z1-5](?:[a-z1-5.]{0,10}[a-z1-5])?$/.test(cleanXprAccount(name));
}

/** Recognises both node flavours' way of saying "no such account". */
function isXprMissingAccount(_status: number, payload: unknown): boolean {
  const error = (payload as any)?.error;
  if (error?.name === 'account_query_exception') return true;
  const details = JSON.stringify(error?.details ?? '');
  return details.includes('unknown key');
}

/** Parses an Antelope asset string such as `"1000000.0000 XPR"`. */
function parseAntelopeAsset(value: unknown, symbol: string): number {
  if (typeof value !== 'string') return 0;
  const [amount, ticker] = value.trim().split(/\s+/);
  // A different symbol is not a small discrepancy, it's a different token —
  // adding it to an XPR total would be silently wrong.
  if (ticker !== symbol) return 0;
  const parsed = Number(amount);
  return Number.isFinite(parsed) ? parsed : 0;
}

/* ---------------------------------------------------------- XPR NFTs (AA) --- */

/**
 * One AtomicAssets collection held by an XPR account.
 *
 * Deliberately a different shape from `XrpNftGroup`: the name and the artwork
 * arrive **with** the discovery call here, so there is no second metadata step
 * to feed. See `fetchXprNfts` for why.
 */
export interface XprNftGroup {
  /** On-chain collection id, e.g. `examplebadges1` or `123456789012`. Unique per chain. */
  collectionName: string;
  /** Human name from the collection record, e.g. "Soon.Market - Badges". */
  name: string | null;
  /** Bare IPFS CID for the collection's image, or a full URL. Never normalized here. */
  image: string | null;
  pieces: number;
  /** A representative `asset_id` from the group, for an explorer link. */
  sampleAssetId: string;
}

/**
 * The AtomicHub AtomicAssets indexer for XPR Network. Keyless, and the only
 * practical way to read these.
 *
 * The node route does technically work — `atomicassets`/`assets` scoped to the
 * account lists every piece — but every field a person would want is in
 * `immutable_serialized_data`, an AtomicAssets binary blob that can only be
 * decoded by first reading the collection's `schemas` row and running its format
 * table over the bytes. Verified on-chain: the asset rows come back with
 * `immutable_serialized_data: []` and `template_id: 12345`, so even the name
 * lives one more indirection away, on the template, serialized again. Carrying a
 * deserializer for that is a large amount of code to reproduce what this
 * endpoint returns already decoded.
 */
const XPR_NFT_HOSTS = ['https://proton.api.atomicassets.io'];

/**
 * Every NFT the XPR account holds, grouped by collection.
 *
 * **This is a much better position than XRPL NFTs are in**, and the difference
 * drives the whole design. In practice the indexer typically returns a real
 * name *and* an image CID for every collection in a single call. On the XRP
 * Ledger the equivalent needs a name derived from a token title and an IPFS
 * gateway crawl that fails about half the time. So XPR collections are stored
 * fully resolved at sync time and never enter the artwork retry queue — there
 * is nothing left to retry.
 *
 * Artwork preference is asset image → asset video → collection image.
 * Per-asset `img` is often missing; some pieces carry a `video` CID and no
 * image, and the collection image is usually present on every one. So the
 * collection's own artwork is the reliable layer and the per-asset one is the
 * upgrade, which is the opposite of what a marketplace UI does.
 *
 * Paginated. 100 per page is the endpoint's comfortable size, and 20 pages caps
 * this at 2,000 pieces — beyond that a gallery is not the right tool anyway.
 */
export async function fetchXprNfts(account: string): Promise<XprNftGroup[]> {
  const groups = new Map<string, XprNftGroup>();

  for (let page = 1; page <= 20; page += 1) {
    const query = `owner=${encodeURIComponent(account)}&limit=100&page=${page}&order=asc&sort=asset_id`;
    const body = await getJson('XPR NFT', XPR_NFT_HOSTS, `/atomicassets/v1/assets?${query}`);

    // An account that holds nothing is a 200 with an empty array, so NOT_FOUND
    // here means the *endpoint* rejected the request, not that the account is
    // empty. Either way there is nothing to report and nothing to retry.
    if (body === NOT_FOUND) return [...groups.values()];

    const assets: any[] = Array.isArray(body?.data) ? body.data : [];
    for (const asset of assets) {
      const collectionName = String(asset?.collection?.collection_name ?? '');
      const assetId = String(asset?.asset_id ?? '');
      if (!collectionName || !assetId) continue;

      // A burned asset is still returned by this endpoint with the original
      // owner attached. It is not held any more, so counting it would report
      // pieces the account cannot show or sell.
      if (asset?.burned_at_time) continue;

      const artwork = firstXprImage(asset);

      const existing = groups.get(collectionName);
      if (!existing) {
        groups.set(collectionName, {
          collectionName,
          name: trimmedOrNull(asset?.collection?.name),
          image: artwork,
          pieces: 1,
          sampleAssetId: assetId,
        });
      } else {
        existing.pieces += 1;
        // Same reasoning as the XRPL sample-token choice: prefer a piece that
        // actually has artwork, because the one kept decides what the tile shows.
        if (!existing.image && artwork) {
          existing.image = artwork;
          existing.sampleAssetId = assetId;
        }
      }
    }

    if (assets.length < 100) break;
  }

  return [...groups.values()].sort((a, b) => b.pieces - a.pieces);
}

/** One individual XPR Network NFT held by an account. */
export interface XprNftPiece {
  assetId: string;
  name: string | null;
  /** Bare IPFS CID or full URL, unnormalized — same contract as `XprNftGroup.image`. */
  image: string | null;
  /** `template_mint` — "the Nth ever minted of this template". */
  mintNumber: number | null;
}

/**
 * The individual pieces of one XPR collection an account holds.
 *
 * Filters server-side on `collection_name`, and comes back fully decoded — name,
 * image and mint number per asset, in one call. That is the whole reason the
 * detail page needs no artwork cache for this chain, unlike XRPL.
 */
export async function fetchXprNftPieces(
  account: string,
  collectionName: string,
): Promise<XprNftPiece[]> {
  const pieces: XprNftPiece[] = [];

  for (let page = 1; page <= 20; page += 1) {
    const query =
      `owner=${encodeURIComponent(account)}` +
      `&collection_name=${encodeURIComponent(collectionName)}` +
      `&limit=100&page=${page}&order=asc&sort=asset_id`;
    const body = await getJson('XPR NFT', XPR_NFT_HOSTS, `/atomicassets/v1/assets?${query}`);
    if (body === NOT_FOUND) return pieces;

    const assets: any[] = Array.isArray(body?.data) ? body.data : [];
    for (const asset of assets) {
      const assetId = String(asset?.asset_id ?? '');
      // Same reason as `fetchXprNfts`: a burned asset still comes back with its
      // former owner attached, and it is not held any more.
      if (!assetId || asset?.burned_at_time) continue;

      const mint = Number(asset?.template_mint);
      pieces.push({
        assetId,
        name: trimmedOrNull(asset?.data?.name) ?? trimmedOrNull(asset?.name),
        image: firstXprImage(asset),
        mintNumber: Number.isFinite(mint) ? mint : null,
      });
    }

    if (assets.length < 100) break;
  }

  return pieces;
}

/**
 * Asset artwork first, then the collection's, and a video only as a last resort
 * — see `fetchXprNfts`.
 *
 * The video ordering is not cosmetic. A tile renders an `<img>`, so an `mp4`
 * CID stores perfectly and then displays as a broken image. Measured on the
 * user's account: one of six collections ("Historic Event") publishes *only*
 * `data.video` per asset, and its collection record carries a normal jpeg — so
 * dropping below the asset to the collection turns the one guaranteed-broken
 * tile into a correct one. A video is still kept over nothing at all, on the
 * theory that a collection with neither an asset image nor a collection image
 * has nothing better to offer.
 */
function firstXprImage(asset: any): string | null {
  return (
    trimmedOrNull(asset?.data?.img) ??
    trimmedOrNull(asset?.data?.image) ??
    trimmedOrNull(asset?.collection?.img) ??
    trimmedOrNull(asset?.data?.video)
  );
}

function trimmedOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * One row of an `eosio` system table, keyed by account name.
 *
 * Exported for `xprStaking.ts`, which reads the same `votersxpr`/`refundsxpr`
 * rows in more detail than a balance sync needs.
 */
export async function fetchXprSystemRow(table: string, account: string): Promise<any | null> {
  return xprRowByAccount('eosio', 'eosio', table, account, 'owner');
}

/**
 * Best-effort count of the other tokens on the account, via a third-party light
 * API because the standard node endpoints have no "list this account's tokens"
 * call. Failure returns 0 rather than throwing: this is a footnote in the UI,
 * and it must never be the reason a balance sync fails.
 *
 * Zero-amount rows are excluded — on XPR Network a large majority of them are
 * airdropped spam contracts the account never opted into, and reporting "you
 * also hold 47 other tokens" when all 47 are empty is noise, not honesty.
 */
async function countXprOtherTokens(account: string): Promise<number> {
  try {
    const body = await getJson(
      'XPR',
      ['https://proton.light-api.net'],
      `/api/balances/proton/${account}`,
    );
    if (body === NOT_FOUND) return 0;
    const rows: any[] = Array.isArray(body?.balances) ? body.balances : [];
    return rows.filter(
      (row) =>
        Number(row?.amount) > 0 &&
        !(row?.currency === 'XPR' && row?.contract === XPR_TOKEN_CONTRACT),
    ).length;
  } catch (error) {
    console.warn(`[XPR] token count unavailable: ${(error as Error).message}`);
    return 0;
  }
}

export async function fetchXprBalances(account: string): Promise<WalletBalances> {
  const name = cleanXprAccount(account);

  // Existence has to be established separately: `get_currency_balance` answers
  // `[]` for a nonexistent account and for a real one holding zero XPR alike,
  // so without this check a mistyped name would look like an empty wallet.
  const found = await postJson(
    'XPR',
    xprEndpoints('/v1/chain/get_account'),
    { account_name: name },
    isXprMissingAccount,
  );
  if (found === NOT_FOUND) {
    throw new Error('No such account on XPR Network');
  }

  const [balances, voter, refund, unknownTokens] = await Promise.all([
    postJson('XPR', xprEndpoints('/v1/chain/get_currency_balance'), {
      code: XPR_TOKEN_CONTRACT,
      account: name,
      symbol: 'XPR',
    }),
    fetchXprSystemRow('votersxpr', name),
    fetchXprSystemRow('refundsxpr', name),
    countXprOtherTokens(name),
  ]);

  const liquid = parseAntelopeAsset(Array.isArray(balances) ? balances[0] : null, 'XPR');
  const staked = Number(voter?.staked ?? 0) / XPR_UNITS;
  // Accrued staking rewards, credited to the account and claimable at any time.
  // Counted for the same reason Stellar's base reserve is: it is the holder's
  // XPR, and every explorer shows it as theirs.
  const rewards = Number(voter?.claimamount ?? 0) / XPR_UNITS;
  // Unstaking XPR sits in a refund row for the cooldown. Still owned, still
  // coming back — leaving it out would make an unstake look like a loss.
  const unstaking = parseAntelopeAsset(refund?.quantity, 'XPR');

  const quantity = [liquid, staked, rewards, unstaking]
    .map((part) => (Number.isFinite(part) ? part : 0))
    .reduce((sum, part) => sum + part, 0);

  // One row, not four. Slice 28 groups holdings by symbol, and the price feed
  // keys off it, so four XPR rows would either collapse anyway or double-count
  // depending on the path — and all four *are* the same asset. The split is
  // worth surfacing, but as a breakdown on the asset page, not as fake
  // positions in the ledger.
  return {
    assets:
      quantity > 0
        ? [
            {
              chainAsset: 'native',
              symbol: 'XPR',
              name: 'XPR Network',
              coinId: 'proton',
              quantity,
            },
          ]
        : [],
    unknownTokens,
  };
}

/* ------------------------------------------------------------- Bitcoin ----- */

/** The standard base58 alphabet — Bitcoin's, and Solana's. Ripple's differs. */
export const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/**
 * Esplora mirrors, in the order measured to survive a bulk sweep — see
 * {@link BTC_SCAN_CONCURRENCY}. Both are Esplora instances returning
 * byte-identical payloads, which makes them a genuine fallback pair rather
 * than two flavours of parsing.
 *
 * blockstream.info caps unauthenticated use at 700 requests/hour per IP. A
 * gap-limit sweep of one extended key is ~60 lookups, so ordinary use is
 * nowhere near it, but a burst of syncs can trip it — which is exactly why the
 * fallback exists and why a throttled lookup must never be read as an empty
 * address.
 */
const ESPLORA_HOSTS = ['https://blockstream.info/api', 'https://mempool.space/api'];
const SATS_PER_BTC = 100_000_000;

/** Mainnet P2PKH ('1…') and P2SH ('3…') version bytes. */
const BTC_BASE58_VERSIONS = new Set([0x00, 0x05]);

/**
 * Every Bitcoin address format carries a checksum, so a typo is rejected here
 * rather than quietly watching a stranger's address:
 *  - `1…` / `3…` — base58check, 1 version byte + 20-byte hash
 *  - `bc1q…`    — bech32, witness v0, 20-byte (P2WPKH) or 32-byte (P2WSH) program
 *  - `bc1p…`    — bech32m, witness v1 (taproot), 32-byte program
 *  - `xpub…` / `ypub…` / `zpub…` — an extended public key, checked by
 *    `bitcoinHd.ts` (base58check too, and rejecting `*prv` outright)
 */
export function isValidBitcoinAddress(address: string): boolean {
  const trimmed = address.trim();

  // An extended public key is accepted here too: `wallets.ts` routes both
  // through one validator, and both are things a user legitimately pastes into
  // the Bitcoin field. Which one it is decides the read path below, not whether
  // the input is valid.
  if (isExtendedPublicKey(trimmed)) return true;

  if (/^(bc1|BC1)/.test(trimmed)) {
    const decoded = decodeBech32(trimmed);
    if (!decoded || decoded.hrp !== 'bc' || decoded.words.length === 0) return false;

    const version = decoded.words[0];
    const program = wordsToBytes(decoded.words.slice(1));
    if (!program) return false;

    // Segwit v0 must use bech32; v1+ must use bech32m. Getting this backwards is
    // exactly the bug BIP-350 exists to prevent.
    if (version === 0) {
      return !decoded.isBech32m && (program.length === 20 || program.length === 32);
    }
    if (version === 1) return decoded.isBech32m && program.length === 32;
    return decoded.isBech32m && program.length >= 2 && program.length <= 40 && version <= 16;
  }

  if (!/^[13]/.test(trimmed)) return false;
  const payload = decodeBase58Check(trimmed, BASE58_ALPHABET);
  return payload !== null && payload.length === 21 && BTC_BASE58_VERSIONS.has(payload[0]);
}

/**
 * Retries the Esplora hosts with backoff before giving up.
 *
 * `getJson` tries each host once and then throws, which is right for a one-shot
 * balance read. A gap-limit sweep is a different shape of request: hundreds of
 * lookups in a burst, which is precisely what earns a 429, and a single throttled
 * lookup in the middle would otherwise fail the whole wallet. Both hosts
 * rate-limiting at the same moment is usually momentary, so pausing and asking
 * again recovers where moving on cannot.
 *
 * It still gives up eventually. Exhausting the retries throws, and a failed sync
 * is the honest outcome — the alternative is treating a throttled lookup as an
 * empty address, which would silently subtract real money from the total.
 */
const BTC_RETRY_DELAYS_MS = [400, 1200, 3000];

async function getBtcJsonWithBackoff(path: string): Promise<any | typeof NOT_FOUND> {
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= BTC_RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      return await getJson('Bitcoin', ESPLORA_HOSTS, path);
    } catch (error) {
      lastError = error as Error;
      const delay = BTC_RETRY_DELAYS_MS[attempt];
      if (delay === undefined) break;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  throw lastError ?? new Error('Bitcoin API unreachable');
}

/**
 * Reads one address's confirmed stats.
 *
 * Esplora reports totals, not a balance: funded minus spent across all the
 * outputs ever paid to this address. Confirmed only — `mempool_stats` is
 * deliberately ignored, since unconfirmed dust spam to well-known addresses is
 * common and a pending balance isn't yours yet.
 */
async function fetchBtcAddressStats(address: string): Promise<AddressStats | null> {
  const body = await getBtcJsonWithBackoff(`/address/${address}`);
  if (body === NOT_FOUND) return null;

  const funded = Number(body?.chain_stats?.funded_txo_sum ?? 0);
  const spent = Number(body?.chain_stats?.spent_txo_sum ?? 0);
  const txCount = Number(body?.chain_stats?.tx_count ?? 0);
  const sats = Number.isFinite(funded) && Number.isFinite(spent) ? funded - spent : 0;

  return {
    sats: Math.max(sats, 0),
    txCount: Number.isFinite(txCount) ? txCount : 0,
  };
}

/**
 * Concurrency for the derived-address sweep.
 *
 * Four, measured rather than guessed — and the measurement also settles the host
 * order in {@link ESPLORA_HOSTS}. 80 address lookups at 4 in flight:
 *
 *   blockstream.info → 80 ok, 0 rate-limited, 3.0s
 *   mempool.space    → 65 ok, 8 rate-limited, 7 failed, 32.9s
 *
 * A gap-limit sweep is exactly the bulk pattern mempool.space throttles, so
 * blockstream.info stays first and mempool.space remains the fallback. Both
 * being Esplora means the fallback needs no separate parsing.
 *
 * Going wider buys little — a scan is usually one or two windows — and risks the
 * rate limit, which would surface as a failed sync. That is the correct failure
 * (better than a low number that looks right), but it is still a failure worth
 * not provoking.
 */
const BTC_SCAN_CONCURRENCY = 4;

/**
 * Reads a window of addresses in parallel, preserving input order.
 *
 * This is the {@link AddressWindowReader} the scan in `bitcoinHd.ts` runs on —
 * the whole of this file's involvement in an HD scan. Derivation and gap-limit
 * arithmetic live there and are tested without a network; concurrency, host
 * fallback and backoff live here.
 */
const readBtcAddressWindow: AddressWindowReader = async (addresses) => {
  const results = new Array<AddressStats | null>(addresses.length);
  let cursor = 0;

  async function worker() {
    while (cursor < addresses.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await fetchBtcAddressStats(addresses[index]);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(BTC_SCAN_CONCURRENCY, addresses.length) }, worker),
  );
  return results;
};

/** Wraps a satoshi total in the shared balance shape. */
function bitcoinBalances(sats: number): WalletBalances {
  const btc = Math.max(sats, 0) / SATS_PER_BTC;
  return {
    assets:
      btc > 0
        ? [
            {
              chainAsset: 'native',
              symbol: 'BTC',
              name: 'Bitcoin',
              coinId: 'bitcoin',
              quantity: btc,
            },
          ]
        : [],
    // Bitcoin has no token balances to miss.
    unknownTokens: 0,
  };
}

/**
 * Reads a Bitcoin wallet, from either a single address or an extended public key.
 *
 * The two are told apart by parsing, not by the field the user typed into — an
 * `xpub` is a different kind of thing from an address and needs a derivation
 * sweep, but both are valid Bitcoin wallets and the caller should not have to
 * care which it stored.
 */
export async function fetchBitcoinBalances(
  addressOrKey: string,
  extraAddresses: string[] = [],
): Promise<WalletBalances> {
  if (isExtendedPublicKey(addressOrKey)) {
    const { sats } = await scanExtendedKey(addressOrKey, readBtcAddressWindow);
    return bitcoinBalances(sats);
  }

  if (extraAddresses.length > 0) {
    return bitcoinBalances(await sumBtcAddresses([addressOrKey, ...extraAddresses]));
  }

  const stats = await fetchBtcAddressStats(addressOrKey);
  if (stats === null) {
    throw new Error('That address is not a valid Bitcoin address');
  }

  const balances = bitcoinBalances(stats.sats);

  // A zero transaction count is a much stronger statement than a zero balance,
  // and it is the single most common reason a Bitcoin wallet looks broken here:
  // the address is one derivation slot of an HD account and the coins are on
  // other slots. Worth saying explicitly, because "no assets held" sends the
  // user looking for a bug instead of for their extended key.
  //
  // Deliberately not extended to `txCount > 0 && sats === 0` — an address that
  // received and then spent is a different fact and would need different words.
  if (stats.txCount === 0) {
    return { ...balances, notice: 'btcAddressNeverUsed' };
  }

  return balances;
}

/**
 * Total held across an explicit set of addresses — what a WalletConnect session
 * hands over via `getAccountAddresses`.
 *
 * **Deduplicated, because double-counting is the failure mode here.** The
 * account identifier is the wallet's first external address, and wallets are
 * required to include that same address in the list they return, so the naive
 * concatenation counts it twice. This is the app's oldest invariant and the
 * cheapest place to break it.
 *
 * A `null` from the reader means the explorer has never seen that address, which
 * is a real answer meaning zero — an unused change address the wallet handed us
 * ahead of time is the normal case, not an error. A *failed* lookup throws out
 * of `fetchBtcAddressStats` and fails the sync, as it must.
 */
async function sumBtcAddresses(addresses: string[]): Promise<number> {
  const unique = [...new Set(addresses.map((address) => address.trim()).filter(Boolean))];
  const stats = await readBtcAddressWindow(unique);
  return stats.reduce((total, entry) => total + (entry?.sats ?? 0), 0);
}

/* ------------------------------------------------------------- EVM NFTs ----- */

/**
 * Blockscout instances that index NFT ownership, per chain.
 *
 * These are the same explorers `blockscout.ts` already reads transaction history
 * from, so nothing new is being trusted — but this is a *different* endpoint with
 * a materially better property, and it is worth being precise about why an EVM
 * NFT reader is possible at all.
 *
 * `walletNfts.ts` used to say keyless EVM RPC has no "list my NFTs" call. That
 * remains true of RPC: ERC-721 has no reverse index, so finding an account's
 * tokens over `eth_call` means replaying every `Transfer` log ever emitted. What
 * changed is that Blockscout's *indexer* has already done exactly that, and
 * exposes it on `/api/v2` with no key — and it resolves the token metadata too,
 * handing back a name and an `image_url` in the same response.
 *
 * That puts EVM NFTs in the same good position XPR is in rather than the poor one
 * XRPL is in: fully resolved at discovery time, so these rows never join the
 * artwork retry queue and never touch an IPFS gateway server-side.
 */
const EVM_NFT_EXPLORERS: Partial<Record<WalletChain, string>> = {
  flare: 'https://flare-explorer.flare.network',
  ethereum: 'https://eth.blockscout.com',
};

/** True when {@link fetchEvmNfts} has an indexer for this chain. */
export function hasEvmNftIndexer(chain: WalletChain): boolean {
  return chain in EVM_NFT_EXPLORERS;
}

/**
 * One ERC-721/1155 collection an EVM account holds.
 *
 * Every text field is **attacker-chosen** and is passed through unjudged — the
 * caller runs `classifyEvmNft` before any of it is stored. Naming that here
 * rather than filtering in this file keeps the reader a reader: what the chain
 * says and what we are willing to repeat are two different questions, and
 * `evmNftTrust.ts` owns the second one.
 */
export interface EvmNftGroup {
  /** Contract address, lowercased. The collection's whole identity on chain. */
  contract: string;
  /**
   * `name()` exactly as reported, **including any leading whitespace**.
   * Untrusted, and deliberately not trimmed: padding a name with blanks so it
   * sorts above real holdings is one of the signals `classifyEvmNft` reads, and
   * trimming here would erase the evidence before anything could act on it.
   * Callers trim on the way into storage, once the text has been judged worth
   * repeating at all.
   */
  name: string | null;
  /** `symbol()` exactly as reported, untrimmed for the same reason. */
  symbol: string | null;
  /** `ERC-721` or `ERC-1155`. */
  standard: string;
  /** Tokens held, summed across instances — 1155s can hold many of one id. */
  pieces: number;
  /** A token id from the group, for an explorer link. */
  sampleTokenId: string;
  /** Indexer-resolved artwork for a representative piece, already an https URL. */
  image: string | null;
}

/** One individual EVM NFT held by an account. */
export interface EvmNftPiece {
  tokenId: string;
  name: string | null;
  image: string | null;
}

/**
 * Every NFT an EVM account holds, grouped by contract.
 *
 * Paginated with Blockscout's opaque `next_page_params`, which is echoed back as
 * a query string rather than interpreted — the field names differ per endpoint
 * and version, and reconstructing them by hand is how a pager silently starts
 * returning page one forever. Capped at 10 pages; a busy address typically
 * fits in a couple of pages.
 *
 * A `token_instances` array arrives inline with each collection, carrying the
 * per-piece ids and artwork, which is why the detail page needs no second
 * endpoint. `amount` is the authoritative count of tokens held — for an ERC-1155
 * one instance can represent many — so pieces come from it rather than from the
 * array's length.
 */
export async function fetchEvmNfts(
  chain: WalletChain,
  address: string,
): Promise<EvmNftGroup[]> {
  const host = EVM_NFT_EXPLORERS[chain];
  if (!host) return [];

  const groups: EvmNftGroup[] = [];
  let query = 'type=ERC-721%2CERC-1155';

  for (let page = 0; page < 10; page += 1) {
    const body = await getJson(
      `${chain} NFT`,
      [host],
      `/api/v2/addresses/${address}/nft/collections?${query}`,
    );

    // An account that has never held an NFT is a 200 with an empty array, so a
    // 404 here means the explorer rejected the *address*, not that it is empty.
    // Either way there is nothing to report.
    if (body === NOT_FOUND) return groups;

    const items: any[] = Array.isArray(body?.items) ? body.items : [];
    for (const item of items) {
      const contract = String(item?.token?.address_hash ?? '').toLowerCase();
      if (!/^0x[0-9a-f]{40}$/.test(contract)) continue;

      const instances: any[] = Array.isArray(item?.token_instances)
        ? item.token_instances
        : [];
      const sample = instances.find((instance) => instance?.image_url) ?? instances[0];
      const sampleTokenId = String(sample?.id ?? '');
      if (!sampleTokenId) continue;

      const amount = Number(item?.amount);

      groups.push({
        contract,
        name: rawTextOrNull(item?.token?.name),
        symbol: rawTextOrNull(item?.token?.symbol),
        standard: String(item?.token?.type ?? 'ERC-721'),
        // Falls back to the instance count rather than to zero: a collection
        // that is held but reports no amount is still held, and a tile reading
        // "0 pieces" would be a wrong fact where "1 piece" is a floor.
        pieces: Number.isFinite(amount) && amount > 0 ? amount : Math.max(instances.length, 1),
        sampleTokenId,
        image: httpsImageOrNull(sample?.image_url),
      });
    }

    const next = body?.next_page_params;
    if (!next || typeof next !== 'object') break;
    query = `type=ERC-721%2CERC-1155&${new URLSearchParams(next as Record<string, string>)}`;
  }

  return groups.sort((a, b) => b.pieces - a.pieces);
}

/**
 * The individual pieces of one EVM collection an account holds.
 *
 * Walks the same collections endpoint and keeps one contract, rather than asking
 * for the contract's instances directly. That reads like waste and is not:
 * `/tokens/{contract}/instances` lists every piece **ever minted** — thousands
 * for a real collection — and would then need filtering by owner client-side.
 * The account-scoped route already returns only what this wallet holds, which is
 * the question being asked.
 */
export async function fetchEvmNftPieces(
  chain: WalletChain,
  address: string,
  contract: string,
): Promise<EvmNftPiece[]> {
  const host = EVM_NFT_EXPLORERS[chain];
  if (!host) return [];

  const wanted = contract.toLowerCase();
  const pieces: EvmNftPiece[] = [];
  let query = 'type=ERC-721%2CERC-1155';

  for (let page = 0; page < 10; page += 1) {
    const body = await getJson(
      `${chain} NFT`,
      [host],
      `/api/v2/addresses/${address}/nft/collections?${query}`,
    );
    if (body === NOT_FOUND) return pieces;

    const items: any[] = Array.isArray(body?.items) ? body.items : [];
    for (const item of items) {
      if (String(item?.token?.address_hash ?? '').toLowerCase() !== wanted) continue;

      for (const instance of Array.isArray(item?.token_instances) ? item.token_instances : []) {
        const tokenId = String(instance?.id ?? '');
        if (!tokenId) continue;
        pieces.push({
          tokenId,
          // The piece's own metadata `name`, which is per-token and separate from
          // the contract's. Untrusted like everything else here.
          name: trimmedOrNull(instance?.metadata?.name),
          image: httpsImageOrNull(instance?.image_url),
        });
      }
    }

    const next = body?.next_page_params;
    if (!next || typeof next !== 'object') break;
    query = `type=ERC-721%2CERC-1155&${new URLSearchParams(next as Record<string, string>)}`;
  }

  // Numeric token ids sort numerically; anything else falls back to string order
  // so the list is at least stable between views.
  return pieces.sort((a, b) => {
    const left = Number(a.tokenId);
    const right = Number(b.tokenId);
    return Number.isFinite(left) && Number.isFinite(right)
      ? left - right
      : a.tokenId.localeCompare(b.tokenId);
  });
}

/**
 * Keeps an indexer-supplied image only if it is already an `https` URL.
 *
 * Blockscout resolves `ipfs://` itself and hands back a gateway URL — measured
 * live, its own `ipfs.explorer.flare.network` for Flare-hosted art and `ipfs.io`
 * for the rest. When it hands back something else (`ipfs://…`, `data:`, `http:`)
 * that is dropped rather than rewritten: the browser loads these directly, and
 * inventing a gateway URL for a CID the indexer could not resolve produces a tile
 * that 404s where a generated placeholder would have been honest.
 */
function httpsImageOrNull(value: unknown): string | null {
  const url = trimmedOrNull(value);
  return url && url.toLowerCase().startsWith('https://') ? url : null;
}

/**
 * Chain-provided text, whitespace intact.
 *
 * `trimmedOrNull`'s sibling, for the one case where the whitespace is the point.
 * Still returns `null` for a value that is *only* whitespace — that is a contract
 * with no name, not a name made of spaces.
 */
function rawTextOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}
