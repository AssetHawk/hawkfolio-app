/**
 * Flare Smart Accounts — the Flare address an XRPL address already controls.
 *
 * Flare gives every XRPL account a corresponding `PersonalAccount` contract on
 * the Flare EVM chain, driven entirely by XRPL Payment transactions: no EVM
 * wallet, no FLR for gas. It is now a common way for XRP holders to mint FXRP
 * and deposit into Flare vaults, which means an XRPL address alone can be
 * holding Flare positions that neither the XRPL ledger nor any Flare wallet the
 * user has added would ever reveal.
 *
 * This module answers one question and nothing else: **which Flare address, if
 * any, does this XRPL address control?** Reading what that address holds is the
 * existing Flare readers' job — a smart account is an ordinary EVM address as
 * far as `balanceOf` is concerned, so there is no second parsing path here.
 *
 * Two things about `getPersonalAccount` shape this file:
 *
 * 1. It returns the **deterministic CREATE2 address whether or not the contract
 *    exists**. A non-zero answer therefore proves nothing about whether the user
 *    has ever used Flare. `eth_getCode` is the only discriminator, so every
 *    resolution pairs the two calls and reports `deployed` explicitly rather
 *    than letting callers assume.
 * 2. The argument is the XRPL address as a **string**, not bytes — the same
 *    base58 text the user sees in their wallet, encoded exactly as given. A
 *    case-folded or trimmed variant hashes to a different account.
 *
 * Watch-only, like everything else here: `eth_call` and `eth_getCode`.
 */

import { flareRpc, isValidXrpAddress, toChecksumEvmAddress } from './chains';

/**
 * `getPersonalAccount(string) -> address` on MasterAccountController.
 *
 * Written out rather than computed, as in `flare.ts`, and verified against
 * mainnet before being written down.
 */
const GET_PERSONAL_ACCOUNT = '0xd09318d4';

/** What one XRPL address controls on Flare. */
export interface FlareSmartAccount {
  /** The XRPL address that controls it, exactly as the user gave it. */
  xrplAddress: string;
  /**
   * The `PersonalAccount` address, checksummed. Deterministic, so it is the
   * same string before and after the account is first used — see `deployed`.
   */
  address: string;
  /**
   * Whether the contract actually exists on chain yet. False means the user has
   * never initiated a smart-account flow from this XRPL address: the address is
   * a prediction, and reading balances at it would be reading an empty account.
   */
  deployed: boolean;
}

/**
 * Cached because this runs on every Flare page load and the answer is stable:
 * the address never changes, and `deployed` only ever flips once, from false to
 * true. Ten minutes keeps a first deposit from taking long to appear without
 * asking the node the same pair of questions on every refresh.
 */
const TTL_MS = 10 * 60 * 1000;

/**
 * Failures expire in thirty seconds, not ten minutes.
 *
 * A node hiccup during one page load must not hide a real smart account — and
 * everything it holds — until well after the user has given up refreshing. The
 * asymmetry is deliberate: a cached answer is worth keeping, a cached *outage*
 * is not.
 */
const FAILURE_TTL_MS = 30 * 1000;

/**
 * A bound, because this map is process-wide and keyed by user-supplied
 * addresses: without one, every XRPL address any account ever adds stays
 * resident for the life of the process. Well past what a real user base needs
 * for the cache to do its job, and small enough to stay a rounding error.
 */
const MAX_ENTRIES = 500;

const cache = new Map<string, { value: FlareSmartAccount | null; at: number }>();

/** Drops expired entries, then the oldest, until the map is inside its bound. */
function evict() {
  const now = Date.now();
  for (const [key, entry] of cache) {
    const ttl = entry.value === null ? FAILURE_TTL_MS : TTL_MS;
    if (now - entry.at >= ttl) cache.delete(key);
  }
  // Map iterates in insertion order and entries are only ever inserted, so the
  // first key is the least recently written.
  while (cache.size >= MAX_ENTRIES) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    cache.delete(oldest.value);
  }
}

