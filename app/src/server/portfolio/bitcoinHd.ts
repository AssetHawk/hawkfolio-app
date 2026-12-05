import { HDKey } from '@scure/bip32';
import { base58check, bech32, bech32m } from '@scure/base';
import { sha256 } from '@noble/hashes/sha2.js';
import { ripemd160 } from '@noble/hashes/legacy.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';

/**
 * Extended-public-key (xpub/ypub/zpub) address derivation for Bitcoin.
 *
 * ## Why this file exists
 *
 * Every other chain here has one address per wallet. Bitcoin does not: wallets
 * rotate a fresh receive address per payment and send change to a *different*
 * internal branch, so a single pasted address routinely holds a fraction of the
 * balance — or nothing at all, because the coins moved on to change addresses
 * the user never sees. That is the single biggest source of a wrong Bitcoin
 * number in this app, and pasting more addresses cannot fix it: the user does
 * not know what their own change addresses are.
 *
 * An extended public key does fix it. It is the parent of every address the
 * wallet will ever derive, on both branches, and it **cannot spend** — it holds
 * no private key material. So it is exactly the right credential for a
 * watch-only tracker, and the same reasoning that rejected WalletConnect here
 * applies in reverse: this grants strictly less power than a signing session.
 *
 * ## Everything in this file is pure
 *
 * No network, no database, no clock. Derivation is arithmetic with one right
 * answer, and the answers are published: every function here is pinned against
 * the official BIP44/49/84/86 test vectors in `bitcoinHd.test.ts`. That matters
 * more than usual, because a derivation bug does not throw — it silently
 * produces valid addresses belonging to *nobody*, and reports a real wallet as
 * empty. A test vector is the only thing that distinguishes "correct" from
 * "plausible" here. The network scan that consumes these addresses lives in
 * `chains.ts`, with the rest of the Esplora transport.
 *
 * ## The xpub is never transmitted
 *
 * Addresses are derived **locally** and only individual addresses are ever sent
 * to an explorer. This is deliberate: some explorers (Blockbook) accept an xpub
 * directly and do the scan server-side in one request, which would be faster and
 * far less code, but it would hand a third party the ability to enumerate every
 * address the wallet will ever use, forever. That trade is not worth one round
 * trip. Note the honest limit of this: an explorer still sees the derived
 * addresses arrive together from one IP, so it could correlate them — deriving
 * locally withholds the *future* of the wallet, not the present.
 */

/** base58check over double-SHA256 — Bitcoin's flavour, supplied by the caller. */
const b58 = base58check(sha256);

/** HASH160 = RIPEMD160(SHA256(x)), the hash behind every pay-to-key address. */
function hash160(bytes: Uint8Array): Uint8Array {
  return ripemd160(sha256(bytes));
}

/**
 * The address encodings a wallet can be using. Which one applies is decided by
 * the extended key's version bytes where possible, and probed on-chain where
 * not — see {@link candidateScriptTypes}.
 */
export type BitcoinScriptType = 'p2pkh' | 'p2sh-p2wpkh' | 'p2wpkh' | 'p2tr';

/**
 * SLIP-132 version bytes → the script type that prefix promises.
 *
 * `xpub` is the original BIP32 prefix and predates the whole convention, so it
 * promises nothing: BIP44 (legacy) and BIP86 (taproot) both use it, and some
 * wallets export native segwit under it too. Hence `null`, and hence the probe.
 */
const KEY_VERSIONS: Record<number, BitcoinScriptType | null> = {
  0x0488b21e: null, // xpub — ambiguous
  0x049d7cb2: 'p2sh-p2wpkh', // ypub — BIP49
  0x04b24746: 'p2wpkh', // zpub — BIP84
};

/** The version bytes @scure/bip32 accepts; ypub/zpub are re-stamped to this. */
const XPUB_VERSION = [0x04, 0x88, 0xb2, 0x1e];

/**
 * Script types to try for a key whose prefix does not say. The probe checks all
 * of them regardless of order — ordering only affects which is reported first.
 *
 * **`p2sh-p2wpkh` belongs here despite having its own `ypub` prefix.** Relying
 * on the prefix to rule it out is wrong in practice: Ledger Live stamps `xpub`
 * version bytes on *every* Bitcoin account it exports, including its "SegWit"
 * (BIP49, `3…`) and "Native SegWit" (BIP84, `bc1…`) ones. Leaving this type out
 * meant a Ledger BIP49 account read as an empty wallet — the derivation was
 * correct, the addresses simply were never generated. Any wallet that exports
 * SLIP-132 prefixes properly still short-circuits to a single type, so the only
 * cost of covering the sloppy exporters is one extra 20-address window on the
 * receive branch for keys that turn out not to be this type.
 */
