/**
 * The pure half of the Aave reader: ABI decoding and the reserve bitmap.
 *
 * Split out of `aave.ts` for the same reason `ethereumRules.ts` is split out of
 * `ethereumLedger.ts` — this file imports nothing, so it can be tested, and
 * every genuinely dangerous line in the Aave integration is in here. A wrong
 * decimal shift or a bitmap read that is off by one bit does not throw. It
 * produces a debt that is a trillion times too small, or attributes someone's
 * borrowing to the wrong token, and either one reaches the user as a confident
 * number.
 */

/** One 32-byte ABI word, as hex without the `0x`. */
export function word(data: string, index: number): string {
  return data.slice(2 + index * 64, 2 + (index + 1) * 64);
}

export function wordAsBigInt(data: string, index: number): bigint {
  const hex = word(data, index);
  if (hex.length !== 64) return 0n;
  try {
    return BigInt(`0x${hex}`);
  } catch {
    return 0n;
  }
}

/** An address word — the low 20 bytes, lower-cased. */
export function wordAsAddress(data: string, index: number): string {
  return `0x${word(data, index).slice(24)}`;
}

export function padAddress(address: string): string {
  return address.replace(/^0x/, '').toLowerCase().padStart(64, '0');
}

/**
 * Raw integer to whole tokens, dividing the integer and fractional parts
 * separately.
 *
 * `Number(raw) / 10 ** decimals` is the obvious version and it is wrong above
 * 2^53: a debt of 500,000.123456789012 GHO is 5e23 raw, well past the point
 * where a double keeps every digit. Same helper, same reasoning, as
 * `flarePools.ts` and `blockscout.ts`.
 */
export function scale(raw: bigint, decimals: number): number {
  if (decimals < 0 || decimals > 36) return 0;
  const base = 10n ** BigInt(decimals);
  return Number(raw / base) + Number(raw % base) / Number(base);
}

/**
 * A dynamic ABI `string` return, as `symbol()` gives it: offset, length, bytes.
 *
 * Returns `''` rather than guessing when the shape is wrong. Some very old
 * tokens return a fixed `bytes32` here instead, which would decode as garbage;
 * an empty symbol is caught by the caller, a garbled one is not.
 */
export function decodeString(data: string): string {
  if (!data.startsWith('0x') || data.length < 2 + 128) return '';
  const length = Number(wordAsBigInt(data, 1));
  if (!Number.isFinite(length) || length <= 0 || length > 64) return '';
  const bytes = data.slice(2 + 128, 2 + 128 + length * 2);
  if (bytes.length !== length * 2) return '';
  const decoded = Buffer.from(bytes, 'hex').toString('utf8');
  // Control characters mean this wasn't a UTF-8 string; treat it as unreadable
  // rather than letting it into a label.
  return /^[\x20-\x7E]+$/.test(decoded) ? decoded : '';
}

/** An `address[]` return: offset word, length word, then the elements. */
export function decodeAddressArray(data: string): string[] {
  if (!data.startsWith('0x') || data.length < 2 + 128) return [];
  const length = Number(wordAsBigInt(data, 1));
  if (!Number.isFinite(length) || length <= 0 || length > 512) return [];
  const out: string[] = [];
  for (let i = 0; i < length; i++) {
    if (data.length < 2 + (2 + i + 1) * 64) break;
    out.push(wordAsAddress(data, 2 + i));
  }
  return out;
}

export interface ReserveUse {
  /** Index into the pool's `getReservesList()`, which *is* the reserve id. */
  index: number;
  borrowing: boolean;
  collateral: boolean;
}

/**
 * Which reserves this user actually touches, from `getUserConfiguration`.
 *
 * The whole point of reading this is cost. Aave v3 on Ethereum has 67 reserves;
 * asking `getUserReserveData` for all of them is 67 keyless `eth_call`s per
 * wallet per sync, and 61 of the answers are zeros. The bitmap turns that into
 * one call plus one per reserve the user is really in — a handful for a typical user, and **zero** for an address that has never used
 * Aave, which is the common case.
 *
 * The packing: two bits per reserve, low bit first. Bit `2i` is "borrowing from
 * reserve i", bit `2i+1` is "using reserve i as collateral". Getting that order
 * backwards is the failure this function exists to contain — it would report
 * every deposit as a loan and every loan as a deposit, and the totals would
 * still look plausible.
 */
export function decodeUserConfiguration(bitmap: bigint, reserveCount: number): ReserveUse[] {
  const out: ReserveUse[] = [];
  for (let i = 0; i < reserveCount; i++) {
    const borrowing = ((bitmap >> BigInt(i * 2)) & 1n) === 1n;
    const collateral = ((bitmap >> BigInt(i * 2 + 1)) & 1n) === 1n;
    if (borrowing || collateral) out.push({ index: i, borrowing, collateral });
  }
  return out;
}

/**
 * `getUserAccountData` returns six words in a USD base with **8** decimals —
 * not 18, and not the reserve's own decimals.
 */
export interface AaveAccountSummary {
  collateralUsd: number;
  debtUsd: number;
  availableBorrowsUsd: number;
  /** Basis points as the protocol reports them, converted to a percentage. */
  liquidationThresholdPct: number;
  ltvPct: number;
  /**
   * `null` when there is no debt at all.
   *
   * The protocol returns `uint256` max in that case, which as a number is
   * 1.16e59. Rendered, that is not "safe" — it is a number nobody can read, in a
   * field where a reader is looking for reassurance. `null` forces the caller to
   * say "no borrowings" instead.
   */
  healthFactor: number | null;
}

const UINT256_MAX = (1n << 256n) - 1n;

export function decodeAccountSummary(data: string): AaveAccountSummary {
  const hf = wordAsBigInt(data, 5);
  return {
    collateralUsd: scale(wordAsBigInt(data, 0), 8),
    debtUsd: scale(wordAsBigInt(data, 1), 8),
    availableBorrowsUsd: scale(wordAsBigInt(data, 2), 8),
    liquidationThresholdPct: Number(wordAsBigInt(data, 3)) / 100,
    ltvPct: Number(wordAsBigInt(data, 4)) / 100,
    healthFactor: hf === UINT256_MAX ? null : scale(hf, 18),
  };
}

/**
 * `getUserReserveData` returns nine words. Only three of them matter here, and
 * the debt is the sum of two of those.
 *
 * Aave v3 has both stable and variable borrowings. Stable-rate borrowing is
 * retired and every live position is variable, so reading only
 * `currentVariableDebt` would be right today and silently wrong for anyone
 * holding a legacy stable loan. Adding them is free and cannot be wrong.
 */
export function decodeUserReserve(data: string, decimals: number): {
  supplied: number;
  debt: number;
  usedAsCollateral: boolean;
} {
  return {
    supplied: scale(wordAsBigInt(data, 0), decimals),
    debt: scale(wordAsBigInt(data, 1) + wordAsBigInt(data, 2), decimals),
    usedAsCollateral: wordAsBigInt(data, 8) === 1n,
  };
}
