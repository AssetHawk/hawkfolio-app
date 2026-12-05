/**
 * Exchange connections: registry, credential lifecycle, and balance sync.
 *
 * Mirrors `wallets.ts` deliberately — same upsert-and-prune contract, same
 * "record the error, never swallow it" rule, same per-owner scoping. An
 * exchange connection is a second kind of sync source, not a second kind of
 * app, and making the two look alike is what keeps the holdings table's
 * "sync-owned rows are read-only" invariant true for both.
 *
 * The one thing this file does that `wallets.ts` never has to: hold a secret.
 * Credentials are decrypted into a local `const`, used for one call, and never
 * returned, logged, stored, or attached to an error.
 */

import { ObjectId } from 'modelence/server';
import type { ExchangeId, ExchangeSummary, ExchangeSyncResult } from '@/shared/exchanges';
import { EXCHANGE_META, isOAuthExchange } from '@/shared/exchanges';

import { dbExchanges, dbHoldings } from '../db';
import type { Owner } from '../owner';
import { credentialFingerprint, keyHint, openSealed, seal } from '../secrets';
import { createSyncJoiner } from '../syncGuard';
import { coinbaseAdapter } from './coinbase';
import { coinbaseAuthorizeUrl, createPkcePair } from './coinbaseOAuth';
import { issueOAuthState, readOAuthState } from './oauthState';
import type { ExchangeAdapter, ExchangeCredentials } from './types';
import { ExchangeAuthError } from './types';
import { upholdAdapter, upholdAuthorizeUrl } from './uphold';

/**
 * Which exchanges take PKCE, and which cannot.
 *
 * Coinbase accepts `code_challenge` on the authorize request and requires the
 * verifier at token exchange. Uphold's authorize endpoint accepts `scope` and
 * `state` and nothing else — sending PKCE parameters there would be decoration
 * that implies a protection the flow does not have. So this is a per-exchange
 * fact, recorded once, rather than a policy applied uniformly and untruthfully.
 */
const PKCE_EXCHANGES = new Set<ExchangeId>(['coinbase']);

/**
 * The registry. Adding an exchange is adding a line here plus its adapter —
 * nothing else in the app learns a new name, which is the whole point of the
 * adapter interface.
 */
const ADAPTERS: Partial<Record<ExchangeId, ExchangeAdapter>> = {
  coinbase: coinbaseAdapter,
  uphold: upholdAdapter,
};

function requireAdapter(exchange: ExchangeId): ExchangeAdapter {
  const adapter = ADAPTERS[exchange];
  if (!adapter) {
    throw new Error(`${EXCHANGE_META[exchange]?.label ?? exchange} is not supported yet`);
  }
  return adapter;
}

export function isExchangeSupported(exchange: ExchangeId): boolean {
  return Boolean(ADAPTERS[exchange]);
}

type ExchangeDoc = Awaited<ReturnType<typeof dbExchanges.findOne>>;

/**
 * The non-secret identifier inside a credential set, per exchange.
 *
 * Used for both the fingerprint and the display hint, so it must be a field
 * marked `displayable` in `EXCHANGE_META` — picking a secret field here would
 * put a secret's hash in an index and its tail on the screen.
 */
function credentialKeyId(exchange: ExchangeId, credentials: ExchangeCredentials): string {
  switch (exchange) {
    case 'coinbase':
      // OAuth first: the Coinbase *account* id, for the same reason as Uphold
      // below. One account can hold many grants, so fingerprinting the token
      // would let the same account connect twice and count every wallet twice.
      // `keyName` is the fallback for connections made before OAuth existed.
      return String(credentials.accountId ?? credentials.keyName ?? '');
    case 'uphold':
      // The Uphold account id, not the access token. A single Uphold account
      // can mint any number of tokens, so fingerprinting the token would let
      // the same account be connected twice and count every card twice. The
      // adapter's `connect` resolves this field before returning precisely so
      // it is available here, ahead of validation.
      return String(credentials.accountId ?? '');
    default:
      return String(credentials.apiKey ?? '');
  }
}

/* ------------------------------------------------------------- connect --- */