/**
 * ABI-encodes a single dynamic `string` argument: offset, length, then bytes.
 *
 * Exported for tests. Getting this wrong does not revert — a mis-padded string
 * hashes to some other XRPL address and the controller cheerfully derives the
 * account belonging to nobody, which is exactly the class of silent wrongness
 * this app is built to avoid.
 */
export function encodeStringArg(value: string): string {
  const bytes = Buffer.from(value, 'utf8');
  const padded = Math.ceil(bytes.length / 32) * 32;
  return [
    (32).toString(16).padStart(64, '0'),
    bytes.length.toString(16).padStart(64, '0'),
    bytes.toString('hex').padEnd(padded * 2, '0'),
  ].join('');
}

function isHexData(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('0x');
}

/**
 * The smart account one XRPL address controls, or null if the chain could not
 * be asked.
 *
 * `controller` is passed in rather than resolved here so that this module never
 * has to hardcode an address: `flare.ts` already resolves every Flare system
 * contract by registry name, and `MasterAccountController` is one of them.
 *
 * Null is reserved for *failure*. A perfectly healthy XRPL address that has
 * never touched Flare returns a record with `deployed: false`, because "no
 * account yet" is an answer and the UI has something quiet to say about it.
 */
export async function resolvePersonalAccount(
  controller: string,
  xrplAddress: string
): Promise<FlareSmartAccount | null> {
  /* Checked here rather than trusted from the store. A malformed address is not
     rejected by the controller — it derives an account for any string, so a
     typo would produce a real-looking address belonging to nobody. Cheaper than
     the RPC call it replaces, and it is the same validation `wallets.ts` runs
     before an XRPL address is accepted at all. */
  if (!isValidXrpAddress(xrplAddress)) return null;

  const key = `${controller.toLowerCase()}:${xrplAddress}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < (hit.value === null ? FAILURE_TTL_MS : TTL_MS)) {
    return hit.value;
  }

  let value: FlareSmartAccount | null = null;
  try {
    const raw = await flareRpc('eth_call', [
      { to: controller, data: `${GET_PERSONAL_ACCOUNT}${encodeStringArg(xrplAddress)}` },
      'latest',
    ]);
    if (!isHexData(raw) || raw.length < 66) {
      throw new Error('MasterAccountController returned no address');
    }
    const address = `0x${raw.slice(2).slice(24, 64)}`;

    // All zeroes would mean the controller declined to derive an account at all
    // — not something it does for a well-formed address, but reading balances at
    // the zero address would produce confident nonsense, so it stops here.
    if (/^0x0{40}$/.test(address)) throw new Error('MasterAccountController returned 0x0');

    const code = await flareRpc('eth_getCode', [address, 'latest']);

    value = {
      xrplAddress,
      address: toChecksumEvmAddress(address) ?? address,
      // A deployed personal account is a minimal proxy — a couple of hundred
      // bytes. Anything beyond bare `0x` means it exists; the length itself is
      // not checked, because pinning it would break on a proxy revision.
      deployed: isHexData(code) && code.length > 2,
    };
  } catch (error) {
    // Warned, not thrown: a node hiccup here must not take down the Flare page
    // for someone whose positions are all in ordinary wallets.
    console.warn(`[flareSmartAccount] ${xrplAddress} lookup failed: ${(error as Error).message}`);
  }

  evict();
  cache.set(key, { value, at: Date.now() });
  return value;
}

/**
 * Resolves several XRPL addresses at once, dropping the ones that failed.
 *
 * Deduplicated by resolved address as well as by input: two XRPL addresses
 * cannot map to the same personal account, but the guard costs nothing and the
 * alternative — the same balance counted twice — is the one failure this app
 * treats as unacceptable.
 */
export async function resolvePersonalAccounts(
  controller: string,
  xrplAddresses: string[]
): Promise<FlareSmartAccount[]> {
  const unique = [...new Set(xrplAddresses)];
  const resolved = await Promise.all(
    unique.map((address) => resolvePersonalAccount(controller, address))
  );

  const seen = new Set<string>();
  const accounts: FlareSmartAccount[] = [];
  for (const account of resolved) {
    if (!account) continue;
    const key = account.address.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    accounts.push(account);
  }
  return accounts;
}
