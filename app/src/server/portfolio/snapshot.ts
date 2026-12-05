/**
 * Pricing + aggregation, shared by the dashboard query, the history recorder
 * and the cron job. Keeping it here means there is exactly one definition of
 * "what the portfolio is worth right now".
 */

import {
  ASSET_CLASSES,
  HISTORY_RANGE_DAYS,
  isLumpSumClass,
  type AssetClass,
  type ClassSlice,
  type HistoryPoint,
  type HistoryRange,
  type PortfolioHistory,
  type PortfolioSnapshot,
  type PriceSource,
  type PricedHolding,
  type PricedLiability,
} from '@/shared/portfolio';
import {
  dbExchanges,
  dbHoldings,
  dbLiabilities,
  dbPortfolioEvents,
  dbSnapshots,
  dbWallets,
} from './db';
import { fetchCryptoLogos, stockLogoUrl } from './logos';
import type { Owner } from './owner';
import {
  cryptoQuoteKey,
  fetchCryptoQuotes,
  fetchStockQuotes,
  knownCoinId,
  type Quote,
} from './prices';

function round(value: number, dp = 2) {
  const factor = 10 ** dp;
  return Math.round(value * factor) / factor;
}

/** UTC day key, e.g. `2026-07-30`. */
export function dayKey(date: Date) {
  return date.toISOString().slice(0, 10);
}