export interface ConnectExchangeInput {
  exchange: ExchangeId;
  label: string;
  credentials: ExchangeCredentials;
}

/**
 * Validate first, store second.
 *
 * The order matters for two reasons. The obvious one: a typo'd key fails in two
 * seconds with a real message instead of appearing as a broken connection.
 * The less obvious one: a credential we never managed to use is a credential we
 * should never have written to disk.
 */
export async function connectExchange(owner: Owner, input: ConnectExchangeInput): Promise<string> {
  const adapter = requireAdapter(input.exchange);

  // Before the fingerprint, so the same key submitted in two different formats
  // is recognised as the same key. Throws with a real explanation if the
  // credential can never work (wrong key algorithm, unreadable key).
  const credentials = adapter.normalizeCredentials
    ? adapter.normalizeCredentials(input.credentials)
    : input.credentials;

  const label = EXCHANGE_META[input.exchange].label;
  const oauth = isOAuthExchange(input.exchange);

  const keyId = credentialKeyId(input.exchange, credentials).trim();
  if (!keyId) {
    throw new ExchangeAuthError(
      oauth
        ? `${label} did not identify the account this authorization belongs to. Start the connection again.`
        : `Missing the ${label} API key name.`
    );
  }

  const fingerprint = credentialFingerprint(input.exchange, keyId);
  const duplicate = await dbExchanges.findOne({ ...owner.filter, credentialFingerprint: fingerprint });
  if (duplicate) {
    // Caught before validating, so a re-paste of an existing key doesn't burn a
    // network call — and, more importantly, before the sync could import the
    // same balances a second time under a second connection.
    throw new Error(
      oauth
        ? `That ${label} account is already connected. Remove the existing connection first.`
        : 'That API key is already connected. Remove the existing connection first, or use a different key.'
    );
  }

  // Throws ExchangeAuthError on a bad key; the caller turns it into form copy.
  const { accountHint } = await adapter.validateCredentials(credentials);

  const now = new Date();
  const { insertedId } = await dbExchanges.insertOne({
    ...owner.stamp,
    exchange: input.exchange,
    label: input.label.trim() || EXCHANGE_META[input.exchange].label,
    credentials: seal(JSON.stringify(credentials), owner.userId.toString(), input.exchange),
    credentialFingerprint: fingerprint,
    keyHint: keyHint(accountHint ?? keyId),
    // Recorded from the exchange's scheme, not from the shape of what arrived:
    // an OAuth exchange has no other path into this function.
    credentialKind: oauth ? 'oauth' : 'api-key',
    status: 'connected',
    createdAt: now,
  });

  return insertedId.toString();
}

/* ---------------------------------------------------------------- sync --- */

/**
 * Decrypt, use, discard.
 *
 * A function rather than an inline call so there is exactly one place in the
 * codebase where a credential exists in the clear, and so it is obvious that
 * the plaintext never escapes this scope.
 */
async function withCredentials<T>(
  owner: Owner,
  doc: NonNullable<ExchangeDoc>,
  fn: (credentials: ExchangeCredentials, adapter: ExchangeAdapter) => Promise<T>
): Promise<T> {
  const adapter = requireAdapter(doc.exchange as ExchangeId);
  const credentials = JSON.parse(
    openSealed(doc.credentials, owner.userId.toString(), doc.exchange)
  ) as ExchangeCredentials;
  return fn(credentials, adapter);
}

/**
 * Renew a credential if the adapter says it needs renewing, and persist the
 * result before anyone uses it.
 *
 * The write-before-use order is not caution, it is a correctness requirement.
 * Coinbase rotates refresh tokens: the moment `refreshCredentials` resolves, the
 * refresh token we came in with is dead. If the process died between here and
 * the update, the only credential capable of renewing this connection would be
 * gone and the user would have to reconnect for no visible reason.
 *
 * Returns the credential set to use — the same object when nothing happened, so
 * a caller can tell "renewed" from "unchanged" by identity.
 */
