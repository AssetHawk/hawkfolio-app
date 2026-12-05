import z from 'zod';
import QRCode from 'qrcode';
import { time } from 'modelence';
import { Module, ObjectId, consumeRateLimit, getConfig, type UserInfo } from 'modelence/server';
import {
  ASSET_CLASSES,
  HISTORY_RANGES,
  PRICE_MODES,
  WALLET_CHAINS,
  WALLET_CHAIN_META,
  isLumpSumClass,
  type AccrualForecast,
  type AssetChartResult,
  type EthereumDefiOverview,
  type FlareStakingOverview,
  type NftCollectionPieces,
  type NftGallery,
  type PortfolioHistory,
  type PortfolioSnapshot,
  type WalletSummary,
  type XprDefiOverview,
  type XrpDefiOverview,
} from '@/shared/portfolio';
import {
  EXCHANGES,
  EXCHANGE_META,
  isOAuthExchange,
  type ExchangeId,
  type ExchangeOAuthSetup,
  type ExchangeSummary,
} from '@/shared/exchanges';
import { CLAIM_MODES, type ClaimsPage } from '@/shared/claims';
import { BASIS_METHODS, type BasisPage } from '@/shared/costBasis';
import type { PnlPage } from '@/shared/pnl';
import type { CompositionEvent } from '@/shared/portfolioEvents';
import type { Briefing } from '@/shared/briefing';
import type { IdleSpotlight } from '@/shared/idleCapital';
import type { DefiSnapshot } from '@/shared/defiSnapshot';
import { MILESTONE_TYPES, type MilestoneType } from '@/shared/milestones';
import { POSITION_CATEGORIES, POSITION_STATUSES, type PositionsPage } from '@/shared/positions';
import { LEDGER_KINDS, type LedgerPage } from '@/shared/ledger';
import type { AlertSettings } from '@/shared/alerts';
import { DISPLAY_CURRENCIES, type FxRate } from '@/shared/currency';
import { EXPORT_DATASETS, EXPORT_FORMATS, type ExportResult } from '@/shared/ledgerExport';
import { buildDataExport, deleteAccount, type DataExport, type DeletionReceipt } from './account';
import { fetchAssetChart } from './chart';
import { confirmMilestone, pendingMilestone } from './milestones';
import {
  acknowledgeCompositionEvents,
  commitComposition,
  compositionBefore,
  pendingCompositionEvent,
} from './events';
import { confirmBriefing, readBriefing } from './briefing';
import { readClaims } from './claims';
import {
  alertRecipient,
  readAlertPrefs,
  saveAlertPrefs,
  runScheduledAlerts,
  sendAlertEmail,
  type AlertSendResult,
} from './alerts';
import { readCostBasis } from './costBasis';
import { readDisplayFx, saveDisplayCurrency } from './displayPrefs';
import { readPnl } from './pnl';
import { readPositions } from './positions';
import { buildExport } from './ledgerExport';
import {
  dbCoinIds,
  dbCoinLogos,
  dbDailyPrices,
  dbDefiSnapshots,
  dbDisplayPrefs,
  dbExchanges,
  dbFlareSnapshots,
  dbHoldings,
  dbLedgerEntries,
  dbLiabilities,
  dbMilestones,
  dbNftCollections,
  dbNftFavourites,
  dbNotificationPrefs,
  dbPoolPriceDays,
  dbPortfolioEvents,
  dbSentAlerts,
  dbSnapshots,
  dbTwoFactor,
  dbTwoFactorSessions,
  dbWalletNftPieces,
  dbWalletNfts,
  dbWallets,
} from './db';
import {
  beginExchangeOAuth,
  completeExchangeOAuth,
  connectExchange,
  listExchangeSummaries,
  removeExchange,
  syncAllExchanges,
  syncExchange,
} from './exchanges';
import { coinbaseRedirectUri, isCoinbaseOAuthConfigured } from './exchanges/coinbaseOAuth';
import { isUpholdConfigured, upholdRedirectUri } from './exchanges/uphold';
import { isEncryptionConfigured } from './secrets';
import { readEthereumDefi } from './aave';
import { readFlareStaking } from './flare';
import { ingestEthereumLedger } from './ethereumLedger';
import { ingestFlareLedger } from './flareLedger';
import { ingestXrplLedger } from './xrplLedger';
import { deleteLedgerForWallet, readLedger, readLedgerYears, updateLedgerEntry } from './ledger';
import { buildGallery, resolveCollections, toSlug } from './nft';
import { readNftFavourites, toggleNftFavourite } from './nftFavourites';
import { readNftCollectionPieces, resolveNftPieceArt } from './nftPieces';
import { Owner, requireOwner } from './owner';
import { readXprDefi } from './protonLoan';
import { readXrpDefi } from './xrplAmm';
import {
  beginTwoFactorEnrollment,
  confirmTwoFactorEnrollment,
  disableTwoFactor,
  getTwoFactorStatus,
  regenerateTwoFactorRecoveryCodes,
  requireUserId,
  verifyTwoFactorChallenge,
  type ChallengeOutcome,
  type SessionRef,
  type TwoFactorStatus,
} from './twoFactor';
import { refreshNftFloors } from './nftFloors';
import {
  hideWalletNftsWithoutArt,
  resolveWalletNftArt,
  setWalletNftHidden,
  setWalletNftValue,
  showAllWalletNfts,
} from './walletNfts';
import { readAccrualForecast } from './accrual';
import { readIdleSpotlight } from './idle';
import { getDefiSnapshot } from './defiSnapshot';
import { computePortfolio, maybeRecordSnapshot, readHistory, recordSnapshot } from './snapshot';
import {
  isValidAddress,
  listWalletSummaries,
  normalizeAddress,
  removeWallet,
  renameWallet,
  syncAllWallets,
  syncWallet,
} from './wallets';

const holdingInput = z.object({
  assetClass: z.enum(ASSET_CLASSES),
  // Generous enough for an OpenSea collection slug, which shares this field
  // with tickers and can run long ('chromie-squiggle-by-snowfro').
  symbol: z.string().trim().min(1).max(64),
  name: z.string().trim().max(80).optional(),
  quantity: z.number().finite().positive(),
  unitCost: z.number().finite().nonnegative().optional(),
  priceMode: z.enum(PRICE_MODES),
  manualPrice: z.number().finite().nonnegative().optional(),
  /**
   * The date the manual value was true on, `YYYY-MM-DD`.
   *
   * Optional rather than required: every row written before this field existed
   * did without one, and a mandatory date is one more obstacle between a user
   * and recording an asset whose value they already know.
   */
  valuedAt: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  /**
   * Life cover, USD. Accepted on any class here and written on none but
   * `insurance` — the class picker is right beside the field, so a mismatch is
   * a UI bug rather than something worth failing a user's entry over.
   */
  deathBenefit: z.number().finite().nonnegative().optional(),
});

/**
 * Editing a holding is deliberately **not** `holdingInput` with everything
 * optional.
 *
 * `assetClass` and `symbol` are identity, not attributes: turning AAPL into BTC
 * in place would silently rewrite what every historical snapshot was measuring,
 * and the row's cached `feedId` would still point at the old asset. Changing
 * those means deleting the position and adding the real one. What's editable
 * here is what the user can genuinely be wrong about — how much they hold, what
 * they paid, what to call it, and how it's priced.
 *
 * `null` is meaningful and distinct from omitted: it clears a value (drop the
 * cost basis) where omitting leaves it alone.
 */
const holdingEdit = z.object({
  id: z.string().length(24),
  name: z.string().trim().max(80).optional(),
  quantity: z.number().finite().positive().optional(),
  unitCost: z.number().finite().nonnegative().nullable().optional(),
  priceMode: z.enum(PRICE_MODES).optional(),
  manualPrice: z.number().finite().nonnegative().optional(),
  /**
   * When the value was last true. Nullable for the same reason `unitCost` is:
   * a user who no longer stands behind the date should be able to take it off
   * rather than be forced to pick a replacement they'd be making up.
   */
  valuedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  /** Life cover. `null` clears it — a policy can lapse. */
  deathBenefit: z.number().finite().nonnegative().nullable().optional(),
});

/**
 * A debt the app cannot read for itself — a mortgage, a car loan.
 *
 * A flat dollar amount rather than quantity × price, because that is what a
 * mortgage is. There is no `assetClass` and no `symbol` to choose: a debt is
 * not a slice of anything you own, and offering a class picker here would
 * suggest it might turn up in the allocation ring, which it never will.
 */