export async function computePortfolio(owner: Owner): Promise<PortfolioSnapshot> {
  const [holdings, liabilities, wallets, exchanges] = await Promise.all([
    dbHoldings.fetch(owner.filter, { sort: { createdAt: -1 }, limit: 500 }),
    // Bounded far lower than holdings on purpose: these can only be written by
    // a sync, one row per borrowed market per wallet.
    dbLiabilities.fetch(owner.filter, { sort: { createdAt: -1 }, limit: 200 }),
    dbWallets.fetch(owner.filter, { limit: 50 }),
    dbExchanges.fetch(owner.filter, { limit: 25 }),
  ]);

  const walletLabels = new Map(wallets.map((w) => [w._id.toString(), w.label]));
  const exchangeLabels = new Map(exchanges.map((e) => [e._id.toString(), e.label]));

  // Debts join the *same* quote batch as holdings. Two batches would mean two
  // round trips and, worse, two prices — and a debt priced a beat apart from the
  // collateral backing it is how a net worth flickers for no reason.
  const liveCrypto = [
    ...holdings
      .filter((h) => h.priceMode === 'live' && h.assetClass === 'crypto')
      .map((h) => ({ symbol: h.symbol, feedId: h.feedId ?? null })),
    // Hand-entered debts are already in dollars and ask the feed for nothing.
    ...liabilities
      .filter((l) => typeof l.manualAmount !== 'number')
      .map((l) => ({ symbol: l.symbol, feedId: l.feedId ?? null })),
  ];
  const liveStocks = holdings
    .filter((h) => h.priceMode === 'live' && h.assetClass === 'stock')
    .map((h) => h.symbol);

  const [cryptoResult, stockResult] = await Promise.all([
    fetchCryptoQuotes(liveCrypto),
    fetchStockQuotes(liveStocks),
  ]);

  /**
   * A crypto logo URL is keyed on the CoinGecko coin id, never the ticker.
   * Prefer the id the wallet sync pinned, then the one the quote fetch just
   * worked out, and only then the local ticker map — which also covers
   * manual-priced rows, since those never reach the quote fetch at all.
   */
  const coinIdFor = (assetClass: string, symbol: string, feedId?: string | null) => {
    if (assetClass !== 'crypto') return null;
    if (feedId) return feedId;
    return (
      cryptoResult.coinIds.get(cryptoQuoteKey({ symbol, feedId: null })) ?? knownCoinId(symbol)
    );
  };

  const cryptoLogos = await fetchCryptoLogos(
    [...holdings, ...liabilities]
      .map((h) => coinIdFor(h.assetClass, h.symbol.toUpperCase(), h.feedId))
      .filter((id): id is string => id !== null)
  );

  const logoFor = (assetClass: string, symbol: string, feedId?: string | null) => {
    // Equities need no lookup — the URL *is* the ticker.
    if (assetClass === 'stock') return stockLogoUrl(symbol);
    const coinId = coinIdFor(assetClass, symbol, feedId);
    return coinId ? (cryptoLogos.get(coinId) ?? null) : null;
  };

  /**
   * Set when a feed outage — not an unknown ticker — is why something has no
   * price. See `PortfolioSnapshot.feedOutage`; history refuses to record a read
   * where this is true.
   */
  let outageCostAPrice = false;

  const priced: PricedHolding[] = holdings.map((h) => {
    /* Uppercased for anything with a ticker, left alone for the off-chain
       classes, whose "symbol" is a name the user wrote — "Maple Street", not
       MAPLE STREET. Normalising here as well as on write is deliberate: the
       feed lookups below key on the uppercase form. */
    const symbol = isLumpSumClass(h.assetClass as AssetClass)
      ? h.symbol
      : h.symbol.toUpperCase();

    let price: number | null = null;
    let priceSource: PriceSource = 'unavailable';
    let priceNote: string | null = null;
    let change24hPct: number | null = null;

    if (h.priceMode === 'manual') {
      if (typeof h.manualPrice === 'number') {
        price = h.manualPrice;
        priceSource = 'manual';
      } else {
        priceNote = 'No manual price set';
      }
    } else {
      let quote: Quote | undefined;
      if (h.assetClass === 'crypto') {
        quote = cryptoResult.quotes.get(cryptoQuoteKey({ symbol, feedId: h.feedId ?? null }));
        if (!quote) {
          // Don't blame the ticker when the feed is what failed.
          if (cryptoResult.upstreamError) {
            priceNote = `Crypto feed unavailable — ${cryptoResult.upstreamError}`;
            // Recorded here rather than inferred afterwards: this is the exact
            // branch where an outage cost the user a valuation, and nothing
            // downstream can tell it apart from an unknown ticker.
            outageCostAPrice = true;
          } else {
            priceNote = `No crypto feed match for ${symbol}`;
          }
        }
      } else if (h.assetClass === 'stock') {
        quote = stockResult.quotes.get(symbol);
        if (!quote) {
          // The feed already worked out *why* — a wrong ticker and an outage
          // read differently, so pass its reason through rather than flattening.
          priceNote = stockResult.unresolved.get(symbol) ?? `No equity feed match for ${symbol}`;
        }
      } else {
        priceNote = 'Live feed not available for this class yet';
      }

      if (quote) {
        price = quote.price;
        change24hPct = quote.change24hPct;
        priceSource = 'live';
      }
    }

    const unitCost = typeof h.unitCost === 'number' ? h.unitCost : null;
    const value = price === null ? null : round(price * h.quantity);
    const cost = unitCost === null ? null : round(unitCost * h.quantity);
    const gain = value !== null && cost !== null ? round(value - cost) : null;
    const gainPct = gain !== null && cost ? round((gain / cost) * 100) : null;

    return {
      id: h._id.toString(),
      assetClass: h.assetClass as AssetClass,
      symbol,
      name: h.name,
      quantity: h.quantity,
      unitCost,
      price,
      priceSource,
      priceNote,
      // Only meaningful on a hand-set price. A live row is current by
      // definition, and carrying a date alongside it would invite the UI to
      // caption a feed price with something the user typed months ago.
      valuedAt: priceSource === 'manual' && h.valuedAt ? h.valuedAt.toISOString() : null,
      // Gated on the class as well as the field, so a stray value on a
      // non-policy row can never surface as cover. Notice it is read straight
      // out and never added to anything below.
      deathBenefit:
        h.assetClass === 'insurance' && typeof h.deathBenefit === 'number'
          ? h.deathBenefit
          : null,
      value,
      cost,
      gain,
      gainPct,
      change24hPct,
      // Two possible owners now, and a row can only have one. Wallet is checked
      // first only because it is the older field; the two are written by
      // different syncs and never both set on the same row.
      origin: h.walletId ? 'wallet' : h.exchangeId ? 'exchange' : 'manual',
      walletId: h.walletId ?? null,
      walletLabel: h.walletId ? (walletLabels.get(h.walletId) ?? 'Disconnected wallet') : null,
      exchangeId: h.exchangeId ?? null,
      exchangeLabel: h.exchangeId
        ? (exchangeLabels.get(h.exchangeId) ?? 'Disconnected exchange')
        : null,
      logoUrl: logoFor(h.assetClass, symbol, h.feedId),
      createdAt: h.createdAt.toISOString(),
    };
  });

  /*
   * Debts, priced off the batch above. No cost basis and no 24h move by design
   * — see `PricedLiability`. An unpriced debt keeps its quantity and
   * contributes nothing, which errs toward a *higher* net worth; that is the
   * uncomfortable direction, so the reason is surfaced rather than swallowed
   * and `unpricedCount` counts it alongside unpriced holdings.
   */
  const pricedLiabilities: PricedLiability[] = liabilities.map((l) => {
    /*
     * A hand-entered debt has no token and no feed. Its amount *is* its value,
     * so it takes none of the quote machinery below — asking the price batch
     * for "USD" would be a round trip to learn that a dollar is a dollar, and
     * a feed outage would then blank a figure the user typed themselves.
     */
    if (typeof l.manualAmount === 'number') {
      return {
        id: l._id.toString(),
        origin: 'manual' as const,
        symbol: 'USD',
        name: l.name,
        quantity: 1,
        protocol: l.protocol,
        price: l.manualAmount,
        value: round(l.manualAmount),
        priceNote: null,
        valuedAt: l.valuedAt ? l.valuedAt.toISOString() : null,
        walletId: null,
        walletLabel: null,
        logoUrl: null,
      };
    }

    const symbol = l.symbol.toUpperCase();
    const quote = cryptoResult.quotes.get(cryptoQuoteKey({ symbol, feedId: l.feedId ?? null }));
    const price = quote?.price ?? null;
    if (price === null && cryptoResult.upstreamError) outageCostAPrice = true;

    return {
      id: l._id.toString(),
      origin: 'wallet' as const,
      symbol,
      name: l.name,
      quantity: l.quantity,
      protocol: l.protocol,
      price,
      value: price === null ? null : round(price * l.quantity),
      priceNote:
        price !== null
          ? null
          : cryptoResult.upstreamError
            ? `Crypto feed unavailable — ${cryptoResult.upstreamError}`
            : `No crypto feed match for ${symbol}`,
      // A synced debt is as current as the last sync; a date would imply the
      // user vouched for it, and they did not.
      valuedAt: null,
      walletId: l.walletId ?? null,
      walletLabel: l.walletId ? (walletLabels.get(l.walletId) ?? 'Disconnected wallet') : null,
      logoUrl: logoFor('crypto', symbol, l.feedId),
    };
  });

  const totalValue = priced.reduce((sum, h) => sum + (h.value ?? 0), 0);
  const totalDebt = pricedLiabilities.reduce((sum, l) => sum + (l.value ?? 0), 0);
  const totalCost = priced.reduce((sum, h) => (h.value === null ? sum : sum + (h.cost ?? 0)), 0);

  // 24h change only counts rows where we actually know the move.
  let change24h: number | null = null;
  let valueWithChange = 0;
  for (const h of priced) {
    if (h.value === null || h.change24hPct === null) continue;
    const previous = h.value / (1 + h.change24hPct / 100);
    change24h = (change24h ?? 0) + (h.value - previous);
    valueWithChange += previous;
  }

  const byClass: ClassSlice[] = ASSET_CLASSES.map((assetClass) => {
    const rows = priced.filter((h) => h.assetClass === assetClass);
    const value = rows.reduce((sum, h) => sum + (h.value ?? 0), 0);
    return {
      assetClass,
      value: round(value),
      share: totalValue > 0 ? value / totalValue : 0,
      count: rows.length,
    };
  }).filter((slice) => slice.count > 0);

  const gain = round(totalValue - totalCost);

  return {
    holdings: priced,
    liabilities: pricedLiabilities,
    byClass,
    totals: {
      value: round(totalValue),
      debt: round(totalDebt),
      netWorth: round(totalValue - totalDebt),
      cost: round(totalCost),
      gain,
      gainPct: totalCost > 0 ? round((gain / totalCost) * 100) : null,
      change24h: change24h === null ? null : round(change24h),
      change24hPct:
        change24h !== null && valueWithChange > 0
          ? round((change24h / valueWithChange) * 100)
          : null,
    },
    unpricedCount:
      priced.filter((h) => h.price === null).length +
      pricedLiabilities.filter((l) => l.price === null).length,
    /*
     * Both halves matter. `upstreamError` alone can be set while every quote
     * still came back — a partial retry, a cached id lookup — and that read is
     * fine. It is only an outage worth flagging when something the user owns
     * actually went unpriced as a result, which is what the flag records.
     */
    feedOutage: outageCostAPrice,
    pricedAt: new Date().toISOString(),
  };
}

