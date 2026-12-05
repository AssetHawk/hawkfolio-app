/**
 * Flare staking and FTSO delegation, read live off the C-Chain.
 *
 * This is separate from `chains.ts` because it answers a different question.
 * That file asks "what does this address hold"; this one asks "what is this
 * address *doing* with it" — wrapped, delegated, liquid-staked, bonded to a
 * validator, or sitting idle earning nothing. On Flare those are not the same
 * question, and the difference is most of the point of holding FLR at all.
 *
 * Two rules govern everything here, and both exist because this is a financial
 * screen:
 *
 * 1. **Contract addresses are resolved, never hardcoded.** `FlareContractRegistry`
 *    is the one address in this file, and it is the canonical registry Flare
 *    itself publishes — every other contract comes out of it by name. A guessed
 *    address that happens to be a real contract returns real-looking numbers for
 *    the wrong thing, which is worse than an error.
 * 2. **Nothing is estimated.** Where the chain cannot tell us something —
 *    notably claimable reward *amounts*, which live behind Merkle proofs — the
 *    field is null and the UI says so. See `readClaimState`.
 *
 * Watch-only, like the rest of the app: every call is `eth_call` or
 * `eth_getBalance`. Nothing here can sign.
 */

import { createHash } from 'node:crypto';

import { kineticNetUsd } from '@/shared/portfolio';
import type {
  FAssetPoolPosition,
  FlareDelegate,
  FlareStakingOverview,
  FlareStakingPosition,
  FxrpVaultPosition,
} from '@/shared/portfolio';
import {
  evmHexBody,
  flareRpc,
  hexToUnits,
  toChecksumEvmAddress,
  type WalletAsset,
} from './chains';
import { dbWallets } from './db';
import { EMPTY_FLARE_HISTORY, recordAndReadFlareHistory } from './flareHistory';
import { EMPTY_FLARE_POOLS, readFlarePools } from './flarePools';
import { resolvePersonalAccounts, type FlareSmartAccount } from './flareSmartAccount';
import { readKineticDefi } from './kinetic';
import type { Owner } from './owner';
import { fetchCryptoQuotes, cryptoQuoteKey } from './prices';

/* --------------------------------------------------------------- ABI bits --- */

/**
 * Function selectors, i.e. the first 4 bytes of keccak256 of the signature.
 *
 * Written out rather than computed so they are greppable and reviewable, and
 * every one of them was verified by calling it against mainnet before it was
 * written down — a selector that silently matches nothing just reverts, and a
 * selector that matches the *wrong* overload returns garbage that decodes fine.
 */
const SELECTOR = {
  /** `getAllContracts() -> (string[], address[])` on FlareContractRegistry. */
  getAllContracts: '0x18d3ce96',
  /** `balanceOf(address) -> uint256` — ERC-20, and WNat/PChainStakeMirror too. */
  balanceOf: '0x70a08231',
  /** `delegatesOf(address) -> (address[], uint256[], uint256 count, uint256 mode)`. */
  delegatesOf: '0x7de5b8ed',
  /** `getRewardEpochIdsWithClaimableRewards() -> (uint24 start, uint24 end)`. */
  claimableEpochWindow: '0xd8def818',
  /** `getNextClaimableRewardEpochId(address) -> uint256`. */
  nextClaimableEpoch: '0xd6ac4f72',
  /** `getCurrentRewardEpochId() -> uint24` on FlareSystemsManager. */
  currentEpochId: '0x70562697',
  /** `rewardEpochDurationSeconds() -> uint64` on FlareSystemsManager. */
  epochDuration: '0x85f3c9c9',
  /** `getPooledFlrByShares(uint256) -> uint256` on the sFLR contract. */
  pooledFlrByShares: '0x1e19e104',
  /** `stakesOf(address) -> (bytes20[] nodeIds, uint256[] amounts)` on the mirror. */
  stakesOf: '0x33b69c4c',
  /** `getStateOfRewards(address) -> (uint256 total, uint256 claimed)`. */
  genericRewardState: '0xf1367b7f',
  /** `getEpochsWithUnclaimedRewards(address) -> uint256[]` on FtsoRewardManager V1. */
  legacyUnclaimedEpochs: '0xb4a2043d',
  /** `asset() -> address` — ERC-4626, and Flare's TokenizedVault too. */
  asset: '0x38d52e0f',
  /** `convertToAssets(uint256 shares) -> uint256` — ERC-4626. */
  convertToAssets: '0x07a2d13a',
  /** `lpTokenAddress() -> address` — the receipt token a TokenizedVault mints. */
  lpTokenAddress: '0xf5ae497a',
  /** `previewRedemption(uint256 shares, bool instant) -> (uint256, uint256)`. */
  previewRedemption: '0xb4db4be8',
  /** `symbol() -> string`. */
  symbol: '0x95d89b41',
  /** `decimals() -> uint8`. */
  decimals: '0x313ce567',
  /** `collateralPool() -> address` on an FAsset CollateralPoolToken. */
  collateralPool: '0xff0eccf6',
  /** `poolToken() -> address` on a CollateralPool — closes the loop. */
  poolToken: '0xcbdf382c',
  /** `totalSupply() -> uint256`. */
  totalSupply: '0x18160ddd',
  /** `totalCollateral() -> uint256` — the pool's WNat, in wei. */
  totalCollateral: '0x4ac8eb5f',
  /** `transferableBalanceOf(address) -> uint256` on a pool token. */
  transferableBalanceOf: '0xc7d9f4d1',
  /** `fAssetFeesOf(address) -> uint256` — claimable minting fees, FAsset units. */
  fAssetFeesOf: '0xc1b0bbf8',
  /** `fAssetFeeDebtOf(address) -> int256` — fees owed, FAsset units. */
  fAssetFeeDebtOf: '0xcb209413',
  /** `exitCollateralRatioBIPS() -> uint256` on a CollateralPool. */
  exitCollateralRatio: '0x3cfc747d',
  /** `agentVault() -> address` — the agent this pool backs. */
  agentVault: '0x815ea9d6',
  /** `fAsset() -> address` — which FAsset the pool's fees are paid in. */
  fAsset: '0x7c7db1a5',
} as const;

/**
 * The one hardcoded address in this file, and the reason nothing else needs to
 * be. Flare publishes this registry at the same address on Flare, Songbird and
 * Coston, and every system contract is looked up through it by name — so a
 * contract that gets redeployed is followed automatically instead of silently
 * becoming a stale address returning stale numbers.
 */
const CONTRACT_REGISTRY = '0xaD67FE66660Fb8dFE9d6b1b4240d8650e30F6019';

/**
 * sFLR (Sceptre liquid staking) is **not** in the registry — it's a third-party
 * protocol, not a Flare system contract. Verified by calling `symbol()` on it,
 * which returns `sFLR`. That check is the whole justification for the address
 * being here at all; do not add a neighbour to this list without doing it.
 */
const SFLR_CONTRACT = '0x12e605bc104e93B45e1aD99F9e555f659051c2BB';

/** 18 for FLR and everything derived from it. */
const FLR_DECIMALS = 18;

/**
 * FXRP, the FAssets representation of XRP on Flare.
 *
 * Lowercase because every comparison against it is a lowercase string compare
 * against a decoded ABI word. It **is** in the contract registry as
 * `AssetManagerFXRP`'s underlying token, and it matches the address the user
 * supplied independently — two agreeing sources, which is why it's trusted.
 *
 * Six decimals, not eighteen. Verified by calling `decimals()`. Getting this
 * wrong scales every FXRP figure on the page by a trillion.
 */
const FXRP_CONTRACT = '0xad552a648c74d49e10027ab8a618a3ad4901c5be';
const FXRP_DECIMALS = 6;