const manualLiabilityInput = z.object({
  name: z.string().trim().min(1).max(80),
  amount: z.number().finite().positive(),
  /** Who it is owed to. Optional — the balance is the part that matters. */
  lender: z.string().trim().max(60).optional(),
  valuedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

/** As above, every field optional, and `valuedAt: null` clears the date. */
const manualLiabilityEdit = z.object({
  id: z.string().length(24),
  name: z.string().trim().max(80).optional(),
  amount: z.number().finite().positive().optional(),
  lender: z.string().trim().max(60).optional(),
  valuedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});

const walletInput = z.object({
  chain: z.enum(WALLET_CHAINS),
  address: z.string().trim().min(1).max(120),
  label: z.string().trim().max(40).optional(),
  /**
   * Sibling addresses of the same HD account, from a WalletConnect
   * `getAccountAddresses` response. Only Bitcoin sends these.
   *
   * Capped at 40 because the bip122 spec caps what a wallet may return: fewer
   * than 20 unused receive and change addresses, plus those holding UTXOs. A
   * client claiming hundreds is not a wallet, and each one costs an explorer
   * lookup on every sync.
   */
  watchedAddresses: z.array(z.string().trim().min(1).max(120)).max(40).optional(),
});

/**
 * Credentials arrive as a bag of strings, validated per exchange by the adapter
 * rather than here.
 *
 * A per-exchange Zod shape would be nicer, but the field set lives in
 * `EXCHANGE_META` so the form can render it, and duplicating it as a schema
 * means two lists to keep in sync. What this *does* enforce is the shape that
 * matters for safety: string keys, string values, bounded length. A 200 KB
 * "private key" is not a private key, and the bound stops one being sealed and
 * stored.
 *
 * Note there is no `.strict()` equivalent to drop unknown keys — unknown keys
 * are harmless here because the adapter reads only the fields it names, and
 * everything else is simply encrypted and ignored.
 */
const exchangeCredentialsInput = z.record(z.string().min(1).max(64), z.string().min(1).max(8192));

const exchangeConnectInput = z.object({
  exchange: z.enum(EXCHANGES),
  label: z.string().trim().max(40).optional(),
  credentials: exchangeCredentialsInput,
});

/**
 * Ledger filters arrive from the URL-ish state of the history page, so every
 * field is nullable rather than optional — the page always sends the whole
 * shape and clears a filter by sending `null`, which is easier to reason about
 * than presence/absence.
 *
 * `limit` is capped at 200 because the page renders every row it receives;
 * the client asks for 50.
 */
const ledgerQueryInput = z.object({
  chain: z.string().trim().max(24).nullable().default(null),
  walletId: z.string().length(24).nullable().default(null),
  kind: z.enum(LEDGER_KINDS).nullable().default(null),
  search: z.string().trim().max(120).nullable().default(null),
  from: z.string().trim().max(32).nullable().default(null),
  to: z.string().trim().max(32).nullable().default(null),
  limit: z.number().int().min(1).max(200).default(50),
  offset: z.number().int().min(0).max(100000).default(0),
});

/**
 * The claims view's filters. `limit` is higher than the ledger's because a
 * claims row is a single line rather than an expandable card, and the summary
 * above it is computed over the whole filtered set regardless of the page.
 */
const claimsQueryInput = z.object({
  year: z.number().int().min(2009).max(2100).nullable().default(null),
  mode: z.enum(CLAIM_MODES).nullable().default(null),
  walletId: z.string().length(24).nullable().default(null),
  search: z.string().trim().max(120).nullable().default(null),
  limit: z.number().int().min(1).max(200).default(100),
  offset: z.number().int().min(0).max(100000).default(0),
});

/**
 * The cost-basis view's filters.
 *
 * `method` is an input rather than a stored preference on purpose: the whole
 * point of the page is comparing what each method would produce, and a sticky
 * setting would let someone read a number under one method having last chosen
 * another.
 */
const costBasisQueryInput = z.object({
  method: z.enum(BASIS_METHODS).default('fifo'),
  walletId: z.string().length(24).nullable().default(null),
  symbol: z.string().trim().max(32).nullable().default(null),
  search: z.string().trim().max(120).nullable().default(null),
  term: z.enum(['long', 'short']).nullable().default(null),
  limit: z.number().int().min(1).max(500).default(100),
  offset: z.number().int().min(0).max(100000).default(0),
});

/**
 * The gains-and-income view's filters.
 *
 * Deliberately three fields. Everything else this page could filter by — wallet,
 * token, event type — already exists on `/history` and `/basis`, and the point of
 * this one is the totals. A filter set rich enough to slice the totals would
 * produce numbers that no longer match the pages they summarise, which is exactly
 * what this page exists to avoid.
 */
const pnlQueryInput = z.object({
  year: z.number().int().min(2009).max(2100).nullable().default(null),
  method: z.enum(BASIS_METHODS).default('fifo'),
  losersOnly: z.boolean().default(false),
});

/**
 * The position-history filters.
 *
 * No date range on purpose. A position is a span, not a moment: filtering to
 * 2024 would have to decide whether a pool entered in 2023 and exited in 2025
 * belongs in it, and every available answer is wrong for some reader. Status
 * covers the question people actually ask of this page — "what am I still in?"
 */
const positionsQueryInput = z.object({
  status: z.enum(POSITION_STATUSES).nullable().default(null),
  category: z.enum(POSITION_CATEGORIES).nullable().default(null),
  chain: z.string().trim().max(32).nullable().default(null),
});

/**
 * What to export.
 *
 * `datasets` is a list rather than one value so "everything as JSON" is a
 * single request instead of six, and so a combined CSV set needs no new
 * endpoint later. The enum bounds it, so an unknown name is rejected before any
 * reader runs.
 */
const exportQueryInput = z.object({
  datasets: z.array(z.enum(EXPORT_DATASETS)).min(1).max(EXPORT_DATASETS.length),
  format: z.enum(EXPORT_FORMATS).default('csv'),
  method: z.enum(BASIS_METHODS).default('fifo'),
  year: z.number().int().min(2009).max(2100).nullable().default(null),
});

const ledgerEditInput = z.object({
  id: z.string().length(24),
  userLabel: z.string().trim().max(120).nullable().optional(),
  kindOverride: z.enum(LEDGER_KINDS).nullable().optional(),
  internalTransfer: z.boolean().optional(),
});

/** `9WzDXw…AWWM` — enough to recognize an address without pasting the whole thing. */
function defaultWalletLabel(address: string) {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/**
 * Every method in this module signs in through here. Written out as a type so
 * the context can't be quietly widened to something that lets `user` be absent
 * without anyone noticing.
 */
type Ctx = { user: UserInfo | null; session?: SessionRef | null };

export default new Module('portfolio', {
  configSchema: {
    /**
     * Optional Twelve Data key. Equities and ETFs already price keylessly via
     * Nasdaq (with Yahoo behind it); setting this promotes Twelve Data to the
     * primary feed, trading undocumented endpoints for a contractual one and
     * collapsing N per-symbol requests into a single batch. Not required — see
     * `fetchStockQuotes` in `prices.ts`.
     */
    twelveDataApiKey: {
      type: 'secret',
      default: '',
      isPublic: false,
    },
    /**
     * The one-time mark animation for a crossed milestone (see
     * `shared/milestones.ts`). The feature flag the brief asked for: with this
     * false, `getMilestone` returns null without reading anything, so nothing is
     * claimed and nothing is spent while it is off.
     *
     * `isPublic` is unnecessary — the client never asks, it just gets null — so
     * this stays server-side.
     */
    milestoneMoments: {
      type: 'boolean',
      default: true,
      isPublic: false,
    },
    /** Optional CoinGecko demo key: higher rate limits, not required. */
    coinGeckoApiKey: {
      type: 'secret',
      default: '',
      isPublic: false,
    },
    /**
     * Optional OpenSea key for NFT collection artwork. Without it we can still
     * read collections that OpenSea's public CDN happens to have cached, which
     * covers popular collections but not reliably — see `nft.ts`.
     */
    openSeaApiKey: {
      type: 'secret',
      default: '',
      isPublic: false,
    },
    /**
     * Master key for encrypting exchange API credentials at rest.
     *
     * **Required before any exchange can be connected** — with it unset,
     * connecting throws rather than falling back to storing plaintext. Generate
     * with `openssl rand -base64 32` and paste the result.
     *
     * Per environment, which is the point: sandbox credentials cannot be
     * decrypted with the production key. Changing it makes every already-stored
     * credential unreadable and every connection need reconnecting — the format
     * carries a version tag so a future rotation can be done properly, but
     * editing this field is not that rotation.
     */
    exchangeEncryptionKey: {
      type: 'secret',
      default: '',
      isPublic: false,
    },
    /**
     * Serve fixture responses instead of calling exchanges. Lets the whole
     * connect → sync → display flow be exercised without live API keys.
     * `isPublic` so the UI can say so out loud — a mock balance that looks real
     * is worse than no balance.
     */
    exchangeMockMode: {
      type: 'boolean',
      default: false,
      isPublic: true,
    },
    /**
     * OAuth application credentials, per exchange.
     *
     * Both live exchanges are connected by OAuth, and an OAuth grant requires an
     * application registered by the operator of this app rather than by each
     * user. So these four values are what turn the two connect buttons on for
     * everybody; there is no per-user setup step at all.
     *
     * Uphold has no alternative: its personal access tokens carry full account
     * access and bypass two-factor authentication, so the only read-only
     * credential it offers is a grant. Coinbase does have a key path, and it is
     * deliberately retired — see `src/shared/exchanges.ts`.
     *
     * All four are blank by default, and each connect button says so rather than
     * sending anyone to a broken authorization page. A client id is public by
     * necessity (it appears in the authorization URL in the user's own address
     * bar); a secret never leaves the server.
     */
    upholdClientId: {
      type: 'string',
      default: '',
      isPublic: false,
    },
    upholdClientSecret: {
      type: 'secret',
      default: '',
      isPublic: false,
    },
    coinbaseClientId: {
      type: 'string',
      default: '',
      isPublic: false,
    },
    coinbaseClientSecret: {
      type: 'secret',
      default: '',
      isPublic: false,
    },
    /**
     * Reown (WalletConnect) project id, used to pair with a Bitcoin wallet and
     * read the addresses of its HD account.
     *
     * Not a secret — it travels to the public relay in every pairing URI, and
     * anyone who opens the QR code sees it. It is still declared private here
     * because this app has no client-side config reader: the client learns it
     * from `getWalletConnectSetup`, the same readiness-query pattern the OAuth
     * client ids use.
     *
     * Blank by default, and the connect button says so rather than opening a
     * pairing that can never complete.
     */
    walletConnectProjectId: {
      type: 'string',
      default: '',
      isPublic: false,
    },
    /*
     * `legacyOwnerEmail` used to live here, alongside `legacy.ts`, and handed
     * every unowned row to whoever logged in with a matching address. Both are
     * gone: adoption has run, zero orphaned rows remain, and leaving a
     * mechanism like that wired into the login hook means any future bug that
     * produces an unowned row silently gifts it to one configured address.
     */
  },

  stores: [
    dbCoinIds,
    dbCoinLogos,
    dbDailyPrices,
    dbDefiSnapshots,
    dbDisplayPrefs,
    dbExchanges,
    dbFlareSnapshots,
    dbHoldings,
    dbLedgerEntries,
    dbLiabilities,
    dbMilestones,
    dbNftCollections,
    dbNftFavourites,
    dbNotificationPrefs,
    dbPoolPriceDays,
    dbPortfolioEvents,
    dbSentAlerts,
    dbSnapshots,
    dbTwoFactor,
    dbTwoFactorSessions,
    dbWalletNftPieces,
    dbWalletNfts,
    dbWallets,
  ],

  queries: {
    /**
     * The single read the dashboard needs: every holding priced, plus totals
     * and per-class allocation derived server-side so the client never has to
     * reconcile three different data shapes.
     *
     * Also lands today's history point (throttled, off the response path) so
     * the net worth flight path fills in even when the app sleeps between cron ticks.
     */
    async getPortfolio(_args: unknown, ctx: Ctx): Promise<PortfolioSnapshot> {
      const owner = await requireOwner(ctx);
      const snapshot = await computePortfolio(owner);
      maybeRecordSnapshot(owner, snapshot);
      return snapshot;
    },

    /**
     * A milestone to celebrate right now, or null — which is the answer almost
     * every time this is called.
     *
     * Reading does **not** claim it. `confirmMilestone` is what spends it, called
     * once the animation has actually begun playing on a visible page — otherwise
     * a background tab or an interrupted render silently consumes a once-ever
     * moment, which is exactly what happened before. See `milestones.ts`.
     */
    async getMilestone(_args: unknown, ctx: Ctx): Promise<MilestoneType | null> {
      const owner = await requireOwner(ctx);
      return pendingMilestone(owner);
    },

    /**
     * The one composition change worth marking, or null.
     *
     * Kept out of `getPortfolio` deliberately. That response is the portfolio,
     * polled every 90 seconds by several components; this is a one-shot moment
     * whose read has a side effect (older rows get acknowledged). Folding a
     * consuming read into a cacheable one would make the chip fire or vanish
     * depending on which component's refetch won.
     */
    async getCompositionEvent(_args: unknown, ctx: Ctx): Promise<CompositionEvent | null> {
      const owner = await requireOwner(ctx);
      return pendingCompositionEvent(owner);
    },

    /**
     * What changed about what you own since this app last said, or null.
     *
     * Also kept out of `getPortfolio`, and for a sharper reason than the chip
     * above: this answer is *stateful across visits*. A briefing riding along
     * on the polled portfolio read would be rebuilt every 90 seconds and would
     * keep looking new long after it had been read.
     *
     * Reads recorded events only — no chain, no price feed — because it runs
     * on dashboard first paint and must never be what makes first paint wait.
     */
    async getBriefing(_args: unknown, ctx: Ctx): Promise<Briefing | null> {
      const owner = await requireOwner(ctx);
      return readBriefing(owner, await readDisplayFx(owner));
    },

    /** Daily net worth, split by class — the net worth flight path's data. */
    async getHistory(args: unknown, ctx: Ctx): Promise<PortfolioHistory> {
      const owner = await requireOwner(ctx);
      const { range } = z
        .object({ range: z.enum(HISTORY_RANGES).default('30d') })
        .parse(args ?? {});
      return readHistory(owner, range);
    },

    /**
     * Measured accrual and its projection, or null when there is not enough
     * recorded history to state a rate.
     *
     * Separate from `getHistory` because it is a different subject, not a
     * different view of the same one: that series is net worth, which moves with
     * the market, and this one is tokens arriving, which does not. See
     * `accrual.ts` for why the two are never added together.
     */
    async getAccrualForecast(_args: unknown, ctx: Ctx): Promise<AccrualForecast | null> {
      const owner = await requireOwner(ctx);
      return readAccrualForecast(owner);
    },

    /**
     * Capital that is measurably earning nothing, and what moving it is worth at
     * the owner's own measured rate. An empty `contacts` list is the normal,
     * expected answer for a healthy portfolio — see `shared/idleCapital.ts`.
     */
    async getIdleCapital(_args: unknown, ctx: Ctx): Promise<IdleSpotlight> {
      const owner = await requireOwner(ctx);
      return readIdleSpotlight(owner);
    },

    /**
     * The DeFi footprint per chain, and the conditions worth acting on.
     *
     * Its own query, not part of `getPortfolio`: this one fans out to four chains
     * and is the slowest read on the overview, so folding it into the response
     * every component waits on would make the whole page arrive at the speed of
     * the least reliable RPC node. `chains` is empty for an owner with no DeFi
     * positions, and the section renders nothing at all in that case.
     */
    async getDefiSnapshot(_args: unknown, ctx: Ctx): Promise<DefiSnapshot> {
      const owner = await requireOwner(ctx);
      return getDefiSnapshot(owner);
    },

    /**
     * Connected wallets with the value their rows currently contribute. Values
     * come from the same priced snapshot the dashboard uses, so the two can
     * never disagree.
     */
    async getWallets(_args: unknown, ctx: Ctx): Promise<WalletSummary[]> {
      const owner = await requireOwner(ctx);
      const snapshot = await computePortfolio(owner);

      const rollup = new Map<string, { value: number | null; positions: number }>();
      for (const holding of snapshot.holdings) {
        if (!holding.walletId) continue;
        const current = rollup.get(holding.walletId) ?? { value: null, positions: 0 };
        rollup.set(holding.walletId, {
          positions: current.positions + 1,
          value: holding.value === null ? current.value : (current.value ?? 0) + holding.value,
        });
      }

      return listWalletSummaries(owner, rollup);
    },

    /**
     * Whether a Bitcoin wallet can be paired over WalletConnect, and the project
     * id needed to do it.
     *
     * Setup state, not user data — but still behind `requireOwner`, because only
     * a signed-in owner has anything to add a wallet to. `null` rather than an
     * empty string when unconfigured, so the client cannot accidentally open a
     * pairing with a blank id and hang on a relay that rejects it.
     */
    async getWalletConnectSetup(_args: unknown, ctx: Ctx): Promise<{ projectId: string | null }> {
      await requireOwner(ctx);
      const projectId = String(getConfig('portfolio.walletConnectProjectId') ?? '').trim();
      return { projectId: projectId || null };
    },

    /**
     * Connected exchanges, with the value their rows contribute — same rollup
     * shape as `getWallets`, from the same priced snapshot, so the two pages
     * can never quote different numbers for the same holding.
     *
     * `encryptionReady` rides along because the answer changes what the page
     * shows: with no master key configured, the connect form is disabled and
     * explains why, rather than accepting a key and failing on submit.
     */
    async getExchanges(
      _args: unknown,
      ctx: Ctx,
    ): Promise<{
      connections: ExchangeSummary[];
      encryptionReady: boolean;
      oauthSetup: Partial<Record<ExchangeId, ExchangeOAuthSetup>>;
    }> {
      const owner = await requireOwner(ctx);
      const snapshot = await computePortfolio(owner);

      const rollup = new Map<string, { value: number | null; positions: number }>();
      for (const holding of snapshot.holdings) {
        if (!holding.exchangeId) continue;
        const current = rollup.get(holding.exchangeId) ?? { value: null, positions: 0 };
        rollup.set(holding.exchangeId, {
          positions: current.positions + 1,
          value: holding.value === null ? current.value : (current.value ?? 0) + holding.value,
        });
      }

      return {
        connections: await listExchangeSummaries(owner, rollup),
        encryptionReady: isEncryptionConfigured(),
        // Setup state, not user data: whether an OAuth application exists to
        // authorize against, and the exact redirect URI its registration needs.
        // Keyed by exchange because the two are registered independently and
        // one being unconfigured must not disable the other.
        oauthSetup: {
          coinbase: { ready: isCoinbaseOAuthConfigured(), redirectUri: coinbaseRedirectUri() },
          uphold: { ready: isUpholdConfigured(), redirectUri: upholdRedirectUri() },
        },
      };
    },

    /**
     * NFT holdings as a wall of artwork, ordered by value. Reads cached art
     * only — resolving it is a mutation, so opening this page never waits on
     * (or hammers) a third-party API.
     */
    async getGallery(_args: unknown, ctx: Ctx): Promise<NftGallery> {
      return buildGallery(await requireOwner(ctx));
    },

    /**
     * One wallet-discovered collection opened up: every individual piece of it
     * the wallet holds.
     *
     * Unlike `getGallery` this *does* hit the chain — one `account_nfts` page on
     * XRPL, one indexer call on XPR — because which pieces are held changes the
     * moment one is sold, and a cached list would show the user something they no
     * longer own. Artwork is still read from cache only; resolving it is a
     * mutation. See `nftPieces.ts`.
     */
    async getNftCollectionPieces(args: unknown, ctx: Ctx): Promise<NftCollectionPieces> {
      const owner = await requireOwner(ctx);
      const { collectionId } = z.object({ collectionId: z.string() }).parse(args);
      return readNftCollectionPieces(owner, collectionId);
    },

    /**
     * Which pieces in one collection the owner has picked out.
     *
     * Its own query rather than a field on the piece list, because that list
     * costs a chain read and this one costs an index hit. Tapping a heart
     * should not re-read the ledger.
     */
    async getNftFavourites(args: unknown, ctx: Ctx): Promise<string[]> {
      const owner = await requireOwner(ctx);
      const { collectionId } = z.object({ collectionId: z.string() }).parse(args);
      return readNftFavourites(owner, collectionId);
    },

    /**
     * Recent price history for one holding, fetched on demand when its detail
     * panel opens — never on the dashboard's hot path, since it is ~30 KB per
     * asset and nobody looks at all of them at once.
     *
     * Takes a holding id rather than a raw symbol on purpose: the id is scoped
     * to the owner, so this can't be used to enumerate arbitrary tickers, and it
     * carries the cached `feedId` that says *which* coin a ticker means.
     */
    async getAssetChart(args: unknown, ctx: Ctx): Promise<AssetChartResult> {
      const owner = await requireOwner(ctx);
      const { id } = z.object({ id: z.string().length(24) }).parse(args);

      const holding = await dbHoldings.findOne({ _id: new ObjectId(id), ...owner.filter });
      if (!holding) throw new Error('Holding not found');

      return fetchAssetChart({
        assetClass: holding.assetClass,
        symbol: holding.symbol,
        feedId: holding.feedId,
        isManualPriced: holding.priceMode === 'manual',
      });
    },

    /**
     * What every connected Flare address is *doing* — wrapped, delegated,
     * liquid-staked, bonded, or idle.
     *
     * Read straight from the chain on every call rather than from a store: a
     * delegation the user changed ten minutes ago has to show as changed, and
     * a cached delegation is a wrong one. The client caches instead.
     */
    async getFlareStaking(_args: unknown, ctx: Ctx): Promise<FlareStakingOverview> {
      return readFlareStaking(await requireOwner(ctx));
    },

    /**
     * Proton Loan positions for every connected XPR account — deposits, debts,
     * and how close the two are to each other.
     *
     * Uncached for the same reason as the Flare read, only more so: this one
     * returns a health factor, and a stale health factor is the single most
     * dangerous number this app could print.
     */
    async getXprDefi(_args: unknown, ctx: Ctx): Promise<XprDefiOverview> {
      return readXprDefi(await requireOwner(ctx));
    },

    /**
     * XRPL AMM liquidity positions for every connected XRP account.
     *
     * Uncached like the other two. A pool's composition changes with every
     * swap made against it, so what is cached is not a slightly old answer —
     * it is a pool that no longer exists in that shape.
     */
    async getXrpDefi(_args: unknown, ctx: Ctx): Promise<XrpDefiOverview> {
      return readXrpDefi(await requireOwner(ctx));
    },

    /**
     * Aave v3 positions for every connected Ethereum address.
     *
     * Uncached, like the three above, and for the sharpest version of the same
     * reason: this one carries a health factor. It is also the only one of the
     * four that quotes a protocol's own oracle rather than Hawkfolio's price
     * feed — the oracle decides liquidation, so it is the only price a health
     * factor can honestly be built on.
     */
    async getEthereumDefi(_args: unknown, ctx: Ctx): Promise<EthereumDefiOverview> {
      return readEthereumDefi(await requireOwner(ctx));
    },

    /* Kinetic lending used to have its own query here. It moved inside
       `getFlareStaking` once the Flare history recorder needed the same
       dollars: a separately-fetched total could be a minute older than the
       footprint it was being added to, and a recorded day would then not match
       anything ever shown. See `FlareStakingOverview.kinetic`. */

    /**
     * Everything stored about the caller, as one JSON document (GDPR Art. 15
     * and 20). A query rather than a mutation because it changes nothing — the
     * client invokes it on demand and turns the result into a download.
     */
    async exportMyData(_args: unknown, ctx: Ctx): Promise<DataExport> {
      return buildDataExport(await requireOwner(ctx));
    },

    /**
     * Whether 2FA is on, and whether *this* session has cleared it.
     *
     * Ungated on purpose — see `requireUserId`. A session sitting at the
     * challenge screen has to be able to ask what it is being challenged for,
     * and the answer reveals nothing an attacker holding the session does not
     * already know.
     */
    async getTwoFactorStatus(_args: unknown, ctx: Ctx): Promise<TwoFactorStatus> {
      return getTwoFactorStatus(requireUserId(ctx), ctx.session ?? null);
    },

    /**
     * Email alert preferences, plus whether there is anywhere to send them.
     *
     * The recipient is returned with the settings rather than fetched
     * separately, because "alerts are on" and "we have a verified address" are
     * one fact to a reader: switching alerts on with nowhere to send them is a
     * setting that silently does nothing, and the form has to be able to say so.
     */
    async getAlertPrefs(_args: unknown, ctx: Ctx): Promise<AlertSettings> {
      const owner = await requireOwner(ctx);
      const [prefs, recipient] = await Promise.all([
        readAlertPrefs(owner),
        alertRecipient(owner),
      ]);
      return { ...prefs, recipient };
    },

    /**
     * The display currency and the rate to apply, in one answer.
     *
     * Ungated by `requireOwner`'s stricter siblings but still owner-scoped: it
     * is the first thing every page waits on, and a currency preference is not
     * a secret. Returns a null `rate` rather than 1 when the feed is down, so
     * the client shows em dashes instead of dollars wearing a euro sign.
     */
    async getDisplayCurrency(_args: unknown, ctx: Ctx): Promise<FxRate> {
      return readDisplayFx(await requireOwner(ctx));
    },

    /**
     * A filtered page of the transaction ledger.
     *
     * Paginated rather than returning everything: an active account can have
     * thousands of Flare rows and history only grows. Filters are applied in the
     * database — see `readLedger`.
     */
    async getLedger(args: unknown, ctx: Ctx): Promise<LedgerPage> {
      const owner = await requireOwner(ctx);
      const input = ledgerQueryInput.parse(args ?? {});
      return readLedger(owner, input);
    },

    /**
     * Reward income, valued at the daily close on the day it was received.
     *
     * Reads the same ledger rows as `getLedger` — no separate ingestion — and
     * adds FMV, the automatic/manual split, and an explicit count of what
     * could not be valued. See `readClaims`.
     */
    async getClaims(args: unknown, ctx: Ctx): Promise<ClaimsPage> {
      const owner = await requireOwner(ctx);
      const input = claimsQueryInput.parse(args ?? {});
      return readClaims(owner, input);
    },

    /**
     * Open cost-basis lots, plus what each accounting method would realise.
     *
     * Replays the whole ledger on every call rather than storing lots — see
     * `readCostBasis` for why a cached lot table is the wrong trade when a
     * single reclassification on the history page invalidates all of it.
     */
    async getCostBasis(args: unknown, ctx: Ctx): Promise<BasisPage> {
      const owner = await requireOwner(ctx);
      const input = costBasisQueryInput.parse(args ?? {});
      return readCostBasis(owner, input);
    },

    /**
     * Realised gains, unrealised gains and reward income, rolled up.
     *
     * Reads nothing the other three pages do not already read — see `readPnl` for
     * why it groups their output instead of recomputing from the ledger.
     */
    async getPnl(args: unknown, ctx: Ctx): Promise<PnlPage> {
      const owner = await requireOwner(ctx);
      const input = pnlQueryInput.parse(args ?? {});
      return readPnl(owner, input);
    },

    /**
     * DeFi positions, open and closed, with their entry and exit events.
     *
     * Groups the ledger by the set of tokens that moved rather than by the
     * contract that moved them — see `positionKey` in `readPositions` for why the
     * counterparty field cannot be used for this.
     */
    async getPositions(args: unknown, ctx: Ctx): Promise<PositionsPage> {
      const owner = await requireOwner(ctx);
      const input = positionsQueryInput.parse(args ?? {});
      return readPositions(owner, input);
    },

    /** Years the export's period picker can offer. See `readLedgerYears`. */
    async getLedgerYears(_args: unknown, ctx: Ctx): Promise<number[]> {
      const owner = await requireOwner(ctx);
      return readLedgerYears(owner);
    },

    /**
     * Serialise the ledger, claims, lots and summaries into files.
     *
     * A query rather than a mutation: it writes nothing. It is nonetheless the
     * heaviest read in the app — up to 50,000 rows plus a full basis replay per
     * method — so it carries its own rate limit. The cost falls on our own
     * database rather than a third party, which is why the allowance is
     * generous compared to the sync buckets.
     *
     * Returns the file contents as strings rather than streaming a download,
     * because the client has to be able to name and save several files from one
     * press without the browser's multi-download blocking getting involved.
     */
    async exportLedger(args: unknown, ctx: Ctx): Promise<ExportResult> {
      const owner = await requireOwner(ctx);
      const input = exportQueryInput.parse(args ?? {});

      await consumeRateLimit({
        bucket: 'ledgerExport',
        type: 'user',
        value: owner.toString(),
        message: 'Too many exports in a row. Please wait a moment and try again.',
      });

      return buildExport(owner, input);
    },
  },

  mutations: {
    /**
     * Pull transaction history for every Ethereum, Flare and XRPL wallet and
     * classify it.
     *
     * A mutation rather than part of the page read because it is slow (several
     * paged upstream calls per address) and writes rows. Making it explicit
     * means opening the history page never blocks on an upstream that may be
     * rate-limiting, and the user can see when it last ran.
     *
     * The chains run sequentially, not in parallel. Ethereum and Flare are two
     * different Blockscout instances and XRPL is unrelated to both, so there is
     * no shared rate limit to respect — but three simultaneous failures would be
     * reported as one opaque error. Run in order, each address reports for
     * itself and a dead upstream on one chain costs nothing on the others.
     */
    async syncLedger(_args: unknown, ctx: Ctx) {
      const owner = await requireOwner(ctx);
      const ethereum = await ingestEthereumLedger(owner);
      const flare = await ingestFlareLedger(owner);
      const xrpl = await ingestXrplLedger(owner);
      const results = [...ethereum, ...flare, ...xrpl];
      return {
        wallets: results.length,
        entries: results.reduce((sum, r) => sum + r.written, 0),
        errors: results.filter((r) => r.error).map((r) => `${r.address}: ${r.error}`),
        /*
         * Which addresses hit the page ceiling. An XRPL account with more than
         * 24,000 transactions stops short, and the honest thing is to say so:
         * a silently partial history produces a cost-basis figure that looks
         * complete and is not.
         */
        truncated: xrpl.filter((r) => r.truncated).map((r) => r.address),
      };
    },

    /**
     * Correct one entry.
     *
     * The user is the authority on what a transaction meant — we can see that
     * tokens moved between two addresses, but only they know whether the far
     * side is also theirs. Every field here survives re-ingest.
     */
    async updateLedgerEntry(args: unknown, ctx: Ctx) {
      const owner = await requireOwner(ctx);
      const input = ledgerEditInput.parse(args);
      await updateLedgerEntry(owner, input.id, input);
      return { ok: true };
    },

    /** Change the display currency. Storage stays in USD regardless. */
    async setDisplayCurrency(args: unknown, ctx: Ctx): Promise<FxRate> {
      const owner = await requireOwner(ctx);
      const { currency } = z
        .object({ currency: z.enum(DISPLAY_CURRENCIES) })
        .parse(args);
      return saveDisplayCurrency(owner, currency);
    },

    /** Store the alert preference. Validated here, not trusted from the form. */
    async saveAlertPrefs(args: unknown, ctx: Ctx): Promise<AlertSettings> {
      const owner = await requireOwner(ctx);
      const input = z
        .object({
          enabled: z.boolean(),
          minSeverity: z.enum(['info', 'warning', 'critical']),
        })
        .parse(args);
      const [prefs, recipient] = await Promise.all([
        saveAlertPrefs(owner, input),
        alertRecipient(owner),
      ]);
      return { ...prefs, recipient };
    },

    /**
     * Send one alert email right now.
     *
     * Exists because an alert the reader has never seen is a promise, not a
     * feature: pressing this is the only way to find out what lands in the inbox,
     * whether the address is right, and whether the severity floor is set where
     * they meant it. Rate-limited because it is an outbound send on request —
     * see the `alertTest` bucket.
     */
    async sendTestAlert(_args: unknown, ctx: Ctx): Promise<AlertSendResult> {
      const owner = await requireOwner(ctx);
      await consumeRateLimit({
        bucket: 'alertTest',
        type: 'user',
        value: owner.toString(),
        message: 'That is a lot of test emails. Please wait a minute and try again.',
      });
      return sendAlertEmail(owner);
    },

    /**
     * Marks an event as shown. Called by the chip once it has finished, so a
     * reload cannot replay it and a second device never sees it.
     */
    async acknowledgeCompositionEvent(args: unknown, ctx: Ctx) {
      const owner = await requireOwner(ctx);
      const { id } = z.object({ id: z.string().length(24) }).parse(args);
      await acknowledgeCompositionEvents(owner, [id]);
      return { ok: true };
    },

    /**
     * Moves the briefing marker, because the line has now actually been
     * rendered on a visible page.
     *
     * The client passes back the `sinceIso` it was served, and the update
     * matches on it. That makes a stale confirmation — a tab that was hidden
     * while another one read and advanced — match nothing instead of rewinding
     * the marker and replaying a briefing that has already been read.
     */
    async confirmBriefing(args: unknown, ctx: Ctx) {
      const owner = await requireOwner(ctx);
      const { sinceIso } = z.object({ sinceIso: z.string().datetime() }).parse(args);
      await confirmBriefing(owner, sinceIso);
      return { ok: true };
    },

    /**
     * Spends a milestone, because the animation has now actually played on a
     * visible page. Only the client knows that, which is why this is a separate
     * call rather than a side effect of `getMilestone`.
     *
     * The type is validated against the closed enumeration, so a client cannot
     * invent a milestone; and the store's unique index means calling this twice
     * writes once.
     */
    async confirmMilestone(args: unknown, ctx: Ctx) {
      const owner = await requireOwner(ctx);
      const { milestoneType } = z
        .object({ milestoneType: z.enum(MILESTONE_TYPES) })
        .parse(args);
      await confirmMilestone(owner, milestoneType);
      return { ok: true };
    },

    async addHolding(args: unknown, ctx: Ctx) {
      const owner = await requireOwner(ctx);
      const input = holdingInput.parse(args);

      if (input.priceMode === 'manual' && typeof input.manualPrice !== 'number') {
        throw new Error('A manual price is required when live pricing is off');
      }
      if (
        input.priceMode === 'live' &&
        input.assetClass !== 'crypto' &&
        input.assetClass !== 'stock'
      ) {
        throw new Error('Live pricing currently supports crypto and stocks only');
      }

      /* Tickers are uppercase by convention and stored that way. The off-chain
         classes have no ticker — their "symbol" is a name like "Maple Street",
         and shouting it would both look wrong and break the brand kit's
         no-ALL-CAPS rule for anything that is really copy. */
      const symbol = isLumpSumClass(input.assetClass)
        ? input.symbol.trim()
        : input.symbol.toUpperCase();
      const now = new Date();
      const before = await compositionBefore(owner);

      const { insertedId } = await dbHoldings.insertOne({
        ...owner.stamp,
        assetClass: input.assetClass,
        symbol,
        name: input.name?.trim() || symbol,
        quantity: input.quantity,
        unitCost: input.unitCost,
        priceMode: input.priceMode,
        manualPrice: input.priceMode === 'manual' ? input.manualPrice : undefined,
        /* Parsed as midday UTC rather than midnight, so a date entered by
           someone west of UTC does not render as the day before. The field is
           a day, not an instant, and this is the cheapest way to keep it one
           through a Date round-trip. */
        valuedAt:
          input.priceMode === 'manual' && input.valuedAt
            ? new Date(`${input.valuedAt}T12:00:00Z`)
            : undefined,
        /* Only a policy can carry cover. Dropped silently on anything else
           rather than stored-and-ignored, so the field can never be read back
           later by something that forgets to check the class. */
        deathBenefit: input.assetClass === 'insurance' ? input.deathBenefit : undefined,
        createdAt: now,
        updatedAt: now,
      });

      // Look up the collection artwork now, so a new NFT lands in the gallery
      // already looking like something. Best-effort: a cold OpenSea cache must
      // never fail the insert of a position the user typed correctly.
      if (input.assetClass === 'nft') {
        await resolveCollections([symbol]).catch((error) => {
          console.warn('[portfolio] artwork lookup failed', (error as Error).message);
        });
      }

      // Reprice immediately so today's river point reflects the new position,
      // and record the arrival so the dashboard can mark it.
      await commitComposition(owner, 'holding_added', before);

      return { id: insertedId.toString() };
    },

    /**
     * Retries artwork for the gallery. Worth exposing as an explicit action
     * rather than something automatic: keyless OpenSea lookups fail because its
     * CDN was cold, not because the slug was wrong, so "try again" genuinely
     * often works — see `nft.ts`.
     */
    async refreshNftArt(_args: unknown, ctx: Ctx) {
      const owner = await requireOwner(ctx);

      // `force: true` bypasses the cache by design, so each press is up to 200
      // real keyless OpenSea requests from the shared server IP. That is the
      // one call in this app most likely to earn a block affecting every user.
      await consumeRateLimit({
        bucket: 'nftArt',
        type: 'user',
        value: owner.toString(),
        message: 'Too many artwork refreshes. Please wait a minute and try again.',
      });

      const rows = await dbHoldings.fetch({ ...owner.filter, assetClass: 'nft' }, { limit: 200 });
      if (rows.length === 0) return { attempted: 0, resolved: 0, failed: 0 };

      // The cache written here is shared, but only slugs this owner holds are
      // ever looked up — nobody can use this to warm or probe someone else's.
      return resolveCollections(
        rows.map((row) => toSlug(row.symbol)),
        { force: true },
      );
    },

    /**
     * Reads names and artwork for wallet-discovered collections from their
     * on-chain metadata links.
     *
     * A separate action from `refreshNftArt` because the source is completely
     * different — IPFS/Arweave rather than OpenSea — and because it's slow:
     * public gateways routinely take seconds or time out, so it works through a
     * batch at a time and reports what's left.
     */
    async resolveSyncedNftArt(args: unknown, ctx: Ctx) {
      const owner = await requireOwner(ctx);

      // Shares the `nftArt` bucket with `refreshNftArt`: two buttons, one pool
      // of public gateways to exhaust, so one budget rather than two.
      await consumeRateLimit({
        bucket: 'nftArt',
        type: 'user',
        value: owner.toString(),
        message: 'Too many artwork lookups. Please wait a minute and try again.',
      });

      const { retryFailed } = z
        .object({ retryFailed: z.boolean().default(false) })
        .parse(args ?? {});
      return resolveWalletNftArt(owner, { force: retryFailed });
    },

    /**
     * The same artwork crawl, but for the individual pieces of one collection.
     *
     * Separate from `resolveSyncedNftArt` because it resolves a different thing:
     * that one finds a picture for the collection as a whole, this one finds each
     * piece's own picture, which is what the detail page shows. XRPL only —
     * XPR pieces arrive with their artwork already attached.
     */
    async resolveNftPieceArtwork(args: unknown, ctx: Ctx) {
      const owner = await requireOwner(ctx);

      // Same `nftArt` bucket as the other two artwork buttons: they all drain
      // the same pool of public IPFS gateways, so they share one budget.
      await consumeRateLimit({
        bucket: 'nftArt',
        type: 'user',
        value: owner.toString(),
        message: 'Too many artwork lookups. Please wait a minute and try again.',
      });

      const { collectionId, retryFailed } = z
        .object({ collectionId: z.string(), retryFailed: z.boolean().default(false) })
        .parse(args ?? {});
      return resolveNftPieceArt(owner, collectionId, { force: retryFailed });
    },

    /**
     * Pick a piece out, or put it back. Returns the state it landed in.
     *
     * No rate limit: it writes one small row the user owns, and the client
     * only fires it on a tap. Nothing here reads a chain or an upstream API.
     */
    async toggleNftFavourite(args: unknown, ctx: Ctx): Promise<{ favourite: boolean }> {
      const owner = await requireOwner(ctx);
      const { collectionId, tokenId } = z
        .object({ collectionId: z.string(), tokenId: z.string().min(1).max(200) })
        .parse(args);
      return toggleNftFavourite(owner, collectionId, tokenId);
    },

    /**
     * Looks up marketplace floor prices for wallet-discovered collections.
     *
     * Separate from the artwork actions because it hits different sources
     * (xrpl.to and atomicmarket, not IPFS or OpenSea) and answers a different
     * question. Batched and resumable: xrpl.to rate-limits hard enough that a
     * cold pass over 39 collections would take a minute and a half, so each
     * press works through a few and reports what's left — see `nftFloors.ts`.
     */
    async refreshNftFloorPrices(args: unknown, ctx: Ctx) {
      const owner = await requireOwner(ctx);

      // Its own bucket rather than sharing `nftArt`: these are different
      // upstreams with their own limits, and exhausting one shouldn't lock the
      // user out of the other.
      await consumeRateLimit({
        bucket: 'nftFloors',
        type: 'user',
        value: owner.toString(),
        message: 'Too many floor-price lookups. Please wait a minute and try again.',
      });

      const { recheckAll } = z.object({ recheckAll: z.boolean().default(false) }).parse(args ?? {});
      return refreshNftFloors(owner, { force: recheckAll });
    },

    /**
     * Records what the user reckons one piece in a synced collection is worth.
     *
     * Their estimate always wins over a discovered floor: the user can see the
     * pieces they actually hold, and a floor is only the cheapest listing in the
     * collection. Like a floor, it deliberately does **not** enter net worth —
     * neither a self-reported number nor one marketplace's lowest ask should
     * move the headline figure. Hence no `recordSnapshot` call here.
     */
    async setSyncedNftValue(args: unknown, ctx: Ctx) {
      const owner = await requireOwner(ctx);
      const { id, unitValue } = z
        .object({
          id: z.string().length(24),
          unitValue: z.number().finite().nonnegative().nullable(),
        })
        .parse(args);

      await setWalletNftValue(owner, id, unitValue);
      return { ok: true };
    },

    /**
     * Puts a synced collection away, or brings it back. Purely a display
     * choice — the row, its pieces and any hand-set value all stay, and a
     * resync won't resurrect it.
     */
    async setSyncedNftHidden(args: unknown, ctx: Ctx) {
      const owner = await requireOwner(ctx);
      const { id, hidden } = z
        .object({ id: z.string().length(24), hidden: z.boolean() })
        .parse(args);

      await setWalletNftHidden(owner, id, hidden);
      return { ok: true };
    },

    /**
     * Bulk "put away everything with no artwork", and its undo. Separate from
     * the per-tile toggle because clicking hide eight times in a row, on
     * collections whose images are permanently gone, is not a reasonable ask.
     */
    async hideSyncedNftsWithoutArt(_args: unknown, ctx: Ctx) {
      return await hideWalletNftsWithoutArt(await requireOwner(ctx));
    },

    async showAllSyncedNfts(_args: unknown, ctx: Ctx) {
      return await showAllWalletNfts(await requireOwner(ctx));
    },

    /**
     * Corrects a position in place.
     *
     * The rule that matters: **a wallet-owned row's quantity is not the user's
     * to edit.** It is read from chain on every sync, so accepting an edit would
     * show a number that silently reverts minutes later — worse than refusing,
     * because the user would trust it. Everything that is genuinely theirs
     * (what they paid, what to call it) stays editable on those rows.
     */
    async updateHolding(args: unknown, ctx: Ctx) {
      const owner = await requireOwner(ctx);
      const input = holdingEdit.parse(args);

      const holding = await dbHoldings.findOne({
        _id: new ObjectId(input.id),
        ...owner.filter,
      });
      if (!holding) throw new Error('Holding not found');

      // Either sync can own a row, and both own it the same way: the source is
      // the truth and the next sync overwrites whatever was typed here.
      const source = holding.walletId ? 'wallet' : holding.exchangeId ? 'exchange' : null;
      const isSynced = source !== null;
      if (isSynced && input.quantity !== undefined && input.quantity !== holding.quantity) {
        throw new Error(
          source === 'wallet'
            ? 'This quantity is read from the wallet on chain — the next sync would undo the change'
            : 'This quantity is read from the connected exchange — the next sync would undo the change',
        );
      }
      if (isSynced && input.priceMode !== undefined && input.priceMode !== holding.priceMode) {
        throw new Error(
          source === 'wallet'
            ? 'Wallet positions are always priced from a live feed'
            : 'Exchange positions are priced by the sync, not by hand',
        );
      }

      const nextMode = input.priceMode ?? holding.priceMode;
      const nextManualPrice = input.manualPrice ?? holding.manualPrice;
      if (nextMode === 'manual' && typeof nextManualPrice !== 'number') {
        throw new Error('A manual price is required when live pricing is off');
      }
      if (
        nextMode === 'live' &&
        holding.assetClass !== 'crypto' &&
        holding.assetClass !== 'stock'
      ) {
        throw new Error('Live pricing currently supports crypto and stocks only');
      }

      const before = await compositionBefore(owner);

      const $set: Record<string, unknown> = { updatedAt: new Date() };
      const $unset: Record<string, ''> = {};

      if (input.name !== undefined) $set.name = input.name || holding.symbol;
      if (input.quantity !== undefined && !isSynced) $set.quantity = input.quantity;
      if (input.unitCost !== undefined) {
        // Explicit null clears the basis; the gain columns then read '—' rather
        // than claiming a 100% gain against a cost of zero.
        if (input.unitCost === null) $unset.unitCost = '';
        else $set.unitCost = input.unitCost;
      }
      if (input.priceMode !== undefined) $set.priceMode = input.priceMode;
      if (nextMode === 'manual') {
        if (typeof nextManualPrice === 'number') $set.manualPrice = nextManualPrice;
        if (input.valuedAt !== undefined) {
          // Midday UTC, matching `addHolding`: a date picked west of UTC must
          // not render as the day before it was chosen.
          if (input.valuedAt === null) $unset.valuedAt = '';
          else $set.valuedAt = new Date(`${input.valuedAt}T12:00:00Z`);
        }
      } else {
        // Leaving a stale manual price behind would quietly resurrect it if the
        // row were ever switched back — and the same goes for the date that
        // said when that price was true.
        $unset.manualPrice = '';
        $unset.valuedAt = '';
      }
      if (input.deathBenefit !== undefined && holding.assetClass === 'insurance') {
        // Null clears: a policy can lapse, or be replaced by one the user has
        // not yet looked up the cover on, and neither should force a guess.
        if (input.deathBenefit === null) $unset.deathBenefit = '';
        else $set.deathBenefit = input.deathBenefit;
      }

      await dbHoldings.updateOne(
        { _id: holding._id },
        Object.keys($unset).length > 0 ? { $set, $unset } : { $set },
      );

      // Reprice straight away so the panel the user is looking at, and today's
      // history point, both reflect the correction. The id is named explicitly:
      // this is the one shape of event where a row changes rather than appears,
      // and `attribute` will not guess at which row that was.
      await commitComposition(owner, 'holding_edited', before, [input.id]);
      return { ok: true };
    },

    async removeHolding(args: unknown, ctx: Ctx) {
      const owner = await requireOwner(ctx);
      const { id } = z.object({ id: z.string().length(24) }).parse(args);

      const holding = await dbHoldings.findOne({ _id: new ObjectId(id), ...owner.filter });
      if (!holding) {
        // Same message whether the row is missing or belongs to someone else.
        // Distinguishing the two would turn this into an oracle for "does this
        // id exist on the platform".
        throw new Error('Holding not found');
      }
      if (holding.walletId) {
        // Deleting it would achieve nothing: the next sync reads the chain and
        // puts it straight back. Disconnect the wallet instead.
        throw new Error('This position comes from a connected wallet — remove the wallet instead');
      }
      if (holding.exchangeId) {
        throw new Error(
          'This position comes from a connected exchange — remove the connection instead',
        );
      }

      const before = await compositionBefore(owner);
      await dbHoldings.deleteOne({ _id: holding._id });
      await commitComposition(owner, 'holding_removed', before);
      return { ok: true };
    },

    /**
     * Records a debt you owe off chain — a mortgage, a car loan, a margin
     * balance held somewhere this app cannot read.
     *
     * It subtracts from net worth and nothing else. It is deliberately **not**
     * attached to a property row: an equity figure per asset is a different
     * feature with its own questions (what happens when the property is sold,
     * what happens when one loan spans two properties), and pretending to
     * answer them with a foreign key would be the expensive kind of wrong.
     *
     * The composition event this ends with will not fire, and that is correct:
     * `census` is a census of *assets*, so a debt leaves it untouched and
     * `attribute` reports no change. What we want from `commitComposition` here
     * is only the half that always runs — the fresh snapshot, so net worth and
     * today's history point reflect the debt immediately.
     */
    async addLiability(args: unknown, ctx: Ctx) {
      const owner = await requireOwner(ctx);
      const input = manualLiabilityInput.parse(args);

      const now = new Date();
      const before = await compositionBefore(owner);

      const { insertedId } = await dbLiabilities.insertOne({
        ...owner.stamp,
        /* Not a token, so not `crypto`. `other` is the honest bucket: this
           field exists to keep the two shapes aligned, and a debt is not a
           slice of the allocation ring under any class. */
        assetClass: 'other',
        symbol: 'USD',
        name: input.name.trim(),
        // Pinned, for the same reason a house's quantity is: `manualAmount` is
        // the money, and the units field would otherwise invite a second,
        // conflicting answer to "how much".
        quantity: 1,
        manualAmount: input.amount,
        protocol: input.lender?.trim() || 'Owed',
        // Midday UTC, as everywhere else a calendar day round-trips a Date.
        valuedAt: input.valuedAt ? new Date(`${input.valuedAt}T12:00:00Z`) : undefined,
        createdAt: now,
        updatedAt: now,
      });

      await commitComposition(owner, 'holding_added', before);
      return { id: insertedId.toString() };
    },

    /**
     * Corrects a hand-entered debt. A mortgage balance is wrong within a month
     * of being typed, so this is not a nicety — a debt you cannot update is a
     * debt you stop trusting, and then a net worth you stop trusting.
     */
    async updateLiability(args: unknown, ctx: Ctx) {
      const owner = await requireOwner(ctx);
      const input = manualLiabilityEdit.parse(args);

      const debt = await dbLiabilities.findOne({ _id: new ObjectId(input.id), ...owner.filter });
      if (!debt) throw new Error('Debt not found');
      if (typeof debt.manualAmount !== 'number') {
        // The next sync reads the chain and overwrites it, so an edit here
        // would look like it worked and then silently revert.
        throw new Error('This debt is read from a connected wallet and cannot be edited by hand');
      }

      const before = await compositionBefore(owner);

      const $set: Record<string, unknown> = { updatedAt: new Date() };
      const $unset: Record<string, ''> = {};
      if (input.name !== undefined) $set.name = input.name || debt.name;
      if (input.amount !== undefined) $set.manualAmount = input.amount;
      if (input.lender !== undefined) $set.protocol = input.lender || 'Owed';
      if (input.valuedAt !== undefined) {
        // Null clears, matching `unitCost` and a holding's `valuedAt`: someone
        // who no longer stands behind the date must be able to drop it rather
        // than invent a replacement.
        if (input.valuedAt === null) $unset.valuedAt = '';
        else $set.valuedAt = new Date(`${input.valuedAt}T12:00:00Z`);
      }

      await dbLiabilities.updateOne(
        { _id: debt._id },
        Object.keys($unset).length > 0 ? { $set, $unset } : { $set },
      );

      await commitComposition(owner, 'holding_edited', before);
      return { ok: true };
    },

    /** Deletes a hand-entered debt. Synced debts go when their wallet does. */
    async removeLiability(args: unknown, ctx: Ctx) {
      const owner = await requireOwner(ctx);
      const { id } = z.object({ id: z.string().length(24) }).parse(args);

      const debt = await dbLiabilities.findOne({ _id: new ObjectId(id), ...owner.filter });
      // Same message for missing and not-yours, so this cannot be used to test
      // whether an id exists on the platform.
      if (!debt) throw new Error('Debt not found');
      if (typeof debt.manualAmount !== 'number') {
        throw new Error('This debt comes from a connected wallet — remove the wallet instead');
      }

      const before = await compositionBefore(owner);
      await dbLiabilities.deleteOne({ _id: debt._id });
      await commitComposition(owner, 'holding_removed', before);
      return { ok: true };
    },

    /**
     * Connects a watch-only address. We validate the address shape and do a
     * first sync inline, so the user finds out immediately whether it reads.
     */
    async addWallet(args: unknown, ctx: Ctx) {
      const owner = await requireOwner(ctx);

      // Connecting runs a full sync inline, so this is a second door onto the
      // same outbound cost as `syncWallet` — an unlimited one would make the
      // limit there pointless.
      await consumeRateLimit({
        bucket: 'walletConnect',
        type: 'user',
        value: owner.toString(),
        message: 'Too many wallets added at once. Please wait a few minutes and try again.',
      });

      const input = walletInput.parse(args);

      // Validate what was actually typed, *then* normalize. On EVM chains the
      // casing is the EIP-55 checksum, so normalizing first would rewrite a
      // typo into a well-formed address and defeat the check.
      if (!isValidAddress(input.chain, input.address)) {
        const meta = WALLET_CHAIN_META[input.chain];
        // Name every form the chain accepts, so a mistyped xpub isn't reported
        // as a bad 'address' the user then hunts for in the wrong place.
        const accepted = meta.addressLabel?.toLowerCase() ?? 'address';
        throw new Error(`That doesn't look like a valid ${meta.label} ${accepted}`);
      }

      // `0xAbC…` and `xdcabc…` are the same account; connecting both would count
      // the same balance twice, so dedupe on the canonical form.
      const address = normalizeAddress(input.chain, input.address);

      // Sibling addresses get the *same* validation as the primary one. They
      // arrive from a wallet over a relay rather than from the address field, and
      // "the wallet said so" is not a reason to skip a checksum — a malformed
      // entry here would be swept into the balance total on every sync.
      const siblings = (input.watchedAddresses ?? []).map((candidate) => {
        if (input.chain !== 'bitcoin') {
          throw new Error('Multi-address wallets are only supported on Bitcoin');
        }
        if (!isValidAddress(input.chain, candidate)) {
          throw new Error(`Your wallet returned an address this app cannot read: ${candidate}`);
        }
        return normalizeAddress(input.chain, candidate);
      });
      // The identifier is itself one of the returned addresses, so drop it here
      // as well as in the reader. Two independent guards against counting one
      // address twice is the right number for the invariant that matters most.
      const watchedAddresses = [...new Set(siblings)].filter((entry) => entry !== address);

      // Scoped: "already connected" means already connected *by you*. Two
      // customers watching the same public address is entirely normal, and
      // rejecting the second would also leak that the first one exists.
      const existing = await dbWallets.findOne({
        ...owner.filter,
        chain: input.chain,
        address,
      });
      if (existing) {
        throw new Error('That address is already connected');
      }

      const { insertedId } = await dbWallets.insertOne({
        ...owner.stamp,
        chain: input.chain,
        address,
        label: input.label?.trim() || defaultWalletLabel(address),
        // Spread rather than assign, so the field stays genuinely absent on
        // every wallet that isn't a WalletConnect session.
        ...(watchedAddresses.length > 0 ? { watchedAddresses } : {}),
        createdAt: new Date(),
      });

      const id = insertedId.toString();
      const before = await compositionBefore(owner);
      // A failed first sync leaves the wallet connected with lastSyncError set —
      // better than discarding an address the user typed correctly because an
      // RPC node happened to be down.
      const result = await syncWallet(owner, id).catch((error) => {
        console.error('[portfolio] first wallet sync failed', (error as Error).message);
        return null;
      });

      if (result) await commitComposition(owner, 'wallet_connected', before);

      return {
        id,
        synced: result !== null,
        ...(result ?? { positions: 0, unknownTokens: 0, nftCollections: 0 }),
      };
    },

    async syncWallet(args: unknown, ctx: Ctx) {
      const owner = await requireOwner(ctx);
      const { id } = z.object({ id: z.string().length(24) }).parse(args);

      // Same reasoning as `syncExchange`, and more pressing. A wallet sync is
      // the heaviest thing this app does — several chain RPC calls, NFT
      // enumeration, then IPFS/indexer lookups — and unlike an exchange key,
      // the budget it spends is *shared*: these are public endpoints hit from
      // one server IP on behalf of every customer. Signup is open, so without a
      // limit a single account can get that IP throttled for everyone.
      await consumeRateLimit({
        bucket: 'walletSync',
        type: 'user',
        value: owner.toString(),
        message: 'Syncing too often. Please wait a moment — the chain nodes rate limit us too.',
      });

      const before = await compositionBefore(owner);
      const result = await syncWallet(owner, id);
      // A sync that re-reads the same positions at new prices records nothing:
      // no position entered or left, so `attribute` reports no change. Only a
      // genuinely new or vanished position earns an event here.
      await commitComposition(owner, 'positions_discovered', before);
      return result;
    },

    /**
     * Renames a connected wallet.
     *
     * No rate limit and no composition event: this writes one string to one row
     * this owner already holds, makes no outbound request, and cannot change a
     * single number in the portfolio.
     */
    async renameWallet(args: unknown, ctx: Ctx) {
      const owner = await requireOwner(ctx);
      const { id, label } = z
        .object({
          id: z.string().length(24),
          // Same bound as the label on `walletInput`, so a wallet can't be
          // renamed to something it could never have been created as.
          label: z.string().trim().min(1).max(40),
        })
        .parse(args);

      await renameWallet(owner, id, label);
      return { ok: true };
    },

    async removeWallet(args: unknown, ctx: Ctx) {
      const owner = await requireOwner(ctx);
      const { id } = z.object({ id: z.string().length(24) }).parse(args);
      const before = await compositionBefore(owner);
      await removeWallet(owner, id);
      // History dies with the wallet — leaving orphaned rows would keep a
      // deleted address visible in the ledger and in every total built on it.
      await deleteLedgerForWallet(owner, id);
      await commitComposition(owner, 'wallet_disconnected', before);
      return { ok: true };
    },

    /**
     * Connects an exchange account: validate the credentials against the live
     * API, then store them sealed, then import balances.
     *
     * Rate limited per user. This mutation makes an outbound authenticated
     * request on demand, and the failure it returns distinguishes "bad key"
     * from "rate limited" — without a limit that's a free credential-testing
     * oracle running on our IP and our reputation with the exchange.
     */
    async connectExchange(args: unknown, ctx: Ctx) {
      const owner = await requireOwner(ctx);

      await consumeRateLimit({
        bucket: 'exchangeConnect',
        type: 'user',
        value: owner.toString(),
        message: 'Too many connection attempts. Please wait a few minutes and try again.',
      });

      const input = exchangeConnectInput.parse(args);
      const meta = EXCHANGE_META[input.exchange];
      if (!meta.live) {
        throw new Error(`${meta.label} support is not ready yet`);
      }
      // An OAuth exchange has no credential a user can type, so a request that
      // carries one is either a stale client or someone trying to plant a token
      // that never went through the authorization flow. Refuse either way.
      if (isOAuthExchange(input.exchange)) {
        throw new Error(
          `${meta.label} is connected by signing in to ${meta.label}, not by pasting a key.`,
        );
      }

      const before = await compositionBefore(owner);
      const id = await connectExchange(owner, {
        exchange: input.exchange,
        label: input.label ?? '',
        credentials: input.credentials,
      });

      // The credentials just validated, so unlike the wallet flow a first-sync
      // failure here is a real surprise. It still must not undo the connection:
      // the key is good, and a transient 500 shouldn't make the user paste a
      // PEM block again.
      const result = await syncExchange(owner, id).catch((error) => {
        console.error('[portfolio] first exchange sync failed', (error as Error).message);
        return null;
      });

      if (result) await commitComposition(owner, 'exchange_connected', before);

      return {
        id,
        synced: result !== null,
        ...(result ?? { positions: 0, skippedAssets: 0 }),
      };
    },

    /**
     * Step one of an OAuth connect: mint a signed state and return the URL to
     * send the browser to. No network call, no write.
     *
     * Shares the `exchangeConnect` bucket with the credential flow on purpose —
     * they are two doors into the same room, and a limit that only guards one
     * of them guards neither.
     */
    async startExchangeOAuth(args: unknown, ctx: Ctx) {
      const owner = await requireOwner(ctx);

      await consumeRateLimit({
        bucket: 'exchangeConnect',
        type: 'user',
        value: owner.toString(),
        message: 'Too many connection attempts. Please wait a few minutes and try again.',
      });

      const input = z
        .object({ exchange: z.enum(EXCHANGES), label: z.string().trim().max(40).optional() })
        .parse(args);

      const meta = EXCHANGE_META[input.exchange];
      if (!meta.live) throw new Error(`${meta.label} support is not ready yet`);

      return beginExchangeOAuth(owner, { exchange: input.exchange, label: input.label ?? '' });
    },

    /**
     * Step two: the browser came back from the exchange. Redeem the code and
     * store the connection.
     *
     * The state parameter carries the user id that started the flow, and
     * `completeExchangeOAuth` refuses to proceed unless it matches the caller —
     * the check that stops one person's exchange account being attached to
     * another person's portfolio.
     */
    async completeExchangeOAuth(args: unknown, ctx: Ctx) {
      const owner = await requireOwner(ctx);

      await consumeRateLimit({
        bucket: 'exchangeConnect',
        type: 'user',
        value: owner.toString(),
        message: 'Too many connection attempts. Please wait a few minutes and try again.',
      });

      const input = z
        .object({
          code: z.string().trim().min(1).max(512),
          state: z.string().trim().min(1).max(2048),
        })
        .parse(args);

      const before = await compositionBefore(owner);
      const { connectionId, exchange } = await completeExchangeOAuth(owner, input);

      // Same reasoning as the credential flow: the token just proved itself, so
      // a first-sync failure is surprising but must not undo a good connection.
      const result = await syncExchange(owner, connectionId).catch((error) => {
        console.error('[portfolio] first exchange sync failed', (error as Error).message);
        return null;
      });

      if (result) await commitComposition(owner, 'exchange_connected', before);

      return {
        id: connectionId,
        exchange,
        synced: result !== null,
        ...(result ?? { positions: 0, skippedAssets: 0 }),
      };
    },

    async syncExchange(args: unknown, ctx: Ctx) {
      const owner = await requireOwner(ctx);
      const { id } = z.object({ id: z.string().length(24) }).parse(args);

      await consumeRateLimit({
        bucket: 'exchangeSync',
        type: 'user',
        value: owner.toString(),
        message: 'Syncing too often. Please wait a moment — exchanges rate limit us too.',
      });

      const before = await compositionBefore(owner);
      const result = await syncExchange(owner, id);
      // Same as the wallet sync: quantities moving is not composition moving.
      await commitComposition(owner, 'positions_discovered', before);
      return result;
    },

    /** Deletes the stored credentials immediately, along with the rows they fed. */
    async removeExchange(args: unknown, ctx: Ctx) {
      const owner = await requireOwner(ctx);
      const { id } = z.object({ id: z.string().length(24) }).parse(args);
      const before = await compositionBefore(owner);
      await removeExchange(owner, id);
      await commitComposition(owner, 'exchange_disconnected', before);
      return { ok: true };
    },

    /**
     * Irreversibly erases the caller's data and closes their account
     * (GDPR Art. 17).
     *
     * Rate limited by user id, not by IP. This endpoint takes a password and
     * reports whether it was right, which makes it a password-guessing oracle
     * against exactly one account — the attacker already has the session, so
     * limiting by IP would be trivially sidestepped and would also punish
     * everyone behind a shared NAT. Ten attempts an hour is far more than a
     * person who knows their own password needs.
     */
    async deleteMyAccount(args: unknown, ctx: Ctx): Promise<DeletionReceipt> {
      const owner = await requireOwner(ctx);

      await consumeRateLimit({
        bucket: 'accountDeletion',
        type: 'user',
        value: owner.toString(),
        message: 'Too many attempts. Please wait an hour and try again.',
      });

      // Not `.min()`-validated against the password policy: an account created
      // before the 12-character rule still has a shorter password, and this
      // must never lock someone out of deleting their own data.
      const { password } = z.object({ password: z.string().min(1).max(200) }).parse(args);

      return deleteAccount(owner, password);
    },

    /*
     * ---- Two-factor authentication ----
     *
     * All six go through `requireUserId`, not `requireOwner`, because a session
     * that has not passed the challenge still has to be able to take it. That
     * bypass is safe only because none of them touch portfolio data — see the
     * note on `requireUserId`.
     */

    /**
     * Step one: mint a secret and hand back a QR code.
     *
     * The QR is rendered here rather than in the browser so the page needs no
     * canvas library and, more usefully, no `dangerouslySetInnerHTML` for an
     * inline SVG. A data URL drops straight into an `<img>` and keeps the app's
     * XSS surface at exactly zero.
     */
    async beginTwoFactorEnrollment(_args: unknown, ctx: Ctx) {
      const userId = requireUserId(ctx);

      await consumeRateLimit({
        bucket: 'twoFactorManage',
        type: 'user',
        value: userId.toString(),
        message: 'Too many setup attempts. Please wait a few minutes and try again.',
      });

      const { secret, uri } = await beginTwoFactorEnrollment(userId);
      const qr = await QRCode.toDataURL(uri, {
        errorCorrectionLevel: 'M',
        margin: 1,
        width: 240,
        // Dark on light regardless of the page's theme: phone cameras are much
        // less forgiving of an inverted code than the spec suggests.
        color: { dark: '#0C2340', light: '#FFFFFF' },
      });

      return { secret, uri, qr };
    },

    /** Step two: a working code proves the secret arrived. Returns recovery codes once. */
    async confirmTwoFactorEnrollment(args: unknown, ctx: Ctx) {
      const userId = requireUserId(ctx);

      await consumeRateLimit({
        bucket: 'twoFactorChallenge',
        type: 'user',
        value: userId.toString(),
        message: 'Too many attempts. Please wait a few minutes and try again.',
      });

      const { code } = z.object({ code: z.string().trim().min(1).max(32) }).parse(args);
      const recoveryCodes = await confirmTwoFactorEnrollment(userId, code, ctx.session ?? null);
      return { recoveryCodes };
    },

    /**
     * The challenge. Accepts a TOTP code or a recovery code in the same field.
     *
     * Rate limited harder than anything else here, because a six-digit code is
     * only ~20 bits and the limit *is* the security boundary: unthrottled, a
     * million guesses walks straight through. Two windows — a short one to stop
     * a burst, a long one to stop a slow grind.
     */
    async verifyTwoFactor(args: unknown, ctx: Ctx): Promise<ChallengeOutcome> {
      const userId = requireUserId(ctx);

      await consumeRateLimit({
        bucket: 'twoFactorChallenge',
        type: 'user',
        value: userId.toString(),
        message: 'Too many attempts. Please wait a few minutes and try again.',
      });

      const { code } = z.object({ code: z.string().trim().min(1).max(32) }).parse(args);
      return verifyTwoFactorChallenge(userId, code, ctx.session ?? null);
    },

    /** Turning 2FA off is a password-gated act, not a click. */
    async disableTwoFactor(args: unknown, ctx: Ctx) {
      const userId = requireUserId(ctx);

      await consumeRateLimit({
        bucket: 'twoFactorManage',
        type: 'user',
        value: userId.toString(),
        message: 'Too many attempts. Please wait a few minutes and try again.',
      });

      const { password } = z.object({ password: z.string().min(1).max(200) }).parse(args);
      await disableTwoFactor(userId, password, ctx.session ?? null);
      return { ok: true };
    },

    /** Fresh codes when the old sheet is lost or spent. Invalidates all previous codes. */
    async regenerateRecoveryCodes(args: unknown, ctx: Ctx) {
      const userId = requireUserId(ctx);

      await consumeRateLimit({
        bucket: 'twoFactorManage',
        type: 'user',
        value: userId.toString(),
        message: 'Too many attempts. Please wait a few minutes and try again.',
      });

      const { password } = z.object({ password: z.string().min(1).max(200) }).parse(args);
      const recoveryCodes = await regenerateTwoFactorRecoveryCodes(
        userId,
        password,
        ctx.session ?? null,
      );
      return { recoveryCodes };
    },
  },

  /**
   * See `deleteMyAccount`. Declared here because rules live on the module,
   * consumed in the handler.
   */
  rateLimits: [
    { bucket: 'accountDeletion', type: 'user', window: time.hours(1), limit: 10 },
    /*
     * Six files is six presses, and someone comparing FIFO against HIFO will do
     * that twice over. The limit is here because each press is a full ledger
     * read and three basis replays, not because the action is dangerous.
     */
    { bucket: 'ledgerExport', type: 'user', window: time.minutes(1), limit: 20 },
    // Generous for a person connecting three or four accounts in one sitting,
    // tight enough that this can't be used to grind through stolen keys.
    { bucket: 'exchangeConnect', type: 'user', window: time.minutes(10), limit: 10 },
    // Exchanges rate limit us per key; this stops a held-down Sync button from
    // spending that budget and getting the user's key throttled.
    { bucket: 'exchangeSync', type: 'user', window: time.minutes(1), limit: 12 },
    /*
     * Wallet and NFT work hits *shared* public infrastructure — chain RPCs,
     * OpenSea, IPFS gateways — from one server IP, so one abusive account
     * degrades every account. Hence two windows on each: a burst allowance
     * generous enough for someone refreshing a handful of wallets by hand, and
     * a daily ceiling that a person will never reach but a script will.
     */
    { bucket: 'walletSync', type: 'user', window: time.minutes(1), limit: 12 },
    { bucket: 'walletSync', type: 'user', window: time.hours(1), limit: 120 },
    { bucket: 'walletConnect', type: 'user', window: time.minutes(10), limit: 15 },
    // Deliberately tighter: each press is up to 200 outbound requests.
    { bucket: 'nftArt', type: 'user', window: time.minutes(1), limit: 3 },
    { bucket: 'nftArt', type: 'user', window: time.hours(1), limit: 30 },
    /*
     * Looser than `nftArt` per press — a batch is 8 collections, not 200 — but
     * a press is expected to be repeated until `remaining` hits zero, so the
     * burst window has to allow a user to actually work through 39 collections
     * in one sitting. xrpl.to is the constrained upstream here and this file's
     * own 1.3s spacing is the real protection; these limits stop a script.
     */
    { bucket: 'nftFloors', type: 'user', window: time.minutes(1), limit: 10 },
    { bucket: 'nftFloors', type: 'user', window: time.hours(1), limit: 60 },
    /*
     * The tightest limits in the app, because they are load-bearing rather than
     * protective. A six-digit code is one in a million; against an attacker who
     * already holds the password, throttling is the *entire* strength of the
     * second factor. Five in five minutes is more than a person fumbling a code
     * needs, and the hourly ceiling means an unattended script gets around 20
     * guesses an hour against a space of a million.
     */
    { bucket: 'twoFactorChallenge', type: 'user', window: time.minutes(5), limit: 5 },
    { bucket: 'twoFactorChallenge', type: 'user', window: time.hours(1), limit: 20 },
    // Looser: these are password-gated already, and the limit is here to stop
    // the password itself being ground down through them.
    { bucket: 'twoFactorManage', type: 'user', window: time.minutes(10), limit: 10 },
    /*
     * Outbound mail on demand. Tight not because the read is expensive — it is
     * the same DeFi fan-out the overview does — but because a send that leaves
     * the building carries this app's sending reputation with it, and a held
     * button must not be able to spend it.
     */
    { bucket: 'alertTest', type: 'user', window: time.minutes(1), limit: 3 },
    { bucket: 'alertTest', type: 'user', window: time.hours(1), limit: 20 },
  ],

  cronJobs: {
    /**
     * Keeps history flowing without anyone opening the app. Runs often enough
     * that today's point tracks the market; the per-day upsert keeps it to one
     * row per day.
     */
    recordNetWorth: {
      description: 'Record the daily net worth snapshot for the timeline',
      interval: time.hours(4),
      handler: async () => {
        /**
         * One pass **per user**. There is no such thing as "the portfolio" any
         * more, so this enumerates owners and runs the same scoped work the
         * dashboard would — anything else would record one snapshot containing
         * everybody's assets summed together.
         *
         * Owners are read from holdings, since a user with no positions has no
         * net worth worth recording. `null` guards the pre-migration rows that
         * have no owner yet: they belong to nobody until adopted.
         */
        const userIds = await dbHoldings.distinct('userId', {
          userId: { $ne: null },
        });

        for (const userId of userIds) {
          if (!userId) continue;
          const owner = Owner.forBackgroundJob(userId);
          try {
            // Refresh chain balances first, so the recorded point reflects
            // reality rather than the quantities from the last time someone hit
            // Sync. Per-wallet failures are isolated internally.
            await syncAllWallets(owner);
            // Connected exchanges refresh on the same tick. Isolated
            // internally per connection, so a revoked Coinbase key can't stop
            // this user's wallets — or anyone else's snapshot — from recording.
            await syncAllExchanges(owner);
            await recordSnapshot(owner, await computePortfolio(owner));
          } catch (error) {
            // One user's broken feed must not stop everyone else's history.
            console.error(`[portfolio] snapshot failed for ${owner}`, (error as Error).message);
          }
        }
      },
    },

    /**
     * Tells people about new action items without them opening the app.
     *
     * Enumerated from **`dbNotificationPrefs` with `enabled: true`**, not from
     * holdings. Every pass is a full DeFi fan-out across several chains, and
     * running that for people who never asked for email would spend a lot of
     * other people's rate limit to produce nothing.
     *
     * Six hours, not one. The conditions this watches — idle capital, a range
     * position drifting, rewards accruing — move over days; the only one that
     * moves in an hour is liquidation risk, and no email is fast enough to be
     * the right tool for that. A shorter interval would multiply the chain
     * reads without changing what anybody learns.
     *
     * Deduplication lives in `runScheduledAlerts`, which is what makes this
     * safe to run repeatedly: a pass with nothing new sends nothing at all.
     */
    sendDefiAlerts: {
      description: 'Email new DeFi action items to users who asked for them',
      interval: time.hours(6),
      handler: async () => {
        const userIds = await dbNotificationPrefs.distinct('userId', {
          userId: { $ne: null },
          enabled: true,
        });

        for (const userId of userIds) {
          if (!userId) continue;
          const owner = Owner.forBackgroundJob(userId);
          try {
            const result = await runScheduledAlerts(owner);
            if (result.sent) {
              console.log(`[alerts] sent ${result.itemCount} item(s) to ${owner}`);
            }
          } catch (error) {
            // A dead chain reader or a refused send for one person must not
            // cost everyone else their alerts.
            console.error(`[alerts] scheduled send failed for ${owner}`, (error as Error).message);
          }
        }
      },
    },
  },
});