/**
 * Upsert today's history point. Idempotent: called from the cron and
 * (throttled) whenever the dashboard is read, so history accrues even if the
 * app sleeps between cron ticks.
 */
export async function recordSnapshot(owner: Owner, snapshot: PortfolioSnapshot) {
  /*
   * Never write a degraded read into history.
   *
   * Observed live: two consecutive days recorded `crypto: 0` because CoinGecko
   * was rate-limiting during the snapshot, which drew a total collapse on the
   * timeline that never happened. The dashboard can show a partial number for a
   * minute — the per-row note says why, and the next fetch fixes it — but a
   * history point is permanent and nothing later can tell it apart from a real
   * sell-off. Skipping costs one point out of a series that is upserted per day
   * and retried every few minutes.
   */
  if (snapshot.feedOutage) return;

  if (snapshot.holdings.length === 0) {
    // Don't open the history with a zero point — but if there IS history, a
    // drop to zero is real and should be recorded.
    const existing = await dbSnapshots.countDocuments(owner.filter);
    if (existing === 0) return;
  }

  const takenAt = new Date();
  await dbSnapshots.upsertOne(
    { ...owner.filter, day: dayKey(takenAt) },
    {
      $set: {
        ...owner.stamp,
        takenAt,
        /*
         * Net worth, not gross assets — the river is titled "net worth" and has
         * to be the same number the dashboard headlines. The two are identical
         * for anyone with no debts, which is everyone until they borrow, so no
         * existing series changes meaning. The class stack below still sums to
         * *assets*, and that is intentional: you cannot draw a debt as a slice
         * of what you own. On a day with debt the stack therefore rides above
         * the line, which is the honest picture of a leveraged portfolio.
         */
        totalValue: snapshot.totals.netWorth,
        totalCost: snapshot.totals.cost,
        positions: snapshot.holdings.length,
        byClass: snapshot.byClass.map((slice) => ({
          assetClass: slice.assetClass,
          value: slice.value,
        })),
      },
    }
  );
}