/**
 * FXRP vaults whose share token cannot price itself.
 *
 * Upshift and Monarq both mint a LayerZero `BridgeableReceiptToken` — it has a
 * balance and nothing else: no `asset()`, no `convertToAssets()`, no rate. The
 * vault that mints it holds all of that. So the pairing has to be known, and
 * because it is *known* rather than derived, it is re-proved on chain before
 * either number reaches the page — see `verifyVault`. A vault that fails
 * verification is dropped, not guessed at.
 *
 * Plain ERC-4626 vaults do not belong here: they are detected generically, so
 * Firelight appears via `KNOWN_ERC4626` only to survive the explorer being
 * down, not because it needs naming.
 */
const RECEIPT_VAULTS = [
  {
    protocol: 'Upshift',
    vault: '0x373D7d201C8134D4a2f7b5c63560da217e3dEA28',
    receipt: '0xe533e447fd7720b2f8654da2b1953efa06b60bfa',
  },
  {
    protocol: 'Monarq',
    vault: '0x2439D4bb753A0f3777d4C9011AFacc475ba6B951',
    receipt: '0x36f236af59cb279bab884e464ef1bc23c7b1a115',
  },
] as const;

/**
 * ERC-4626 vaults checked directly, so the common case still works when the
 * explorer used for discovery is unreachable. Discovery would find these
 * anyway; this is belt and braces, not the mechanism.
 */
const KNOWN_ERC4626 = [
  { protocol: 'Firelight', vault: '0x4C18Ff3C89632c3Dd62E796c0aFA5c07c4c1B2b3' },
] as const;

/* ----------------------------------------------------------------- decode --- */

/** The i-th 32-byte word of an ABI-encoded return value, as hex without `0x`. */
function word(data: string, index: number): string {
  const body = data.startsWith('0x') ? data.slice(2) : data;
  return body.slice(index * 64, index * 64 + 64);
}

function wordAsNumber(data: string, index: number): number {
  const raw = word(data, index);
  return raw.length === 64 ? Number(BigInt(`0x${raw}`)) : 0;
}

/** Last 20 bytes of a word, as a lowercase `0x…` address. */
function wordAsAddress(data: string, index: number): string {
  return `0x${word(data, index).slice(24)}`;
}

function isHexData(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('0x') && value.length > 2;
}

/** Left-pads an address to a 32-byte ABI argument. */
function encodeAddressArg(address: string): string | null {
  const body = evmHexBody(address);
  return body === null ? null : body.padStart(64, '0');
}

/** Base58 as Bitcoin and Avalanche use it — no 0, O, I or l. */
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/**
 * A 20-byte node id as `NodeID-…`.
 *
 * The mirror stores node ids as raw `bytes20`, but every place a user would go
 * to check one — Flarescan, flaremetrics, the Flare Portal — shows the base58check
 * form. Printing the hex would mean the number on this page can't be matched
 * against the number anywhere else, so it's encoded here: base58 of the 20 bytes
 * plus the last 4 bytes of their SHA-256, which is Avalanche's checksum scheme.
 */
function encodeNodeId(bytes: Buffer): string {
  const checksum = createHash('sha256').update(bytes).digest().subarray(-4);
  const full = Buffer.concat([bytes, checksum]);

  let n = BigInt(`0x${full.toString('hex')}`);
  let out = '';
  while (n > 0n) {
    out = BASE58[Number(n % 58n)] + out;
    n /= 58n;
  }
  // Leading zero bytes carry no value in the bigint, but they are part of the
  // identifier, and base58 encodes each as '1'.
  for (const byte of full) {
    if (byte !== 0) break;
    out = `1${out}`;
  }
  return `NodeID-${out}`;
}

/** `stakesOf` → one entry per node this address has bonded FLR to. */
function decodeStakesOf(data: string): { nodeId: string; amount: number }[] {
  const nodesAt = wordAsNumber(data, 0) / 32;
  const amountsAt = wordAsNumber(data, 1) / 32;
  const count = wordAsNumber(data, nodesAt);

  const stakes: { nodeId: string; amount: number }[] = [];
  for (let i = 0; i < count; i++) {
    // bytes20 is left-aligned in its word, unlike an address.
    const raw = word(data, nodesAt + 1 + i).slice(0, 40);
    stakes.push({
      nodeId: encodeNodeId(Buffer.from(raw, 'hex')),
      amount: hexToUnits(`0x${word(data, amountsAt + 1 + i)}`, FLR_DECIMALS),
    });
  }
  return stakes;
}

async function call(to: string, data: string): Promise<string | null> {
  const result = await flareRpc('eth_call', [{ to, data }, 'latest']);
  return isHexData(result) ? result : null;
}

/** `eth_call` that yields null instead of throwing, for non-essential reads. */
async function tryCall(
  to: string,
  data: string,
  label: string,
  /**
   * Suppress the warning. Only for calls where a revert is the *expected*
   * answer — probing a random ERC-20 for `asset()` to find out whether it is a
   * vault reverts thirty times for every hit, and logging that is noise that
   * would bury a real failure.
   */
  quiet = false
): Promise<string | null> {
  try {
    return await call(to, data);
  } catch (error) {
    if (!quiet) console.warn(`[flare] ${label} failed: ${(error as Error).message}`);
    return null;
  }
}

/* --------------------------------------------------------------- registry --- */

interface Cached<T> {
  value: T;
  at: number;
}

/**
 * Registry contents change only when Flare redeploys a system contract, which
 * is rare and announced. Six hours keeps us current without asking the node the
 * same question on every page load.
 */
const REGISTRY_TTL_MS = 6 * 60 * 60 * 1000;
let registryCache: Cached<Map<string, string>> | null = null;

/**
 * Every Flare system contract, by registry name.
 *
 * One `eth_call` returning two parallel arrays — 67 entries today. Decoding it
 * by hand is a little tedious, but it removes every other hardcoded address in
 * this file, which is the trade worth making.
 */
async function resolveContracts(): Promise<Map<string, string>> {
  if (registryCache && Date.now() - registryCache.at < REGISTRY_TTL_MS) {
    return registryCache.value;
  }

  const data = await call(CONTRACT_REGISTRY, SELECTOR.getAllContracts);
  if (!data) throw new Error('Flare contract registry returned nothing');

  // `(string[], address[])`: two head words holding byte offsets to each array.
  const namesAt = wordAsNumber(data, 0) / 32;
  const addressesAt = wordAsNumber(data, 1) / 32;
  const nameCount = wordAsNumber(data, namesAt);
  const addressCount = wordAsNumber(data, addressesAt);

  // The registry's own invariant. If it ever breaks, every name below would be
  // paired with the wrong address — fail loudly rather than resolve nonsense.
  if (nameCount !== addressCount) {
    throw new Error('Flare registry returned mismatched names and addresses');
  }

  const contracts = new Map<string, string>();
  for (let i = 0; i < nameCount; i++) {
    // Each string is itself a pointer, relative to the start of the array body.
    const stringAt = namesAt + 1 + wordAsNumber(data, namesAt + 1 + i) / 32;
    const length = wordAsNumber(data, stringAt);
    const hex = (data.startsWith('0x') ? data.slice(2) : data).slice(
      (stringAt + 1) * 64,
      (stringAt + 1) * 64 + length * 2
    );
    const name = Buffer.from(hex, 'hex').toString('utf8');
    contracts.set(name, wordAsAddress(data, addressesAt + 1 + i));
  }

  registryCache = { value: contracts, at: Date.now() };
  return contracts;
}

function requireContract(contracts: Map<string, string>, name: string): string {
  const address = contracts.get(name);
  if (!address) throw new Error(`Flare registry has no contract named ${name}`);
  return address;
}

/* ------------------------------------------------------- provider lookup --- */

interface ProviderInfo {
  name: string;
  logoUrl: string | null;
  feePct: number | null;
  observedAnnualPct: number | null;
  rateEpochId: number | null;
}

/**
 * The FTSO provider directory, keyed by delegation address.
 *
 * `delegatesOf` returns addresses and nothing else, so without this a
 * delegation renders as a 42-character hex string that tells the user nothing.
 * Flare's own Systems Explorer publishes the directory keylessly, and it is the
 * authoritative source — the same data the Flare Portal shows.
 *
 * Note the `/backend-url/` path segment: the bare `/api/v0/...` path 404s into
 * the explorer's Next.js shell, which returns HTML with a 404 rather than JSON.
 */
