/**
 * One fan-out across the DeFi chains, shared by the snapshot and the action
 * items.
 *
 * Both surfaces render together on the overview and both need the same reads, so
 * doing them once is the difference between four RPC passes and eight. The
 * readers themselves are untouched: this only calls them and hands back what
 * came out.
 *
 * `allSettled`, not `all`. Chains fail independently and a Flare RPC outage must
 * cost the reader their Flare card, not their XPR one — the alternative is a
 * panel that goes blank on the day one node is slow, which is the day it matters
 * most.
 *
 * Flare goes through `readFlareStaking` rather than `readFlarePools` because that
 * is the reader carrying Flare's history and every other Flare position; the
 * pools overview arrives inside it, so the action items lose nothing.
 */

import { readEthereumDefi } from './aave';
import { readFlareStaking } from './flare';
import type { Owner } from './owner';
import { readXprDefi } from './protonLoan';
import { readXrpDefi } from './xrplAmm';

import type {
  EthereumDefiOverview,
  FlareStakingOverview,
  XprDefiOverview,
  XrpDefiOverview,
} from '@/shared/portfolio';

export interface DefiOverviews {
  flare: FlareStakingOverview | null;
  xpr: XprDefiOverview | null;
  xrp: XrpDefiOverview | null;
  ethereum: EthereumDefiOverview | null;
}

function settled<T>(result: PromiseSettledResult<T>): T | null {
  return result.status === 'fulfilled' ? result.value : null;
}

export async function readDefiOverviews(owner: Owner): Promise<DefiOverviews> {
  const [flare, xpr, xrp, ethereum] = await Promise.allSettled([
    readFlareStaking(owner),
    readXprDefi(owner),
    readXrpDefi(owner),
    readEthereumDefi(owner),
  ]);

  return {
    flare: settled(flare),
    xpr: settled(xpr),
    xrp: settled(xrp),
    ethereum: settled(ethereum),
  };
}