/**
 * Keyed by owner, not a single timestamp: a shared throttle would mean the
 * first user to load the dashboard silences everyone else's history for five
 * minutes. Bounded below so an open signup can't grow it without limit.
 */
const lastRecordedAt = new Map<string, number>();
const RECORD_THROTTLE_MS = 5 * 60 * 1000;
const MAX_TRACKED_OWNERS = 5000;

/** Fire-and-forget recorder for the read path — never blocks the dashboard. */
export function maybeRecordSnapshot(owner: Owner, snapshot: PortfolioSnapshot) {
  // Checked here as well as inside `recordSnapshot`, so a degraded read doesn't
  // burn the throttle window and silence the next five minutes of good ones.
  if (snapshot.feedOutage) return;

  const now = Date.now();
  const key = owner.toString();
  if (now - (lastRecordedAt.get(key) ?? 0) < RECORD_THROTTLE_MS) return;

  if (lastRecordedAt.size > MAX_TRACKED_OWNERS) {
    for (const [k, at] of lastRecordedAt) {
      if (now - at > RECORD_THROTTLE_MS) lastRecordedAt.delete(k);
    }
  }
  lastRecordedAt.set(key, now);

  recordSnapshot(owner, snapshot).catch((error) => {
    console.error('Failed to record portfolio snapshot', error);
  });
}