const PROVIDER_DIRECTORY_URL =
  'https://flare-systems-explorer.flare.network/backend-url/api/v0/entity?limit=300';

const PROVIDER_TTL_MS = 30 * 60 * 1000;
let providerCache: Cached<Map<string, ProviderInfo>> | null = null;

/**
 * Converts one reward epoch's observed rate into an annual figure.
 *
 * Deliberately compounded rather than multiplied: rewards on a delegation
 * accrue to the delegated balance, so simple multiplication would understate a
 * high rate and overstate nothing. The epoch length is read from chain rather
 * than assumed, because "3.5 days" is a governance parameter, not a law.
 */
function annualise(ratePerEpoch: number, epochSeconds: number): number | null {
  if (!Number.isFinite(ratePerEpoch) || ratePerEpoch <= 0 || epochSeconds <= 0) return null;
  const epochsPerYear = (365.25 * 24 * 60 * 60) / epochSeconds;
  const annual = (Math.pow(1 + ratePerEpoch, epochsPerYear) - 1) * 100;
  // A single bad epoch datum should not print "4,000% APY" on a portfolio page.
  return Number.isFinite(annual) && annual < 1000 ? annual : null;
}

async function loadProviders(epochSeconds: number): Promise<Map<string, ProviderInfo>> {
  if (providerCache && Date.now() - providerCache.at < PROVIDER_TTL_MS) {
    return providerCache.value;
  }

  const directory = new Map<string, ProviderInfo>();
  try {
    const res = await fetch(PROVIDER_DIRECTORY_URL, {
      headers: { accept: 'application/json', 'user-agent': 'Hawkfolio/1.0' },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) throw new Error(`provider directory responded ${res.status}`);

    const body: any = await res.json();
    for (const entity of Array.isArray(body?.results) ? body.results : []) {
      const policy = entity?.denormalizedsigningpolicy ?? entity?.denormalizedentity;
      const address = typeof policy?.delegation_address === 'string'
        ? policy.delegation_address.toLowerCase()
        : null;
      const name = typeof entity?.display_name === 'string' ? entity.display_name.trim() : '';
      if (!address || !name) continue;

      const feeBips = Number(entity?.denormalizedsigningpolicy?.delegation_fee_bips);
      const rate = Number(entity?.entityrewardslatest?.reward_rate_wnat);
      const rateEpoch = Number(entity?.entityrewardslatest?.reward_epoch);

      directory.set(address, {
        name,
        logoUrl: typeof entity?.logo_url === 'string' ? entity.logo_url : null,
        feePct: Number.isFinite(feeBips) ? feeBips / 100 : null,
        observedAnnualPct: Number.isFinite(rate) ? annualise(rate, epochSeconds) : null,
        rateEpochId: Number.isFinite(rateEpoch) ? rateEpoch : null,
      });
    }
  } catch (error) {
    // A nameless delegation is still a correct delegation. Losing the directory
    // must not lose the position — the address is what the chain actually said.
    console.warn(`[flare] provider directory failed: ${(error as Error).message}`);
  }

  providerCache = { value: directory, at: Date.now() };
  return directory;
}

/* ------------------------------------------------------------ FXRP vaults --- */

/** An ABI-encoded `string` return value. */
function decodeAbiString(data: string | null): string | null {
  if (!data || data.length < 130) return null;
  const body = data.slice(2);
  const length = Number(BigInt(`0x${body.slice(64, 128)}`));
  if (!Number.isFinite(length) || length === 0 || length > 128) return null;
  return Buffer.from(body.slice(128, 128 + length * 2), 'hex').toString('utf8').trim() || null;
}

/** A vault proven to be denominated in FXRP, plus what its share token is. */
interface VaultSpec {
  protocol: string;
  vault: string;
  /** Lowercase share-token address — what the wallet actually holds. */
  receipt: string;
  kind: 'erc4626' | 'tokenizedVault';
  symbol: string;
  shareDecimals: number;
  discovered: boolean;
}

/**
 * Vault shapes are immutable — a contract does not stop being an FXRP vault —
 * so verification results are cached for the process lifetime rather than
 * re-proved on every page load. A day is a compromise: long enough that the
 * steady state costs nothing, short enough that a proxy upgrade is picked up.
 */
const VAULT_TTL_MS = 24 * 60 * 60 * 1000;
const vaultCache = new Map<string, Cached<VaultSpec | null>>();

/**
 * Proves a vault is what we think it is, before any number from it is shown.
 *
 * Three things must hold, and all three are read from the chain:
 *  - `asset()` on the vault returns FXRP — otherwise it prices something else
 *    entirely and its `convertToAssets` would be a number in the wrong unit;
 *  - for a receipt-token vault, `lpTokenAddress()` returns the exact token the
 *    wallet holds, which closes the loop in the other direction;
 *  - the share token answers `symbol()` and `decimals()`.
 *
 * Any failure returns null and the position is omitted. Showing a position we
 * could not verify would be worse than showing none: the user would reconcile
 * it against their real balance and find a number nobody can explain.
 */
async function verifyVault(
  protocol: string,
  vault: string,
  receiptHint: string | null,
  discovered: boolean
): Promise<VaultSpec | null> {
  const key = (receiptHint ?? vault).toLowerCase();
  const cached = vaultCache.get(key);
  if (cached && Date.now() - cached.at < VAULT_TTL_MS) return cached.value;

  let spec: VaultSpec | null = null;
  try {
    // Quiet only while discovering: a revert there means "ordinary token", not
    // a fault. On a named vault from the built-in list, a revert is news.
    const assetRaw = await tryCall(vault, SELECTOR.asset, `${protocol} asset()`, discovered);
    if (assetRaw && wordAsAddress(assetRaw, 0) === FXRP_CONTRACT) {
      let receipt = vault.toLowerCase();
      let kind: VaultSpec['kind'] = 'erc4626';

      if (receiptHint) {
        const lpRaw = await tryCall(vault, SELECTOR.lpTokenAddress, `${protocol} lpToken`);
        // Only accept the pairing the chain itself confirms.
        if (lpRaw && wordAsAddress(lpRaw, 0) === receiptHint.toLowerCase()) {
          receipt = receiptHint.toLowerCase();
          kind = 'tokenizedVault';
        } else {
          throw new Error('lpTokenAddress did not match the expected receipt token');
        }
      }

      const [symbolRaw, decimalsRaw] = await Promise.all([
        tryCall(receipt, SELECTOR.symbol, `${protocol} symbol`),
        tryCall(receipt, SELECTOR.decimals, `${protocol} decimals`),
      ]);
      const symbol = decodeAbiString(symbolRaw);
      const shareDecimals = decimalsRaw ? Number(BigInt(decimalsRaw)) : FXRP_DECIMALS;

      if (symbol && shareDecimals >= 0 && shareDecimals <= 36) {
        spec = { protocol, vault, receipt, kind, symbol, shareDecimals, discovered };
      }
    }
  } catch (error) {
    console.warn(`[flare] vault ${protocol} failed verification: ${(error as Error).message}`);
  }

  vaultCache.set(key, { value: spec, at: Date.now() });
  return spec;
}

/**
 * Token contracts an address holds, from Flare's own block explorer.
 *
 * This exists so a vault that launches next month shows up without a code
 * change — the spec asked for "Firelight, Monarq, Clearstar, Upshift, etc." and
 * the `etc.` is the part a hardcoded list can never satisfy. The RPC cannot
 * answer "which tokens does this address hold": `eth_getLogs` on the public
 * node is capped at a 30-block range, so scanning transfer history is not an
 * option, and the explorer is.
 *
 * Purely additive. If it fails, the verified vaults above are still read
 * directly from chain and the page is merely less clairvoyant.
 */
const DISCOVERY_TTL_MS = 10 * 60 * 1000;
const discoveryCache = new Map<string, Cached<string[]>>();

async function discoverTokens(address: string): Promise<string[]> {
  const key = address.toLowerCase();
  const cached = discoveryCache.get(key);
  if (cached && Date.now() - cached.at < DISCOVERY_TTL_MS) return cached.value;

  let tokens: string[] = [];
  try {
    const res = await fetch(
      `https://flare-explorer.flare.network/api/v2/addresses/${address}/token-balances`,
      { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(12_000) }
    );
    if (!res.ok) throw new Error(`explorer responded ${res.status}`);

    const body: any = await res.json();
    tokens = (Array.isArray(body) ? body : [])
      .filter((entry) => entry?.token?.type === 'ERC-20' && BigInt(entry?.value ?? 0) > 0n)
      .map((entry) => String(entry.token.address_hash).toLowerCase());
  } catch (error) {
    console.warn(`[flare] token discovery failed for ${address}: ${(error as Error).message}`);
  }

  discoveryCache.set(key, { value: tokens, at: Date.now() });
  return tokens;
}

/** Every FXRP vault this address might be in — verified list plus discovery. */
async function candidateVaults(address: string): Promise<VaultSpec[]> {
  const known = await Promise.all([
    ...RECEIPT_VAULTS.map((v) => verifyVault(v.protocol, v.vault, v.receipt, false)),
    ...KNOWN_ERC4626.map((v) => verifyVault(v.protocol, v.vault, null, false)),
  ]);

  const specs = known.filter((spec): spec is VaultSpec => spec !== null);
  const seen = new Set(specs.map((spec) => spec.receipt));

  // Anything else the address holds that turns out to be an FXRP vault. The
  // protocol name is unknown, so the token's own symbol stands in for it.
  const held = await discoverTokens(address);
  const extra = await Promise.all(
    held
      .filter((token) => token !== FXRP_CONTRACT && !seen.has(token))
      .map((token) => verifyVault(token, token, null, true))
  );

  for (const spec of extra) {
    if (spec) specs.push({ ...spec, protocol: spec.symbol });
  }
  return specs;
}

/** Share balances and what they redeem for, for one address. */
async function readFxrpVaults(arg: string, specs: VaultSpec[]): Promise<FxrpVaultPosition[]> {
  const balances = await Promise.all(
    specs.map((spec) => tryCall(spec.receipt, `${SELECTOR.balanceOf}${arg}`, `${spec.symbol} balance`))
  );

  const positions: FxrpVaultPosition[] = [];
  await Promise.all(
    specs.map(async (spec, i) => {
      const raw = balances[i];
      if (!raw) return;
      const shares = hexToUnits(raw, spec.shareDecimals);
      if (shares <= 0) return;

      const sharesHex = BigInt(raw).toString(16).padStart(64, '0');
      // Ask the vault what these exact shares are worth rather than multiplying
      // by a rate here — the vault's own rounding is the one that pays out.
      const quote =
        spec.kind === 'erc4626'
          ? await tryCall(spec.vault, `${SELECTOR.convertToAssets}${sharesHex}`, `${spec.symbol} convert`)
          : await tryCall(
              spec.vault,
              // previewRedemption(shares, instant=false): the non-instant quote,
              // so no instant-exit fee is baked into a figure labelled "held".
              `${SELECTOR.previewRedemption}${sharesHex}${'0'.repeat(64)}`,
              `${spec.symbol} preview`
            );
      if (!quote) return;

      const fxrp = hexToUnits(`0x${word(quote, 0)}`, FXRP_DECIMALS);
      if (!Number.isFinite(fxrp) || fxrp <= 0) return;

      positions.push({
        token: toChecksumEvmAddress(spec.receipt) ?? spec.receipt,
        vault: toChecksumEvmAddress(spec.vault) ?? spec.vault,
        protocol: spec.protocol,
        symbol: spec.symbol,
        shares,
        fxrp,
        rate: fxrp / shares,
        kind: spec.kind,
        discovered: spec.discovered,
      });
    })
  );

  // Biggest position first, so the card reads top-down by what matters.
  return positions.sort((a, b) => b.fxrp - a.fxrp);
}

/* ------------------------------------------------ FAsset collateral pools --- */

/** A contract proven to be an FAsset agent's collateral pool token. */
interface PoolSpec {
  /** Lowercase pool-token (FCPT) address — what the wallet holds. */
  token: string;
  /** Lowercase CollateralPool address — holds the FLR, pays the fees. */
  pool: string;
  /** Lowercase agent vault address — the agent's identity on chain. */
  agentVault: string;
  /** e.g. `FCPT-XRP-BIFROST`. */
  symbol: string;
  /** Pool tokens are 18dp, but this is read rather than assumed. */
  tokenDecimals: number;
  /** `FXRP` today. Read from the pool's own `fAsset()`. */
  feeSymbol: string;
  /**
   * Decimals of the FAsset, **not** of the pool token. The two differ — 6 vs 18
   * for FXRP — and every fee figure below is in these units. Getting this wrong
   * does not throw; it silently reports a real position as dust.
   */
  feeDecimals: number;
}

const POOL_TTL_MS = 24 * 60 * 60 * 1000;
const poolCache = new Map<string, Cached<PoolSpec | null>>();

/**
 * Proves a held token is an FAsset collateral pool token, entirely generically.
 *
 * There is no address list here and deliberately so: agents come and go, and
 * new FAssets (FBTC, FDOGE) will mint pool tokens of exactly this shape. The
 * proof is a two-way handshake — the token names a `collateralPool()`, and that
 * pool must name this exact token back as its `poolToken()`. A contract that
 * merely happens to answer one of those cannot fake both.
 *
 * Ordinary ERC-20s revert on the first call, which is the common case during
 * discovery, hence `quiet`.
 */
async function verifyPool(token: string): Promise<PoolSpec | null> {
  const key = token.toLowerCase();
  const cached = poolCache.get(key);
  if (cached && Date.now() - cached.at < POOL_TTL_MS) return cached.value;

  let spec: PoolSpec | null = null;
  try {
    const poolRaw = await tryCall(token, SELECTOR.collateralPool, `${token} collateralPool`, true);
    if (poolRaw) {
      const pool = wordAsAddress(poolRaw, 0);
      const backRaw = await tryCall(pool, SELECTOR.poolToken, `${token} poolToken`, true);

      // The handshake. Without it, any contract exposing a `collateralPool()`
      // view would be read as a position in whatever that pool happens to hold.
      if (backRaw && wordAsAddress(backRaw, 0) === key) {
        const [symbolRaw, decimalsRaw, agentRaw, fassetRaw] = await Promise.all([
          tryCall(token, SELECTOR.symbol, `${token} symbol`),
          tryCall(token, SELECTOR.decimals, `${token} decimals`),
          tryCall(pool, SELECTOR.agentVault, `${token} agentVault`),
          tryCall(pool, SELECTOR.fAsset, `${token} fAsset`),
        ]);

        const symbol = decodeAbiString(symbolRaw);
        const fasset = fassetRaw ? wordAsAddress(fassetRaw, 0) : null;

        if (symbol && fasset) {
          const [feeSymbolRaw, feeDecimalsRaw] = await Promise.all([
            tryCall(fasset, SELECTOR.symbol, `${symbol} fee symbol`),
            tryCall(fasset, SELECTOR.decimals, `${symbol} fee decimals`),
          ]);

          spec = {
            token: key,
            pool,
            agentVault: agentRaw ? wordAsAddress(agentRaw, 0) : pool,
            symbol,
            tokenDecimals: decimalsRaw ? Number(BigInt(decimalsRaw)) : FLR_DECIMALS,
            feeSymbol: decodeAbiString(feeSymbolRaw) ?? 'FAsset',
            feeDecimals: feeDecimalsRaw ? Number(BigInt(feeDecimalsRaw)) : FXRP_DECIMALS,
          };
        }
      }
    }
  } catch (error) {
    console.warn(`[flare] pool ${token} failed verification: ${(error as Error).message}`);
  }

  poolCache.set(key, { value: spec, at: Date.now() });
  return spec;
}

/** Every FAsset collateral pool this address holds a token for. */
async function candidatePools(address: string): Promise<PoolSpec[]> {
  const held = await discoverTokens(address);
  const specs = await Promise.all(
    held.filter((token) => token !== FXRP_CONTRACT).map((token) => verifyPool(token))
  );
  return specs.filter((spec): spec is PoolSpec => spec !== null);
}

/**
 * Pulls out the agent's own name — `FCPT-XRP-BIFROST` becomes `BIFROST`.
 *
 * Falls back to the whole symbol rather than guessing when the convention does
 * not hold: an agent that names itself differently should read oddly, not
 * wrongly.
 */
function agentNameFromSymbol(symbol: string): string {
  const parts = symbol.split('-');
  return parts.length >= 3 ? parts.slice(2).join('-') : symbol;
}

/** Pool token balances, what they are worth in FLR, and fees owed and owing. */
async function readFassetPools(arg: string, specs: PoolSpec[]): Promise<FAssetPoolPosition[]> {
  const positions: FAssetPoolPosition[] = [];

  await Promise.all(
    specs.map(async (spec) => {
      const balanceRaw = await tryCall(
        spec.token,
        `${SELECTOR.balanceOf}${arg}`,
        `${spec.symbol} balance`
      );
      if (!balanceRaw) return;

      const balance = BigInt(balanceRaw);
      if (balance <= 0n) return;

      const [transferableRaw, supplyRaw, collateralRaw, feesRaw, debtRaw, exitCrRaw] =
        await Promise.all([
          tryCall(spec.token, `${SELECTOR.transferableBalanceOf}${arg}`, `${spec.symbol} transferable`),
          tryCall(spec.token, SELECTOR.totalSupply, `${spec.symbol} supply`),
          tryCall(spec.pool, SELECTOR.totalCollateral, `${spec.symbol} collateral`),
          tryCall(spec.pool, `${SELECTOR.fAssetFeesOf}${arg}`, `${spec.symbol} fees`),
          tryCall(spec.pool, `${SELECTOR.fAssetFeeDebtOf}${arg}`, `${spec.symbol} fee debt`),
          tryCall(spec.pool, SELECTOR.exitCollateralRatio, `${spec.symbol} exit CR`),
        ]);

      const supply = supplyRaw ? BigInt(supplyRaw) : 0n;
      const collateral = collateralRaw ? BigInt(collateralRaw) : 0n;

      // Pool tokens are not 1:1 with FLR, and the gap only widens — the pool
      // accrues collateral while supply stays put. Done in BigInt because the
      // numerator is two 18-decimal wei figures multiplied together, which
      // overflows a double long before it is scaled back down.
      const flr =
        supply > 0n
          ? hexToUnits(`0x${((balance * collateral) / supply).toString(16)}`, FLR_DECIMALS)
          : 0;

      const tokens = hexToUnits(balanceRaw, spec.tokenDecimals);
      const exitCrBips = exitCrRaw ? Number(BigInt(exitCrRaw)) : null;

      // `fAssetFeeDebtOf` is an int256. Read unsigned, a small negative debt —
      // which is what a slight overpayment looks like — would print as roughly
      // 1.16e71 FXRP. Sign-extend, then floor at zero: "you owe nothing".
      const debt = debtRaw ? BigInt.asIntN(256, BigInt(debtRaw)) : 0n;

      positions.push({
        token: toChecksumEvmAddress(spec.token) ?? spec.token,
        pool: toChecksumEvmAddress(spec.pool) ?? spec.pool,
        agentVault: toChecksumEvmAddress(spec.agentVault) ?? spec.agentVault,
        symbol: spec.symbol,
        agent: agentNameFromSymbol(spec.symbol),
        tokens,
        flr,
        sharePct: supply > 0n ? (tokens / hexToUnits(`0x${supply.toString(16)}`, spec.tokenDecimals)) * 100 : 0,
        transferable: transferableRaw ? hexToUnits(transferableRaw, spec.tokenDecimals) : tokens,
        // Both of these are denominated in the FAsset, not the pool token.
        feeDebt: debt > 0n ? hexToUnits(`0x${debt.toString(16)}`, spec.feeDecimals) : 0,
        feesEarned: feesRaw ? hexToUnits(feesRaw, spec.feeDecimals) : 0,
        feeAsset: spec.feeSymbol,
        exitCrPct: exitCrBips !== null && exitCrBips > 0 ? exitCrBips / 100 : null,
      });
    })
  );

  return positions.sort((a, b) => b.flr - a.flr);
}

/* ------------------------------------------------------------ chain reads --- */

/** Decoded `WNat.delegatesOf` — addresses paired with bips or explicit amounts. */
interface DelegationState {
  entries: { address: string; value: number }[];
  mode: 'none' | 'percentage' | 'amount';
}

function decodeDelegatesOf(data: string): DelegationState {
  const addressesAt = wordAsNumber(data, 0) / 32;
  const valuesAt = wordAsNumber(data, 1) / 32;
  const rawMode = wordAsNumber(data, 3);

  const count = wordAsNumber(data, addressesAt);
  const entries: { address: string; value: number }[] = [];
  for (let i = 0; i < count; i++) {
    entries.push({
      address: wordAsAddress(data, addressesAt + 1 + i),
      value: wordAsNumber(data, valuesAt + 1 + i),
    });
  }

  // 0 NOTSET, 1 PERCENTAGE, 2 AMOUNT. In percentage mode the values are bips of
  // vote power; in amount mode they are wei. Conflating the two would render a
  // 5,000 wei delegation as 50% of the wallet, so the mode travels with them.
  const mode = rawMode === 1 ? 'percentage' : rawMode === 2 ? 'amount' : 'none';
  return { entries, mode };
}

/**
 * How many finished reward epochs this address has not claimed.
 *
 * A count, not an amount, and that is not a shortcut — it is the honest limit
 * of what the chain will say. Flare V2 reward claiming is Merkle-proof based:
 * per-epoch amounts live in off-chain reward data and the contract only learns
 * one once a claim is initialised with its proof, so `getStateOfRewards` is
 * empty for an address that hasn't started claiming. What *is* exact is the
 * arithmetic below: the contract publishes the claimable window, and
 * `getNextClaimableRewardEpochId` says where this address has got to.
 */
function unclaimedEpochCount(
  window: { first: number; last: number } | null,
  nextClaimable: number | null
): number {
  if (!window || nextClaimable === null) return 0;
  const from = Math.max(nextClaimable, window.first);
  return Math.max(0, window.last - from + 1);
}

async function readPosition(
  wallet: { walletId: string; label: string; address: string; viaXrplAddress?: string },
  contracts: Map<string, string>,
  providers: Map<string, ProviderInfo>,
  claimWindow: { first: number; last: number } | null,
  sflrRate: number | null
): Promise<FlareStakingPosition> {
  const base: FlareStakingPosition = {
    ...wallet,
    flr: 0,
    wflr: 0,
    rflr: 0,
    sflr: 0,
    sflrAsFlr: null,
    pChainStake: 0,
    validatorStakes: [],
    stakingRewardsTotal: 0,
    stakingRewardsUnclaimed: 0,
    legacyUnclaimedEpochs: 0,
    fxrp: 0,
    fxrpVaults: [],
    fassetPools: [],
    delegates: [],
    delegatedPct: null,
    delegationMode: 'none',
    unclaimedEpochs: 0,
    oldestClaimableEpoch: claimWindow?.first ?? null,
    error: null,
  };

  const arg = encodeAddressArg(wallet.address);
  if (!arg) return { ...base, error: 'Not a valid Flare address' };

  const wnat = requireContract(contracts, 'WNat');
  const rnat = requireContract(contracts, 'RNat');
  const stakeMirror = requireContract(contracts, 'PChainStakeMirror');
  const rewardManager = requireContract(contracts, 'RewardManager');
  const validatorRewards = requireContract(contracts, 'ValidatorRewardManager');
  const legacyFtsoRewards = requireContract(contracts, 'FtsoRewardManager');

  const balanceOf = `${SELECTOR.balanceOf}${arg}`;

  try {
    // Parallel, and every optional read is individually catchable: an address
    // that has never touched RNat should still show its delegation.
    const [
      nativeWei,
      wflrRaw,
      rflrRaw,
      sflrRaw,
      stakeRaw,
      stakesRaw,
      delegationRaw,
      nextClaimRaw,
      validatorRewardRaw,
      legacyEpochsRaw,
      fxrpRaw,
      vaultSpecs,
      poolSpecs,
    ] = await Promise.all([
      flareRpc('eth_getBalance', [`0x${evmHexBody(wallet.address)}`, 'latest']),
      call(wnat, balanceOf),
      tryCall(rnat, balanceOf, 'RNat balanceOf'),
      tryCall(SFLR_CONTRACT, balanceOf, 'sFLR balanceOf'),
      tryCall(stakeMirror, balanceOf, 'PChainStakeMirror balanceOf'),
      tryCall(stakeMirror, `${SELECTOR.stakesOf}${arg}`, 'PChainStakeMirror stakesOf'),
      call(wnat, `${SELECTOR.delegatesOf}${arg}`),
      tryCall(rewardManager, `${SELECTOR.nextClaimableEpoch}${arg}`, 'next claimable epoch'),
      tryCall(
        validatorRewards,
        `${SELECTOR.genericRewardState}${arg}`,
        'validator reward state'
      ),
      tryCall(
        legacyFtsoRewards,
        `${SELECTOR.legacyUnclaimedEpochs}${arg}`,
        'legacy unclaimed epochs'
      ),
      tryCall(FXRP_CONTRACT, balanceOf, 'FXRP balanceOf'),
      candidateVaults(wallet.address),
      candidatePools(wallet.address),
    ]);

    const wflr = hexToUnits(wflrRaw, FLR_DECIMALS);
    const sflr = hexToUnits(sflrRaw, FLR_DECIMALS);
    // Sequenced after the batch above rather than inside it: which vaults and
    // pools to read is itself one of that batch's answers.
    const [fxrpVaults, fassetPools] = await Promise.all([
      readFxrpVaults(arg, vaultSpecs),
      readFassetPools(arg, poolSpecs),
    ]);
    const delegation = delegationRaw
      ? decodeDelegatesOf(delegationRaw)
      : { entries: [], mode: 'none' as const };

    const delegates: FlareDelegate[] = delegation.entries.map((entry) => {
      const info = providers.get(entry.address);
      const sharePct = delegation.mode === 'percentage' ? entry.value / 100 : null;
      return {
        address: toChecksumEvmAddress(entry.address) ?? entry.address,
        name: info?.name ?? null,
        logoUrl: info?.logoUrl ?? null,
        sharePct,
        // In percentage mode the delegated amount is a share of vote power; in
        // amount mode the contract already stores the figure in wei.
        amount:
          delegation.mode === 'percentage'
            ? (wflr * entry.value) / 10_000
            : entry.value / 10 ** FLR_DECIMALS,
        feePct: info?.feePct ?? null,
        observedAnnualPct: info?.observedAnnualPct ?? null,
        rateEpochId: info?.rateEpochId ?? null,
      };
    });

    const delegatedPct =
      delegation.mode === 'percentage'
        ? delegation.entries.reduce((sum, entry) => sum + entry.value, 0) / 100
        : null;

    // `(total, claimed)` — the difference is claimable to the wei, which the
    // FTSO V2 manager cannot say. Guarded against a decoder surprise producing
    // a negative "claimable".
    const rewardTotal = validatorRewardRaw
      ? hexToUnits(`0x${word(validatorRewardRaw, 0)}`, FLR_DECIMALS)
      : 0;
    const rewardClaimed = validatorRewardRaw
      ? hexToUnits(`0x${word(validatorRewardRaw, 1)}`, FLR_DECIMALS)
      : 0;

    return {
      ...base,
      flr: hexToUnits(nativeWei, FLR_DECIMALS),
      wflr,
      rflr: hexToUnits(rflrRaw, FLR_DECIMALS),
      sflr,
      sflrAsFlr: sflrRate === null ? null : sflr * sflrRate,
      pChainStake: hexToUnits(stakeRaw, FLR_DECIMALS),
      validatorStakes: stakesRaw ? decodeStakesOf(stakesRaw) : [],
      stakingRewardsTotal: rewardTotal,
      stakingRewardsUnclaimed: Math.max(0, rewardTotal - rewardClaimed),
      legacyUnclaimedEpochs: legacyEpochsRaw ? wordAsNumber(legacyEpochsRaw, 1) : 0,
      fxrp: hexToUnits(fxrpRaw, FXRP_DECIMALS),
      fxrpVaults,
      fassetPools,
      delegates,
      delegatedPct,
      delegationMode: delegation.mode,
      unclaimedEpochs: unclaimedEpochCount(
        claimWindow,
        nextClaimRaw ? Number(BigInt(nextClaimRaw)) : null
      ),
    };
  } catch (error) {
    // One unreachable address must not blank the page for the others.
    return { ...base, error: (error as Error).message };
  }
}

/* ------------------------------------------------- net worth contribution --- */

/**
 * The parts of a Flare address's balance that the ordinary wallet sync cannot
 * see, expressed as holding rows so they land in net worth like anything else.
 *
 * The hard constraint here is **no double counting**. `EVM_CHAINS.flare` already
 * reads two things for every Flare wallet, and both are already in net worth:
 *
 *   - native FLR, as `chainAsset: 'native'`
 *   - WFLR, as `chainAsset: '0x1d80…783d'`
 *
 * So neither may be emitted again. The subtle one is **delegation**: delegating
 * to an FTSO provider does not move any tokens — it assigns vote power over WFLR
 * the address still holds. `delegated` on the Flare page is a *view of* the WFLR
 * row, not a balance beside it, and adding it would double the largest number on
 * most Flare accounts. Same for `wrappedIdle`, which is just the undelegated
 * remainder of the same WFLR.
 *
 * What is left is genuinely invisible to an `eth_getBalance` + ERC-20 sweep,
 * because the tokens have either left the address (bonded to a validator, sat
 * inside a vault or collateral pool) or never existed as a balance the sweep
 * knows to ask about:
 *
 *   | row                  | why the sweep misses it                        |
 *   |----------------------|------------------------------------------------|
 *   | validator stake      | bonded on the P-Chain, mirrored, not an ERC-20 |
 *   | sFLR                 | non-registry contract, and priced by its rate  |
 *   | RNat (rFLR)          | held by the RNat contract on the user's behalf |
 *   | FXRP                 | 6-decimal FAsset, not in the token registry    |
 *   | FXRP in vaults       | address holds shares, not FXRP                 |
 *   | FAsset pool FLR      | address holds pool tokens, not FLR             |
 *   | pool fees            | accrued inside the pool, claimable in FXRP     |
 *
 * FLR-denominated rows price off `flare-networks` and FXRP rows off `ripple`,
 * matching what the Flare page itself quotes, so the two screens can never
 * disagree about the same tokens.
 *
 * Returns `[]` rather than throwing on failure: this runs inside wallet sync,
 * and a DeFi read that times out must not make a wallet look unreadable when
 * its plain balances came back fine.
 */
export async function readFlareDefiAssets(address: string): Promise<WalletAsset[]> {
  const arg = encodeAddressArg(address);
  if (!arg) return [];

  try {
    const contracts = await resolveContracts();
    const stakeMirror = requireContract(contracts, 'PChainStakeMirror');
    const rnat = requireContract(contracts, 'RNat');
    const balanceOf = `${SELECTOR.balanceOf}${arg}`;

    const [stakeRaw, rflrRaw, sflrRaw, sflrRateRaw, fxrpRaw, vaultSpecs, poolSpecs] =
      await Promise.all([
        tryCall(stakeMirror, balanceOf, 'PChainStakeMirror balanceOf'),
        tryCall(rnat, balanceOf, 'RNat balanceOf'),
        tryCall(SFLR_CONTRACT, balanceOf, 'sFLR balanceOf'),
        tryCall(
          SFLR_CONTRACT,
          `${SELECTOR.pooledFlrByShares}${(10n ** 18n).toString(16).padStart(64, '0')}`,
          'sFLR exchange rate'
        ),
        tryCall(FXRP_CONTRACT, balanceOf, 'FXRP balanceOf'),
        candidateVaults(address),
        candidatePools(address),
      ]);

    const [fxrpVaults, fassetPools] = await Promise.all([
      readFxrpVaults(arg, vaultSpecs),
      readFassetPools(arg, poolSpecs),
    ]);

    const sflr = hexToUnits(sflrRaw, FLR_DECIMALS);
    const sflrRate = sflrRateRaw ? hexToUnits(sflrRateRaw, FLR_DECIMALS) : null;

    const assets: WalletAsset[] = [];
    // Below a millionth of a token the row is dust that would only clutter the
    // holdings table; it also keeps float noise out of the list.
    const push = (chainAsset: string, name: string, kind: 'FLR' | 'FXRP', quantity: number) => {
      if (!(quantity > 1e-6)) return;
      assets.push({
        chainAsset,
        symbol: kind,
        name,
        coinId: kind === 'FLR' ? 'flare-networks' : 'ripple',
        quantity,
      });
    };

    push('flare:pchain', 'FLR staked with validators', 'FLR', hexToUnits(stakeRaw, FLR_DECIMALS));
    // Valued at what the shares redeem for, not at the share count: sFLR trades
    // above 1 FLR and the gap is the accrued staking yield.
    push(
      'flare:sflr',
      'FLR via sFLR (Sceptre)',
      'FLR',
      sflrRate === null ? sflr : sflr * sflrRate
    );
    push('flare:rnat', 'FLR rewards held in RNat', 'FLR', hexToUnits(rflrRaw, FLR_DECIMALS));
    push('flare:fxrp', 'FXRP', 'FXRP', hexToUnits(fxrpRaw, FXRP_DECIMALS));
    push(
      'flare:fxrp-vaults',
      'FXRP deposited in vaults',
      'FXRP',
      fxrpVaults.reduce((sum, vault) => sum + vault.fxrp, 0)
    );
    push(
      'flare:fasset-pools',
      'FLR in FAsset collateral pools',
      'FLR',
      fassetPools.reduce((sum, pool) => sum + pool.flr, 0)
    );
    // Netted against fee debt, because the pool will not release the collateral
    // the debt is secured on until it is paid — counting the earnings while
    // ignoring the obligation would overstate the position.
    push(
      'flare:pool-fees',
      'FXRP fees earned in FAsset pools',
      'FXRP',
      fassetPools.reduce((sum, pool) => sum + pool.feesEarned - pool.feeDebt, 0)
    );

    return assets;
  } catch (error) {
    console.warn('[flare] DeFi balance read failed', (error as Error).message);
    return [];
  }
}

/* -------------------------------------------------------- smart accounts --- */

/**
 * The Flare smart accounts a set of XRPL addresses control.
 *
 * Thin on purpose: the lookup itself lives in `flareSmartAccount.ts`, and this
 * exists only to hand it a `MasterAccountController` address resolved from the
 * registry by name, keeping rule (1) of this file intact — the controller is a
 * published address, but a published address that changes on a redeploy is
 * still one worth resolving.
 *
 * Returns an empty list rather than throwing when the registry has no such
 * contract. That is the case on any network where smart accounts are not
 * deployed, and it should read as "none", not as a broken page.
 */
async function resolveSmartAccounts(
  contracts: Map<string, string>,
  xrplAddresses: string[]
): Promise<FlareSmartAccount[]> {
  if (xrplAddresses.length === 0) return [];
  const controller = contracts.get('MasterAccountController');
  if (!controller) return [];
  return resolvePersonalAccounts(controller, xrplAddresses);
}

/**
 * What an XRPL address holds on Flare through the smart account it controls,
 * as holding rows attributed to the XRPL wallet.
 *
 * Net worth had no way to see this at all. A personal account is a Flare
 * address the user never added — that is the whole design of smart accounts —
 * so no wallet row points at it, no sweep runs against it, and every dollar
 * inside it was simply absent from the dashboard while the Flare page showed it.
 *
 * **The boundary here is not the one `readFlareDefiAssets` keeps.** That
 * function is forbidden from emitting native FLR or WFLR because
 * `EVM_CHAINS.flare` already sweeps both for every *added* Flare wallet. No
 * sweep covers a personal account, so here the two are ours to emit — and they
 * must be, or an account holding wrapped FLR would read as empty. They are the
 * only rows this adds on top of the DeFi reader; everything else comes straight
 * from it, so the two screens can never disagree about the same tokens.
 *
 * `manualFlareAddresses` closes the one way this *could* double count: a user
 * who worked out their personal account and added it by hand has it swept
 * already, under its own wallet. Then this returns nothing and the manual wallet
 * keeps the dollars — one owner, and the one the user chose.
 *
 * Rows are prefixed `flare-smart:` so they cannot collide with the XRPL wallet's
 * own rows under the same `walletId`, and named so the holdings table says where
 * the value is without the reader having to explain it twice.
 *
 * Returns `[]` on any failure, like `readFlareDefiAssets`: this runs inside XRPL
 * wallet sync, and a Flare read that times out must not make an XRPL wallet look
 * unreadable when its ledger balances came back fine.
 */
export async function readXrplSmartAccountAssets(
  xrplAddress: string,
  manualFlareAddresses: string[]
): Promise<WalletAsset[]> {
  try {
    const contracts = await resolveContracts();
    const [account] = await resolveSmartAccounts(contracts, [xrplAddress]);
    // Undeployed is the common case and not an error: the controller derives an
    // address for every XRPL account in existence, deployed or not.
    if (!account || !account.deployed) return [];
    if (manualFlareAddresses.some((a) => a.toLowerCase() === account.address.toLowerCase())) {
      return [];
    }

    const arg = encodeAddressArg(account.address);
    if (!arg) return [];
    const wnat = contracts.get('WNat');

    const [nativeRaw, wflrRaw, defi] = await Promise.all([
      flareRpc('eth_getBalance', [account.address, 'latest']).catch(() => null),
      wnat ? tryCall(wnat, `${SELECTOR.balanceOf}${arg}`, 'WNat balanceOf') : null,
      readFlareDefiAssets(account.address),
    ]);

    const assets: WalletAsset[] = [];
    const push = (chainAsset: string, name: string, quantity: number) => {
      // Same dust floor as the DeFi reader, for the same reason.
      if (!(quantity > 1e-6)) return;
      assets.push({
        chainAsset,
        symbol: 'FLR',
        name,
        coinId: 'flare-networks',
        quantity,
      });
    };

    push(
      'flare-smart:native',
      'FLR in XRPL smart account',
      typeof nativeRaw === 'string' ? hexToUnits(nativeRaw, FLR_DECIMALS) : 0
    );
    push('flare-smart:wnat', 'WFLR in XRPL smart account', hexToUnits(wflrRaw, FLR_DECIMALS));

    for (const asset of defi) {
      assets.push({
        ...asset,
        chainAsset: `flare-smart:${asset.chainAsset.replace(/^flare:/, '')}`,
        name: `${asset.name} · via XRPL smart account`,
      });
    }

    return assets;
  } catch (error) {
    console.warn('[flare] smart account balance read failed', (error as Error).message);
    return [];
  }
}

/* ------------------------------------------------------------------ entry --- */

/**
 * Every Flare address this owner has connected, with what it is doing on chain.
 *
 * Current state is read fresh every time — no store is consulted. Staking state
 * is chain state, and serving it from Mongo would mean showing a delegation the
 * user changed an hour ago. TanStack Query on the client is the right cache
 * layer for this.
 *
 * One write does happen: today's footprint is appended to `flareSnapshots`.
 * That is not a cache — it is the only way the history exists at all, since the
 * chain cannot be asked what a balance was last Tuesday.
 */
export async function readFlareStaking(owner: Owner): Promise<FlareStakingOverview> {
  const [wallets, xrplWallets] = await Promise.all([
    dbWallets.fetch({ ...owner.filter, chain: 'flare' }, { limit: 20 }),
    dbWallets.fetch({ ...owner.filter, chain: 'xrp' }, { limit: 20 }),
  ]);

  const empty: FlareStakingOverview = {
    positions: [],
    flrPriceUsd: null,
    flrChange24hPct: null,
    sflrRate: null,
    xrpPriceUsd: null,
    xrpChange24hPct: null,
    currentEpochId: null,
    epochDurationDays: null,
    claimableAmountsReadable: false,
    history: EMPTY_FLARE_HISTORY,
    pools: EMPTY_FLARE_POOLS,
    kinetic: null,
    xrplSmartAccounts: { checked: 0, found: 0 },
    readAt: new Date().toISOString(),
  };
  // An XRPL wallet alone is reason enough to run this page: the smart account it
  // controls can hold FXRP and vault shares with no Flare wallet in sight.
  if (wallets.length === 0 && xrplWallets.length === 0) return empty;

  const contracts = await resolveContracts();

  /* Smart accounts first, before any of the system reads below.
     Two reasons. The dedupe has to happen on addresses rather than on positions
     — discovering a duplicate after reading it would mean the node was asked for
     the same balances twice and one copy thrown away. And an owner with XRPL
     wallets but no smart account can be answered right here, without paying for
     the epoch reads, the provider list and two price quotes that could not
     produce a single row between them. That owner is the common case. */
  const smartAccounts = await resolveSmartAccounts(
    contracts,
    xrplWallets.map((wallet) => wallet.address)
  );
  const xrplLabels = new Map(xrplWallets.map((wallet) => [wallet.address, wallet.label]));
  // A smart account the user has *also* added as a Flare wallet is one address,
  // not two. The manual wallet wins: it carries the label the user chose, and it
  // is the entry they can see and remove.
  const manual = new Set(wallets.map((wallet) => wallet.address.toLowerCase()));
  const attributed = smartAccounts
    .filter((account) => account.deployed && !manual.has(account.address.toLowerCase()))
    .map((account) => ({
      // Prefixed rather than the wallet's own id: this is a distinct row on the
      // page, and a key collision with the XRPL wallet would make React reuse
      // the wrong card.
      walletId: `xrpl-smart-account:${account.xrplAddress}`,
      // Borrows the name the user gave the XRPL wallet, because the compact rows
      // in the FXRP and pool tables show only the label — and "Smart account" on
      // its own stops identifying anything as soon as there are two.
      label: `${xrplLabels.get(account.xrplAddress) ?? 'XRPL'} · smart account`,
      address: account.address,
      viaXrplAddress: account.xrplAddress,
    }));

  const smartAccountCounts = {
    checked: xrplWallets.length,
    // Counted before the dedupe, not after: an account that exists but is also
    // a manually added wallet was still found, and reporting it as not found
    // would make the empty state contradict the card sitting above it.
    found: smartAccounts.filter((account) => account.deployed).length,
  };

  if (wallets.length === 0 && attributed.length === 0) {
    return { ...empty, xrplSmartAccounts: smartAccountCounts };
  }

  const systemsManager = requireContract(contracts, 'FlareSystemsManager');
  const rewardManager = requireContract(contracts, 'RewardManager');

  const [epochIdRaw, epochDurationRaw, claimWindowRaw, sflrRateRaw] = await Promise.all([
    tryCall(systemsManager, SELECTOR.currentEpochId, 'current epoch id'),
    tryCall(systemsManager, SELECTOR.epochDuration, 'epoch duration'),
    tryCall(rewardManager, SELECTOR.claimableEpochWindow, 'claimable epoch window'),
    tryCall(
      SFLR_CONTRACT,
      // getPooledFlrByShares(1e18) — the FLR value of exactly one sFLR.
      `${SELECTOR.pooledFlrByShares}${(10n ** 18n).toString(16).padStart(64, '0')}`,
      'sFLR exchange rate'
    ),
  ]);

  const epochSeconds = epochDurationRaw ? Number(BigInt(epochDurationRaw)) : 0;
  const claimWindow = claimWindowRaw
    ? { first: wordAsNumber(claimWindowRaw, 0), last: wordAsNumber(claimWindowRaw, 1) }
    : null;
  const sflrRate = sflrRateRaw ? hexToUnits(sflrRateRaw, FLR_DECIMALS) : null;

  const providers = await loadProviders(epochSeconds);

  // Independent of everything above — LP positions live on third-party DEXes,
  // not in the Flare system contracts — so it runs alongside rather than after.
  const poolsPromise = readFlarePools(owner);

  // Likewise independent — Kinetic is a third-party lending market, not a Flare
  // system contract. Read here rather than by its own query because the history
  // recorder below needs these dollars: two separate reads could be taken a
  // minute apart, and the recorded total would disagree with the rendered one.
  // Caught rather than allowed to propagate, for the reason stated on
  // `FlareStakingOverview.kinetic` — a lending outage should cost the page its
  // lending section, not the whole page.
  const kineticPromise = readKineticDefi(owner).catch((error) => {
    console.error('[flare] failed to read Kinetic lending', error);
    return null;
  });

  const positions = await Promise.all(
    [
      ...wallets.map((wallet) => ({
        walletId: wallet._id.toString(),
        label: wallet.label,
        address: wallet.address,
      })),
      ...attributed,
    ].map((wallet) => readPosition(wallet, contracts, providers, claimWindow, sflrRate))
  );

  // Same feed the rest of the app prices FLR with, so this page and the
  // dashboard can never quote two different FLR prices at the same moment.
  const flrRef = { symbol: 'FLR', feedId: 'flare-networks' };
  // FXRP has no market of its own worth quoting. It is FAssets-collateralised
  // and redeemable 1:1 for XRP, so XRP is the reference — the UI says as much
  // rather than implying anyone is quoting FXRP directly.
  const xrpRef = { symbol: 'XRP', feedId: 'ripple' };
  const { quotes } = await fetchCryptoQuotes([flrRef, xrpRef]);
  const quote = quotes.get(cryptoQuoteKey(flrRef));
  const xrpQuote = quotes.get(cryptoQuoteKey(xrpRef));

  const flrPriceUsd = quote?.price ?? null;
  const xrpPriceUsd = xrpQuote?.price ?? null;

  const kinetic = await kineticPromise;

  // Last, and awaited: it needs the positions, both prices and the lending
  // total, and the series it returns has to include the point it just wrote.
  const history = await recordAndReadFlareHistory(
    owner,
    positions,
    flrPriceUsd,
    xrpPriceUsd,
    kineticNetUsd(kinetic)
  );

  return {
    positions,
    flrPriceUsd,
    flrChange24hPct: quote?.change24hPct ?? null,
    sflrRate,
    xrpPriceUsd,
    xrpChange24hPct: xrpQuote?.change24hPct ?? null,
    currentEpochId: epochIdRaw ? Number(BigInt(epochIdRaw)) : null,
    epochDurationDays: epochSeconds > 0 ? epochSeconds / 86_400 : null,
    // Stated as data rather than left to UI copy: if a future Flare release
    // makes amounts readable, one flag here flips the whole page's story.
    claimableAmountsReadable: false,
    history,
    pools: await poolsPromise,
    kinetic,
    xrplSmartAccounts: smartAccountCounts,
    readAt: new Date().toISOString(),
  };
}
