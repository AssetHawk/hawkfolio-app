/**
 * One-off repair of history points written during a price-feed outage.
 *
 * Until `PortfolioSnapshot.feedOutage` existed, `recordSnapshot` happily wrote
 * whatever `computePortfolio` returned — including reads where CoinGecko was
 * rate-limiting and every crypto holding came back unpriced. The result is a
 * daily point whose crypto class is recorded as **exactly $0** while the user's
 * coins never moved, which draws a total collapse on the net worth flight path that
 * never happened. Two such points existed in the dev database (2026-08-01 and
 * 2026-08-02), sitting between days with thousands of dollars of crypto.
 *
 * `value: 0` on a *recorded* class is the reliable signature. `computePortfolio`
 * drops any class with no rows (`count > 0` filter), so a zero that survives
 * means the class had holdings and every one of them priced to nothing — which
 * an outage does and an ordinary day does not.
 *
 * The points are deleted rather than recomputed: the correct value depends on
 * prices from a day that has passed, and no feed will sell them back. A gap in
 * the series reads honestly as "no reading"; a zero reads as "you lost
 * everything". Today's point, if caught here, is simply re-recorded within
 * minutes by the next healthy dashboard read.
 */

import { dbSnapshots } from '@/server/portfolio/db';

export async function removeOutageHistoryPoints() {
  const { deletedCount } = await dbSnapshots.deleteMany({
    byClass: { $elemMatch: { assetClass: 'crypto', value: 0 } },
  });
  console.log(`[migration] removed ${deletedCount} outage-corrupted history point(s)`);
}