/**
 * How many composition events the owner caused on each recorded day.
 *
 * Grouped in Mongo rather than in Node because an account of long standing can
 * have thousands of events and the chart needs at most one number per day.
 *
 * `$dateToString` with an explicit UTC timezone, because `dbSnapshots.day` is a
 * UTC day key. Bucketing events in server-local time would slide a late-evening
 * wallet connection onto the wrong day's tick — a mark one day off the action it
 * describes is worse than no mark.
 */
async function readActionDays(
  owner: Owner,
  from: string | undefined,
  to: string | undefined
): Promise<Map<string, number>> {
  if (!from || !to) return new Map();

  const rows = (await dbPortfolioEvents
    .aggregate([
      {
        $match: {
          ...owner.filter,
          createdAt: {
            $gte: new Date(`${from}T00:00:00Z`),
            /* Exclusive upper bound on the day *after* the last one, so events
               later in the final day are counted rather than cut at midnight. */
            $lt: new Date(Date.parse(`${to}T00:00:00Z`) + 86_400_000),
          },
        },
      },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'UTC' } },
          count: { $sum: 1 },
        },
      },
    ])
    .toArray()) as unknown as { _id: string; count: number }[];

  return new Map(rows.map((row) => [row._id, row.count]));
}

export async function readHistory(owner: Owner, range: HistoryRange): Promise<PortfolioHistory> {
  const days = HISTORY_RANGE_DAYS[range];

  const filter: Record<string, unknown> = { ...owner.filter };
  if (days !== null) {
    const from = new Date(Date.now() - (days - 1) * 24 * 60 * 60 * 1000);
    filter.day = { $gte: dayKey(from) };
  }

  const [rows, totalDays] = await Promise.all([
    dbSnapshots.fetch(filter, { sort: { day: 1 }, limit: 400 }),
    dbSnapshots.countDocuments(owner.filter),
  ]);

  /* Owner actions per day, keyed the same way the snapshots are. Read after the
     rows rather than alongside them so the window is exactly the days that came
     back — a fixed date window would count events on days that recorded no
     snapshot, and those have no x position to mark. */
  const actions = await readActionDays(owner, rows.at(0)?.day, rows.at(-1)?.day);

  const classes = ASSET_CLASSES.filter((assetClass) =>
    rows.some((row) => row.byClass.some((s) => s.assetClass === assetClass && s.value > 0))
  );

  const points: HistoryPoint[] = rows.map((row) => {
    const byClass = Object.fromEntries(
      ASSET_CLASSES.map((assetClass) => [
        assetClass,
        row.byClass.find((s) => s.assetClass === assetClass)?.value ?? 0,
      ])
    ) as Record<AssetClass, number>;

    return {
      day: row.day,
      takenAt: row.takenAt.toISOString(),
      totalValue: row.totalValue,
      byClass,
      actions: actions.get(row.day) ?? 0,
    };
  });

  const values = points.map((p) => p.totalValue);
  const first = points.at(0);
  const last = points.at(-1);
  const change = first && last && points.length > 1 ? round(last.totalValue - first.totalValue) : null;

  return {
    range,
    points,
    classes,
    low: values.length ? Math.min(...values) : 0,
    high: values.length ? Math.max(...values) : 0,
    change,
    changePct:
      change !== null && first && first.totalValue > 0
        ? round((change / first.totalValue) * 100)
        : null,
    totalDays,
  };
}