async function refreshIfNeeded(
  owner: Owner,
  doc: NonNullable<ExchangeDoc>,
  adapter: ExchangeAdapter,
  credentials: ExchangeCredentials,
  force: boolean
): Promise<ExchangeCredentials> {
  if (!adapter.refreshCredentials) return credentials;

  const next = await adapter.refreshCredentials(credentials, { force });
  if (!next) return credentials;

  await dbExchanges.updateOne(
    { _id: doc._id, ...owner.filter },
    {
      $set: {
        credentials: seal(JSON.stringify(next), owner.userId.toString(), doc.exchange),
        credentialKind: 'oauth',
      },
    }
  );

  return next;
}

/**
 * Same lookup guard as wallets: scoped by owner, and the same message whether
 * the id is unknown or belongs to someone else, so an id can't be used to probe
 * for other people's connections.
 */
async function requireConnection(owner: Owner, connectionId: string) {
  let objectId: ObjectId;
  try {
    objectId = new ObjectId(connectionId);
  } catch {
    throw new Error('Exchange connection not found');
  }
  const doc = await dbExchanges.findOne({ _id: objectId, ...owner.filter });
  if (!doc) throw new Error('Exchange connection not found');
  return doc;
}

const joinExchangeSync = createSyncJoiner<ExchangeSyncResult>();

/**
 * Reads the exchange and reconciles this connection's holding rows against it.
 *
 * Throws on failure, having first recorded why on the connection — the UI needs
 * to distinguish "these numbers are three hours old because the key expired"
 * from "these numbers are current".
 *
 * Concurrent calls for the same connection join the sync already running instead
 * of starting a second one: this function is read-then-prune, so two overlapping
 * runs can delete each other's rows. `createSyncJoiner` explains why, and what
 * it does not protect against. Joining also matters more here than for wallets —
 * exchange keys carry rate limits that a duplicate poll spends for nothing, and
 * some exchanges answer a burst with an auth-shaped error that would land the
 * connection in `needs_reauth` for no reason.
 */
export function syncExchange(owner: Owner, connectionId: string): Promise<ExchangeSyncResult> {
  // Owner in the key as well as the connection id, for the same reason as
  // wallets: rows are per owner, so two owners' syncs cannot collide.
  return joinExchangeSync(`${owner}:${connectionId}`, () => doSyncExchange(owner, connectionId));
}

async function doSyncExchange(owner: Owner, connectionId: string): Promise<ExchangeSyncResult> {
  const doc = await requireConnection(owner, connectionId);

  let result: Awaited<ReturnType<ExchangeAdapter['getBalances']>>;
  try {
    result = await withCredentials(owner, doc, async (credentials, adapter) => {
      const current = await refreshIfNeeded(owner, doc, adapter, credentials, false);

      try {
        return await adapter.getBalances(current);
      } catch (error) {
        /*
         * One forced renewal, then give up.
         *
         * A token can be rejected while our own expiry clock still says it is
         * fine — a server-side revocation, a clock skew, an expiry Coinbase
         * shortened. Those are worth one refresh. Anything else, and any failure
         * of the refresh itself, means the grant is genuinely gone: the original
         * error is what the user needs to read, not the refresh's error, because
         * the refresh failing is a symptom of the same revocation.
         */
        if (!(error instanceof ExchangeAuthError)) throw error;

        const renewed = await refreshIfNeeded(owner, doc, adapter, current, true).catch(() => current);
        if (renewed === current) throw error;

        return await adapter.getBalances(renewed);
      }
    });
  } catch (error) {
    const message = (error as Error).message;
    // An auth failure is the one case where retrying is pointless, so it gets
    // its own status and the UI prompts for a new key instead of a retry.
    const status = error instanceof ExchangeAuthError ? 'needs_reauth' : 'error';
    await dbExchanges.updateOne({ _id: doc._id }, { $set: { status, lastSyncError: message } });
    // Never log the error object wholesale — an adapter could have attached a
    // request. Message only, plus which connection, never which key.
    console.error(`[exchanges] sync failed for ${doc.exchange} (${doc._id.toString()}):`, message);
    throw error;
  }

  const now = new Date();
  const exchangeId = doc._id.toString();

  for (const balance of result.balances) {
    await dbHoldings.upsertOne(
      { ...owner.filter, exchangeId, exchangeAsset: balance.assetKey },
      {
        $set: {
          ...owner.stamp,
          assetClass: balance.assetClass,
          symbol: balance.symbol.toUpperCase(),
          name: balance.name,
          quantity: balance.quantity,
          priceMode: balance.priceMode,
          ...(balance.unitPrice === null ? {} : { manualPrice: balance.unitPrice }),
          updatedAt: now,
        },
        $setOnInsert: { createdAt: now },
      }
    );
  }

  // Withdrawn, sold, or swept to zero: not on the exchange, not a holding.
  const liveAssets = result.balances.map((b) => b.assetKey);
  await dbHoldings.deleteMany({
    ...owner.filter,
    exchangeId,
    exchangeAsset: { $nin: liveAssets },
  });

  await dbExchanges.updateOne(
    { _id: doc._id },
    {
      $set: { status: 'connected', lastSyncedAt: now, skippedAssets: result.skipped.length },
      $unset: { lastSyncError: '' },
    }
  );

  return { positions: result.balances.length, skippedAssets: result.skipped.length };
}

