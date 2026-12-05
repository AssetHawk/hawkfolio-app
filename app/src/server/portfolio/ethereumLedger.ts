/**
 * Ethereum transaction ledger — the ingest entry point.
 *
 * Thin on purpose. The mechanism is `blockscout.ts` and the chain's rules are in
 * `ethereumRules.ts`; all that is left here is walking the owner's Ethereum
 * wallets. The split exists so the rules — which is where a misread mint turns
 * into invented income — can be imported by a test without dragging a Store
 * along.
 */

import { ingestBlockscoutAddress, type IngestResult } from './blockscout';
import { dbWallets } from './db';
import { ETHEREUM_LEDGER_SPEC } from './ethereumRules';
import type { Owner } from './owner';

/**
 * Ingest every Ethereum wallet the owner has.
 *
 * Per-address results rather than a throw, so one unreachable explorer does not
 * lose the wallets that read cleanly.
 */
export async function ingestEthereumLedger(owner: Owner): Promise<IngestResult[]> {
  const wallets = await dbWallets.fetch(
    { ...owner.filter, chain: 'ethereum' },
    { limit: 20 }
  );

  const results: IngestResult[] = [];
  for (const wallet of wallets) {
    results.push(
      await ingestBlockscoutAddress(
        owner,
        String(wallet._id),
        wallet.address,
        ETHEREUM_LEDGER_SPEC
      )
    );
  }
  return results;
}

/**
 * What this chain's reader cannot see, recorded so it stays a known gap rather
 * than becoming a wrong number.
 */
export const ETHEREUM_LEDGER_KNOWN_GAPS = [
  'stETH pays staking yield by rebasing, which emits no transfer, so that yield is not in this history. wstETH does not rebase and is fully tracked.',
  'A Lido withdrawal is two transactions days apart — the request and the claim — and each is recorded on its own rather than paired into one exit.',
  'NFT transfers are not read, so an NFT bought through a router shows only the payment leg.',
  'Rewards that compound inside a contract without a transfer, and Uniswap fees before they are collected, are not part of this history.',
] as const;
