/**
 * Metal Dollar (XMD) on XPR Network as a holding of its own.
 *
 * ## What this token is
 *
 * `XMD` is issued by the `xmd.token` contract (issuer account `xmd.treasury`),
 * 6 decimals, supply 2,808,868.506952 XMD when this was written. It is the
 * dollar stablecoin the Metal X venue quotes against, and the rest of this
 * codebase already treats it as a stable — `nftFloors.ts` lists it beside
 * XUSDC/XUSDT/XDAI, and `metalToken.ts` uses a METAL<>XMD pool as the
 * independent check on its own METAL price.
 *
 * Note the contract. `xtokens` — the bridge issuer behind XUSDC, XBTC, METAL
 * and most of the network's tokens — answers `{}` for XMD, because XMD is not
 * a bridge wrapper. `protonLoan.ts` says the same thing from the other side:
 * "every token here except XPR and XMD is an `xtokens` bridge wrapper". A read
 * pointed at the wrong contract returns zero rather than failing, which is the
 * kind of wrong this app cares about most, so the contract is a named constant
 * and the balance read is the only thing that uses it.
 *
 * ## Why it is priced by feed and not by pool
 *
 * METAL is priced by measuring a pool because no feed lists it. XMD is the
 * opposite case: CoinGecko lists it as `metal-dollar`, and — this is the part
 * that decides it — `protonLoan.ts` **already** prices lending-side XMD with
 * exactly that id. Pricing liquid XMD any other way would put two different
 * numbers on one token inside one portfolio, which is worse than either number
 * being slightly off.
 *
 * The feed was corroborated against the chain before it was trusted, in the
 * form this app insists on: measurement, not assumption. Measured 12 Oct 2026,
 * `proton.swaps` has no XMD<>XPR pool at all, so the route is two hops. The
 * `METAL<>XMD` pool (`amplifier: 0`, so constant product and the ratio really
 * is the mid) holds 550,323.191651 XMD against 4,657,725.45235185 METAL —
 * 0.11815278 XMD per METAL. The `METAL<>XPR` pool holds 368,752,138.7807 XPR
 * against 6,968,435.71639982 METAL — 52.917 XPR per METAL. Dividing gives
 * 447.9 XPR per XMD, about $0.985 at the XPR quote of the day, against
 * CoinGecko's $0.9987 for `metal-dollar`. Two independent sources inside a
 * cent and a half of each other, on a token that claims to be worth a dollar.
 * The peg is confirmed here, never assumed — if it ever breaks, the feed moves
 * and so does the portfolio.
 *
 * ## One owner of each dollar
 *
 * This reads the account's **liquid** balance on `xmd.token`, and nothing else.
 * XMD deposited into Proton Loan is held by `lending.loan`, is out of the
 * account's balance while it is there, and is already emitted by
 * `readProtonLoanWalletRows`. XMD inside an LP position belongs to
 * `proton.swaps`/`yield.farms` and is `metalXFarms.ts`'s subject. The three
 * sets are disjoint, which is what lets all three be added together.
 */

import { cleanXprAccount, xprChainCall, type WalletAsset } from './chains';

/** The issuer, and half of the token's identity. See the header. */
export const XMD_CONTRACT = 'xmd.token';
export const XMD_SYMBOL = 'XMD';

/** The row's stable key, so a sync updates it instead of duplicating it. */
export const XMD_CHAIN_ASSET = 'xmd:liquid';

/**
 * The CoinGecko id, spelled once. Must stay equal to `protonLoan.ts`'s entry
 * for XMD — the whole point is that the same token is priced by the same feed
 * wherever it is held.
 */
export const XMD_COIN_ID = 'metal-dollar';

/**
 * XMD carries 6 decimals, so this is a tenth of the smallest unit — anything
 * at or below it is a rounding remainder rather than a position.
 */
const DUST = 1e-7;

/**
 * `get_currency_balance`'s answer as a number.
 *
 * The call answers `[]` both for an account holding none and for one that never
 * opened a row on the contract, which are the same thing for our purposes —
 * nothing to report either way. Anything unparseable reads as zero rather than
 * `NaN`, so a malformed reply drops the row instead of emitting one whose
 * quantity is not a number.
 *
 * Split out from the request so the parsing can be tested without a chain.
 */
export function parseXmdBalance(balances: unknown): number {
  const first = Array.isArray(balances) ? balances[0] : null;
  if (typeof first !== 'string') return 0;
  const [amount, symbol] = first.trim().split(/\s+/);
  // The ticker is checked as well as the number. A reply for the wrong symbol
  // means the request went somewhere unexpected, and reading its figure as XMD
  // would turn a routing mistake into a wrong balance.
  if (symbol !== XMD_SYMBOL) return 0;
  const value = Number(amount);
  return Number.isFinite(value) ? value : 0;
}

/**
 * The row (or no row) for a given balance.
 *
 * Pure, and the only place the row's shape is written down.
 */
export function xmdWalletRows(quantity: number): WalletAsset[] {
  if (!(quantity > DUST)) return [];
  return [
    {
      chainAsset: XMD_CHAIN_ASSET,
      symbol: XMD_SYMBOL,
      name: 'Metal Dollar on XPR Network',
      // No `unitPrice`: the row points at the feed, like the lending-side XMD
      // rows beside it. A feed outage then shows a quantity with no value,
      // which is the honest answer and the same one every other listed token
      // in the portfolio gives.
      coinId: XMD_COIN_ID,
      quantity,
    },
  ];
}

/** The account's liquid XMD balance, straight off the issuing contract. */
async function readXmdBalance(account: string): Promise<number> {
  return parseXmdBalance(
    await xprChainCall('get_currency_balance', {
      code: XMD_CONTRACT,
      account,
      symbol: XMD_SYMBOL,
    }),
  );
}

/**
 * XMD as a wallet-sync row, so it lands in net worth like anything else.
 *
 * Returns empty on failure rather than throwing — one token read that times out
 * must not make an XPR wallet look unreadable when its other balances came back.
 */
export async function readXmdWalletRows(address: string): Promise<WalletAsset[]> {
  const account = cleanXprAccount(address);

  let quantity: number;
  try {
    quantity = await readXmdBalance(account);
  } catch (error) {
    console.warn('[xmdToken] XMD read failed', (error as Error).message);
    return [];
  }

  return xmdWalletRows(quantity);
}

/** True when `readXmdWalletRows` emitted a row. */
export function hasXmdRow(rows: WalletAsset[]): boolean {
  return rows.some((row) => row.chainAsset === XMD_CHAIN_ASSET);
}