/**
 * Syncs one owner's connections, isolating failures.
 *
 * This is the "Kraken fails, Coinbase still works" requirement: each connection
 * gets its own try/catch, records its own error, and the caller gets no
 * exception at all. A portfolio that refuses to load because one of four
 * exchanges is down is a worse product than one that loads with a warning on
 * one card.
 */
export async function syncAllExchanges(owner: Owner): Promise<void> {
  const connections = await dbExchanges.fetch(owner.filter, { limit: 25 });
  for (const connection of connections) {
    try {
      await syncExchange(owner, connection._id.toString());
    } catch {
      // Already recorded on the document and logged by syncExchange.
    }
  }
}

/* ---------------------------------------------------------------- read --- */

export async function listExchangeSummaries(
  owner: Owner,
  valueByExchange: Map<string, { value: number | null; positions: number }>
): Promise<ExchangeSummary[]> {
  const connections = await dbExchanges.fetch(owner.filter, { sort: { createdAt: -1 }, limit: 25 });

  return connections.map((connection) => {
    const id = connection._id.toString();
    const rollup = valueByExchange.get(id);
    return {
      id,
      exchange: connection.exchange as ExchangeId,
      label: connection.label,
      // `keyHint` is already masked in storage; this is not the redaction step,
      // it's just a null guard.
      keyHint: connection.keyHint ?? null,
      status: connection.status,
      createdAt: connection.createdAt.toISOString(),
      lastSyncedAt: connection.lastSyncedAt?.toISOString() ?? null,
      lastSyncError: connection.lastSyncError ?? null,
      positions: rollup?.positions ?? 0,
      value: rollup?.value ?? null,
      skippedAssets: connection.skippedAssets ?? 0,
      credentialKind: credentialKindOf(connection),
    };
  });
}

/**
 * How a connection authenticates, for rows written before the field existed.
 *
 * Not a default: the fallback is derived from what was possible at the time.
 * Coinbase could only be connected with a pasted API key, and Uphold could only
 * be connected with OAuth, so an absent field has exactly one correct reading
 * per exchange. Binance and Kraken have no adapter, so nothing can have been
 * stored for them; they answer `api-key` only because that is their declared
 * scheme.
 */
function credentialKindOf(connection: NonNullable<ExchangeDoc>): 'oauth' | 'api-key' {
  if (connection.credentialKind) return connection.credentialKind;
  return connection.exchange === 'uphold' ? 'oauth' : 'api-key';
}

/* --------------------------------------------------------------- oauth --- */

/**
 * Step one of an OAuth connect: hand the browser a URL to send the user to.
 *
 * Nothing is written to the database here. The only thing that has to survive
 * the round trip to Uphold and back is "which user started this, and what did
 * they want the connection called", and that rides along inside the signed
 * `state` parameter rather than in a row we'd then have to expire. See
 * `oauthState.ts` for why that's safe.
 */