const AMBIGUOUS_CANDIDATES: BitcoinScriptType[] = [
  'p2pkh',
  'p2sh-p2wpkh',
  'p2wpkh',
  'p2tr',
];

export interface ParsedExtendedKey {
  /** The account-level node. Children are derived from here, never re-parsed. */
  node: HDKey;
  /**
   * `null` when the prefix is `xpub` and the script type has to be discovered
   * on-chain. See {@link candidateScriptTypes}.
   */
  scriptType: BitcoinScriptType | null;
}

/**
 * Parses an extended **public** key, rejecting anything that is not one.
 *
 * Returns `null` rather than throwing, because this runs on user input and the
 * caller's job is to say "that isn't an xpub", not to surface a base58 error.
 *
 * A private key (`xprv`/`yprv`/`zprv`) is rejected here **by omission** — its
 * version bytes are absent from {@link KEY_VERSIONS}, so it can never be
 * re-stamped into something `@scure/bip32` would accept. That is load-bearing:
 * this app must never be able to store a spending key, and the safest way to
 * guarantee that is for the parser to have no branch that produces one.
 */
export function parseExtendedKey(input: string): ParsedExtendedKey | null {
  const trimmed = input.trim();
  // Cheap shape check first: base58check on arbitrary prose is wasted work, and
  // `decode` throws on bad input rather than returning null.
  if (!/^(xpub|ypub|zpub)[1-9A-HJ-NP-Za-km-z]{50,150}$/.test(trimmed)) return null;

  let raw: Uint8Array;
  try {
    raw = b58.decode(trimmed);
  } catch {
    return null;
  }
  // 4 version + 1 depth + 4 fingerprint + 4 index + 32 chain code + 33 key.
  if (raw.length !== 78) return null;

  const version = ((raw[0] << 24) | (raw[1] << 16) | (raw[2] << 8) | raw[3]) >>> 0;
  if (!(version in KEY_VERSIONS)) return null;

  // A public key must be a compressed point. An extended *private* key carries a
  // 0x00 pad byte here, so this also refuses one that somehow reached this far.
  if (raw[33 + 12] !== 0x02 && raw[33 + 12] !== 0x03) return null;

  const restamped = Uint8Array.from(raw);
  restamped.set(XPUB_VERSION, 0);

  try {
    const node = HDKey.fromExtendedKey(b58.encode(restamped));
    // Belt and braces: never proceed with a node that can sign.
    if (node.privateKey) return null;
    return { node, scriptType: KEY_VERSIONS[version] };
  } catch {
    return null;
  }
}

/** True when the input is a usable extended public key. */
export function isExtendedPublicKey(input: string): boolean {
  return parseExtendedKey(input) !== null;
}

/** Which script types a parsed key might be using — one if known, all four if not. */
export function candidateScriptTypes(parsed: ParsedExtendedKey): BitcoinScriptType[] {
  return parsed.scriptType ? [parsed.scriptType] : [...AMBIGUOUS_CANDIDATES];
}

/**
 * BIP341 tagged hash: SHA256(SHA256(tag) ‖ SHA256(tag) ‖ msg).
 *
 * The doubled tag hash is not a typo — it is what the spec prescribes, and it is
 * why taproot addresses cannot be produced by the same code path as every other
 * type.
 */
function taggedHash(tag: string, message: Uint8Array): Uint8Array {
  const tagHash = sha256(new TextEncoder().encode(tag));
  return sha256(Uint8Array.from([...tagHash, ...tagHash, ...message]));
}

/**
 * BIP86 key-path-only taproot output key.
 *
 * The internal key is the derived pubkey **as an x-only key**, which by
 * definition names the even-Y point — so the compressed key is re-stamped `0x02`
 * before the tweak. Skipping that step yields a valid-looking `bc1p…` address
 * for roughly half of all indices, which is precisely the kind of bug a test
 * vector catches and a code review does not.
 */