export function beginExchangeOAuth(
  owner: Owner,
  input: { exchange: ExchangeId; label: string }
): { authorizeUrl: string } {
  if (!isOAuthExchange(input.exchange)) {
    throw new Error(`${EXCHANGE_META[input.exchange].label} is not connected with a sign-in link.`);
  }
  requireAdapter(input.exchange);

  /*
   * The verifier is minted here and never leaves this server unsealed: it goes
   * into the state token sealed, and only its SHA-256 challenge goes to the
   * exchange. See the note on `v` in `oauthState.ts`.
   */
  const pkce = PKCE_EXCHANGES.has(input.exchange) ? createPkcePair() : null;

  const state = issueOAuthState({
    userId: owner.userId.toString(),
    exchange: input.exchange,
    label: input.label,
    codeVerifier: pkce?.verifier ?? null,
  });

  switch (input.exchange) {
    case 'coinbase':
      // Non-null: `coinbase` is in PKCE_EXCHANGES, and if that ever changes the
      // authorize URL has to change with it rather than silently dropping PKCE.
      return { authorizeUrl: coinbaseAuthorizeUrl(state, pkce!.challenge) };
    case 'uphold':
      return { authorizeUrl: upholdAuthorizeUrl(state) };
    default:
      throw new Error(`${EXCHANGE_META[input.exchange].label} has no authorization URL.`);
  }
}

/**
 * Step two: the user came back with a code. Redeem it and store the result.
 *
 * Two checks stand between the callback and the database. The signature on
 * `state` proves this app issued the request; comparing the user id inside it
 * against the live session proves the person finishing the flow is the person
 * who started it. Without the second check, an attacker could complete their
 * own Uphold authorization inside someone else's session and graft their
 * account onto that person's portfolio — the account-linking form of CSRF.
 */
export async function completeExchangeOAuth(
  owner: Owner,
  input: { code: string; state: string }
): Promise<{ connectionId: string; exchange: ExchangeId }> {
  const { userId, exchange, label, codeVerifier } = readOAuthState(input.state);

  if (userId !== owner.userId.toString()) {
    throw new Error('That connection was started from a different account. Start it again from this account.');
  }
  if (!isExchangeSupported(exchange as ExchangeId)) {
    throw new Error('That connection is for an exchange this app no longer supports.');
  }

  const exchangeId = exchange as ExchangeId;
  const adapter = requireAdapter(exchangeId);
  if (!adapter.connect) {
    throw new Error(`${EXCHANGE_META[exchangeId].label} cannot be connected this way.`);
  }

  // The verifier is only present for exchanges whose authorize step sent a
  // challenge. Passing an empty one to an exchange that never saw a challenge
  // would be a parameter the token endpoint has no business receiving.
  const credentials = await adapter.connect({
    code: input.code,
    ...(codeVerifier ? { codeVerifier } : {}),
  });
  const connectionId = await connectExchange(owner, { exchange: exchangeId, label, credentials });

  return { connectionId, exchange: exchangeId };
}

/* -------------------------------------------------------------- remove --- */

/**
 * Revoke and delete. The credential is gone from the database when this
 * returns — no soft delete, no tombstone holding the ciphertext.
 *
 * Where the exchange offers revocation (OAuth), `disconnect` is called first so
 * the token dies at the source too. Coinbase has no such endpoint for API keys,
 * so a best-effort revoke is all any client can do and the UI tells the user to
 * delete the key in the portal as well. A revocation failure must not block the
 * delete: the user asked us to stop holding their key, and refusing because a
 * third party is down would be the wrong answer.
 */
export async function removeExchange(owner: Owner, connectionId: string): Promise<void> {
  const doc = await requireConnection(owner, connectionId);

  try {
    await withCredentials(owner, doc, async (credentials, adapter) => {
      await adapter.disconnect?.(credentials);
    });
  } catch (error) {
    console.warn(`[exchanges] revoke failed for ${doc.exchange}:`, (error as Error).message);
  }

  // Parent first, and only cascade if this owner really owned it — same
  // ordering rule as `removeWallet`, because holdings are keyed by
  // `exchangeId` alone.
  const { deletedCount } = await dbExchanges.deleteOne({ _id: doc._id, ...owner.filter });
  if (!deletedCount) throw new Error('Exchange connection not found');

  await dbHoldings.deleteMany({ ...owner.filter, exchangeId: connectionId });
}