function taprootOutputKey(publicKey: Uint8Array): Uint8Array {
  const xOnly = publicKey.slice(1);
  const internal = secp256k1.Point.fromBytes(Uint8Array.from([0x02, ...xOnly]));
  const tweak = BigInt(`0x${Buffer.from(taggedHash('TapTweak', xOnly)).toString('hex')}`);
  const output = internal.add(secp256k1.Point.BASE.multiply(tweak));
  return output.toBytes(true).slice(1);
}

/** Encodes a derived public key as an address of the given type. */
export function encodeAddress(publicKey: Uint8Array, scriptType: BitcoinScriptType): string {
  switch (scriptType) {
    case 'p2pkh':
      return b58.encode(Uint8Array.from([0x00, ...hash160(publicKey)]));

    // BIP49 wraps the witness program in a P2SH: the hashed script is the
    // 22-byte `OP_0 <20-byte keyhash>`, not the key hash on its own.
    case 'p2sh-p2wpkh': {
      const witnessProgram = Uint8Array.from([0x00, 0x14, ...hash160(publicKey)]);
      return b58.encode(Uint8Array.from([0x05, ...hash160(witnessProgram)]));
    }

    // Witness v0 uses bech32; witness v1 uses bech32m. Using the wrong constant
    // produces an address every validator rejects.
    case 'p2wpkh':
      return bech32.encode('bc', [0, ...bech32.toWords(hash160(publicKey))]);

    case 'p2tr':
      return bech32m.encode('bc', [1, ...bech32m.toWords(taprootOutputKey(publicKey))]);
  }
}

/**
 * The two branches under an account node, per BIP44.
 *
 * Both must be scanned. Change addresses are where a spending wallet's balance
 * actually accumulates, so reading only branch 0 is the same bug as reading a
 * single address, just less obviously.
 */
export const RECEIVE_BRANCH = 0;
export const CHANGE_BRANCH = 1;

/**
 * Derives one address. `branch` is 0 (receive) or 1 (change), `index` its
 * position on that branch.
 *
 * The account node is passed in already parsed so a scan of hundreds of
 * addresses does not re-parse and re-validate the key hundreds of times.
 */
export function deriveAddress(
  parsed: ParsedExtendedKey,
  scriptType: BitcoinScriptType,
  branch: number,
  index: number,
): string {
  const child = parsed.node.deriveChild(branch).deriveChild(index);
  if (!child.publicKey) throw new Error('Derivation produced no public key');
  return encodeAddress(child.publicKey, scriptType);
}

/**
 * Derives a contiguous run of addresses on one branch — the unit a gap-limit
 * scan works in.
 */
export function deriveAddressRange(
  parsed: ParsedExtendedKey,
  scriptType: BitcoinScriptType,
  branch: number,
  start: number,
  count: number,
): string[] {
  // Derive the branch node once; `deriveChild` does an HMAC and a curve
  // addition per call, so hoisting it out of the loop is most of the cost.
  const branchNode = parsed.node.deriveChild(branch);
  const addresses: string[] = [];
  for (let index = start; index < start + count; index += 1) {
    const child = branchNode.deriveChild(index);
    if (!child.publicKey) throw new Error('Derivation produced no public key');
    addresses.push(encodeAddress(child.publicKey, scriptType));
  }
  return addresses;
}

/**
 * How many unused addresses in a row end a scan. Twenty is the BIP44 standard
 * and, more to the point, what wallets themselves use when restoring — so a
 * wallet that considers itself fully restored is fully read by the same number.
 */
export const GAP_LIMIT = 20;

/**
 * Hard ceiling on addresses examined per branch.
 *
 * The gap limit already bounds a normal scan: it only keeps going while
 * addresses show history. This exists for the pathological case — a key with
 * thousands of used addresses — where the honest response is to **fail** rather
 * than return a total that silently omits the tail. A number that is quietly too
 * low is worse than an error, because nothing about it looks wrong.
 */
export const MAX_ADDRESSES_PER_BRANCH = 1000;

/* ----------------------------------------------------------------- scan ---- */

/** One address's confirmed position. `null` means the explorer has no record. */
export interface AddressStats {
  /** Confirmed satoshis still unspent. */
  sats: number;
  /** Confirmed transactions ever. Zero means "never used" for gap counting. */
  txCount: number;
}

/**
 * Reads a window of addresses, in order.
 *
 * Injected rather than imported so the scan below is testable without a network:
 * gap-limit arithmetic, change-branch inclusion and script-type elimination are
 * all decisions with exact right answers, and pinning them to a live explorer
 * would make the tests slow, rate-limited and non-deterministic. The real
 * implementation (concurrency, host fallback, backoff) lives in `chains.ts`,
 * which owns Esplora transport.
 */
export type AddressWindowReader = (addresses: string[]) => Promise<(AddressStats | null)[]>;

export interface ExtendedKeyScan {
  /** Total confirmed satoshis across every branch and script type scanned. */
  sats: number;
  /** Addresses with confirmed history — 0 means the key has never been used. */
  usedAddresses: number;
  /**
   * Script types that turned out to be in use. Empty for an unused key. Useful
   * for diagnostics: it says *how* a wallet was read, not just what it holds.
   */
  scriptTypes: BitcoinScriptType[];
}

/** What one branch of one script type turned out to hold. */
interface BranchScan {
  sats: number;
  usedAddresses: number;
}

/**
 * Gap-limit scan of a single branch.
 *
 * Walks the branch in windows of {@link GAP_LIMIT}, stopping once that many
 * addresses in a row show no confirmed history. This is the same rule a wallet
 * applies when restoring from a seed, which is the point: a wallet that believes
 * it has fully restored itself is fully read by the identical criterion.
 */
async function scanBranch(
  parsed: ParsedExtendedKey,
  scriptType: BitcoinScriptType,
  branch: number,
  read: AddressWindowReader,
): Promise<BranchScan> {
  let sats = 0;
  let usedAddresses = 0;
  let consecutiveEmpty = 0;
  let index = 0;

  while (consecutiveEmpty < GAP_LIMIT) {
    if (index >= MAX_ADDRESSES_PER_BRANCH) {
      // Fail rather than return a total missing its tail. A silently low balance
      // looks entirely correct, so there is nothing for the user to notice.
      throw new Error(
        `This key has more than ${MAX_ADDRESSES_PER_BRANCH} used addresses on one branch, which is more than this app can scan. Add individual addresses instead.`,
      );
    }

    const stats = await read(deriveAddressRange(parsed, scriptType, branch, index, GAP_LIMIT));

    for (const entry of stats) {
      // No record is not "wrong key" — an explorer simply has nothing for an
      // address that never appeared on chain. Count it empty and let the gap
      // limit decide when to stop.
      if (entry) sats += entry.sats;

      if (entry && entry.txCount > 0) {
        usedAddresses += 1;
        consecutiveEmpty = 0;
      } else {
        consecutiveEmpty += 1;
      }
    }

    index += GAP_LIMIT;
  }

  return { sats, usedAddresses };
}

/**
 * Sums the confirmed balance an extended public key controls.
 *
 * Both branches are scanned per script type — receive *and* change. Reading only
 * the receive branch is the same bug as reading a single address, just harder to
 * spot: a wallet that has ever spent keeps much of its balance in change.
 *
 * For a `zpub`/`ypub` the script type is known from the prefix and exactly one is
 * scanned. A plain `xpub` names no type, so every plausible one is tried;
 * a type whose *receive* branch shows no history at all is dropped before its
 * change branch is ever requested, so ambiguity costs one extra window per
 * unused type rather than doubling the entire scan.
 */
export async function scanExtendedKey(
  key: string,
  read: AddressWindowReader,
): Promise<ExtendedKeyScan> {
  const parsed = parseExtendedKey(key);
  if (!parsed) throw new Error('That is not a valid Bitcoin extended public key');

  let sats = 0;
  let usedAddresses = 0;
  const scriptTypes: BitcoinScriptType[] = [];

  for (const scriptType of candidateScriptTypes(parsed)) {
    const receive = await scanBranch(parsed, scriptType, RECEIVE_BRANCH, read);

    // An untouched receive branch means the wallet was never this script type.
    // Change addresses are only ever fed by this wallet's own spends, so there
    // is nothing for them to hold if nothing was ever received.
    if (receive.usedAddresses === 0) continue;

    const change = await scanBranch(parsed, scriptType, CHANGE_BRANCH, read);
    sats += receive.sats + change.sats;
    usedAddresses += receive.usedAddresses + change.usedAddresses;
    scriptTypes.push(scriptType);
  }

  return { sats, usedAddresses, scriptTypes };
}
