import { useCallback, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createQueryKey, modelenceMutation, modelenceQuery } from '@modelence/react-query';
import {
  AlertTriangle,
  Building2,
  ExternalLink,
  Info,
  KeyRound,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { EmptyState } from '@/client/components/EmptyState';
import Page from '@/client/components/Page';
import { Button } from '@/client/components/ui/Button';
import { IconButton } from '@/client/components/ui/IconButton';
import { Input } from '@/client/components/ui/Input';
import { Label } from '@/client/components/ui/Label';
import { Select } from '@/client/components/ui/Select';
import { Textarea } from '@/client/components/ui/Textarea';
import { formatAgo } from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import { cn } from '@/client/lib/utils';
import {
  EXCHANGES,
  EXCHANGE_META,
  isOAuthExchange,
  type ExchangeConnectionStatus,
  type ExchangeId,
  type ExchangeMeta,
  type ExchangeOAuthSetup,
  type ExchangeSummary,
  type ExchangeSyncResult,
} from '@/shared/exchanges';

interface ExchangesResponse {
  connections: ExchangeSummary[];
  /** False until the server has an encryption key — no key, no credentials. */
  encryptionReady: boolean;
  /**
   * Per-exchange OAuth application state. Keyed rather than flattened because
   * Coinbase and Uphold are registered independently, and one missing
   * registration must not disable the other's button.
   */
  oauthSetup: Partial<Record<ExchangeId, ExchangeOAuthSetup>>;
}

const EXCHANGE_OPTIONS = EXCHANGES.map((exchange) => ({
  value: exchange,
  label: EXCHANGE_META[exchange].live
    ? EXCHANGE_META[exchange].label
    : `${EXCHANGE_META[exchange].label} · coming soon`,
  disabled: !EXCHANGE_META[exchange].live,
}));

const FIRST_LIVE_EXCHANGE = EXCHANGES.find((exchange) => EXCHANGE_META[exchange].live) ?? 'coinbase';

export default function ExchangesPage() {
  const queryClient = useQueryClient();

  const { data, isLoading, error } = useQuery(
    modelenceQuery<ExchangesResponse>('portfolio.getExchanges', {})
  );

  const invalidate = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['portfolio.getExchanges'] });
    queryClient.invalidateQueries({ queryKey: createQueryKey('portfolio.getPortfolio', {}) });
    queryClient.invalidateQueries({ queryKey: ['portfolio.getHistory'] });
  }, [queryClient]);

  const connections = data?.connections ?? [];
  const encryptionReady = data?.encryptionReady ?? true;

  return (
    <Page seo={{ title: 'Exchanges' }}>
      <div className="flex flex-col gap-6">
        <div className="animate-rise">
          <h1 className="text-2xl font-bold text-bone sm:text-[28px]">Exchanges</h1>
          <p className="mt-1 max-w-2xl text-sm text-mute">
            Sign in at the exchange, approve read-only access, and Hawkfolio keeps those balances in the
            same view as your wallets — no more copying numbers across tabs. No API keys to create, and
            nothing here can move your funds.
          </p>
        </div>

        <ReadOnlyNotice />

        {!encryptionReady && <EncryptionNotConfigured />}

        <ConnectExchangeForm
          onConnected={invalidate}
          disabled={!encryptionReady}
          oauthSetup={data?.oauthSetup ?? {}}
        />

        {error && (
          <div className="animate-fade-in rounded-lg border border-loss-deep bg-loss/10 px-4 py-3 text-sm text-loss">
            {(error as Error).message}
          </div>
        )}

        {isLoading && <div className="h-28 animate-pulse rounded-xl border border-line bg-navy" />}

        {!isLoading && connections.length === 0 && (
          <EmptyState title="No exchange accounts yet" icon={Building2}>
            Connect one above and whatever sits on the exchange joins the same total as your wallets,
            instead of living in another tab.
          </EmptyState>
        )}

        <div className="flex flex-col gap-3">
          {connections.map((connection, index) => (
            <ExchangeCard
              key={connection.id}
              connection={connection}
              index={index}
              onChanged={invalidate}
            />
          ))}
        </div>
      </div>
    </Page>
  );
}

/**
 * The wallets page can promise we hold nothing but a public address. Here we
 * hold a credential, so the promise has to be narrower, more specific, and
 * placed before the connect control rather than after it.
 *
 * What makes it a promise the reader can check rather than a claim they have to
 * take on faith is that the exchange enforces it: the scope list is approved on
 * the exchange's own screen and shown in full below.
 */
function ReadOnlyNotice() {
  return (
    <div className="animate-rise flex items-start gap-3 rounded-lg border border-gold-deep bg-gold/[0.07] px-4 py-3">
      <ShieldCheck className="mt-0.5 size-4 shrink-0 text-gold" aria-hidden="true" />
      <p className="text-sm text-bone-dim">
        <span className="font-medium text-bone">Read-only access only.</span> You sign in on the
        exchange's own site — never here — and approve a short list of view permissions. Hawkfolio never
        asks for permission to trade, send, or withdraw, so this connection cannot move your funds even
        if it wanted to. The token is encrypted before it touches the database, is never shown back to
        you, and is excluded from your data export. Removing a connection deletes the token and asks the
        exchange to revoke it.
      </p>
    </div>
  );
}

/** Connecting is impossible without a server key, so say that instead of failing on submit. */
function EncryptionNotConfigured() {
  return (
    <div className="animate-rise flex items-start gap-3 rounded-lg border border-loss-deep bg-loss/10 px-4 py-3">
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-loss" aria-hidden="true" />
      <p className="text-sm text-bone-dim">
        <span className="font-medium text-loss">Credential encryption is not configured.</span> The
        server has no encryption key set, so it will refuse to store API credentials. Set{' '}
        <code className="num rounded bg-navy-light px-1 py-0.5 text-xs text-bone">
          portfolio.exchangeEncryptionKey
        </code>{' '}
        in the Modelence dashboard before connecting an exchange.
      </p>
    </div>
  );
}

function ConnectExchangeForm({
  onConnected,
  disabled,
  oauthSetup,
}: {
  onConnected: () => void;
  disabled: boolean;
  oauthSetup: Partial<Record<ExchangeId, ExchangeOAuthSetup>>;
}) {
  const [exchange, setExchange] = useState<ExchangeId>(FIRST_LIVE_EXCHANGE);
  const [label, setLabel] = useState('');
  const [values, setValues] = useState<Record<string, string>>({});
  const meta = EXCHANGE_META[exchange];
  const oauth = isOAuthExchange(exchange);
  // Default to ready while the query is in flight, so the button does not flash
  // a setup panel at every reader on a correctly configured deployment.
  const setup = oauthSetup[exchange];
  const oauthReady = setup?.ready ?? true;

  const reset = useCallback(() => {
    setLabel('');
    setValues({});
  }, []);

  /**
   * Pasting the downloaded key file should fill the form, not fail it.
   *
   * Runs on `change` rather than on `paste` so it also catches a drag-and-drop
   * or a middle-click paste, and so the field ends up holding the extracted key
   * rather than the raw JSON.
   */
  const applyValue = useCallback(
    (name: string, next: string) => {
      const unpacked = next.trim().startsWith('{') ? meta.credentialsFromPaste?.(next) : null;
      setValues((prev) => (unpacked ? { ...prev, ...unpacked } : { ...prev, [name]: next }));
    },
    [meta]
  );

  const { mutate: connect, isPending } = useMutation({
    ...modelenceMutation('portfolio.connectExchange'),
    onSuccess: (result: unknown) => {
      const { positions, skippedAssets, synced } = result as ExchangeSyncResult & { synced: boolean };
      reset();
      onConnected();

      if (!synced) {
        toast.error('Key accepted, but the first read failed — try Sync in a moment');
        return;
      }
      if (positions === 0) {
        toast.success('Connected — no balances to import');
        return;
      }
      toast.success(
        `Imported ${positions} balance${positions === 1 ? '' : 's'}` +
          (skippedAssets > 0 ? ` (${skippedAssets} skipped)` : '')
      );
    },
    onError: (error: unknown) => toast.error((error as Error).message || 'Could not connect'),
  });

  /**
   * The OAuth path never posts a credential — it asks the server for a URL and
   * hands the browser over. `window.location.assign` rather than a new tab: the
   * exchange has to come back to *this* tab for the callback route to finish
   * the flow, and popup blockers make the tab version unreliable anyway.
   */
  const { mutate: startOAuth, isPending: isStartingOAuth } = useMutation({
    ...modelenceMutation('portfolio.startExchangeOAuth'),
    onSuccess: (result: unknown) => {
      const { authorizeUrl } = result as { authorizeUrl: string };
      window.location.assign(authorizeUrl);
    },
    onError: (error: unknown) => toast.error((error as Error).message || 'Could not start the connection'),
  });

  const handleSubmit = useCallback(
    (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();

      const credentials: Record<string, string> = {};
      for (const field of meta.fields) {
        const value = (values[field.name] ?? '').trim();
        if (!value) {
          toast.error(`${field.label} is required`);
          return;
        }
        credentials[field.name] = value;
      }

      connect({ exchange, label: label.trim() || undefined, credentials });
    },
    [connect, exchange, label, meta.fields, values]
  );

  return (
    <form
      onSubmit={handleSubmit}
      className="animate-rise rounded-xl border border-line bg-navy p-5 sm:p-6"
      style={{ animationDelay: '60ms' }}
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end">
        <div className="space-y-2 sm:w-56">
          <Label htmlFor="exchange-picker">Exchange</Label>
          <Select
            options={EXCHANGE_OPTIONS}
            value={exchange}
            onValueChange={(next) => {
              setExchange(next as ExchangeId);
              // Credential shapes differ per exchange; carrying values across
              // would submit a Coinbase PEM as a Kraken secret.
              setValues({});
            }}
          />
        </div>
        <div className="space-y-2 sm:w-48">
          <Label htmlFor="exchange-label">
            Label <span className="text-faint">(optional)</span>
          </Label>
          <Input
            id="exchange-label"
            placeholder={meta.label}
            autoComplete="off"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
          />
        </div>
      </div>

      {/*
        Above the fields, not below them: this is the setting that has to be
        chosen while creating the key, and it can't be changed afterwards. A
        warning placed after the inputs is read only once the key already exists
        and is already wrong.
      */}
      {meta.setupNote && meta.fields.length > 0 && (
        <p
          key={`${exchange}-setup`}
          className="animate-fade-in mt-4 flex items-start gap-2 rounded-md border border-line-bright bg-navy-light px-3 py-2 text-xs text-bone-dim"
        >
          <Info className="mt-0.5 size-3.5 shrink-0 text-gold" aria-hidden="true" />
          <span>{meta.setupNote}</span>
        </p>
      )}

      {/* Keyed on the exchange so switching visibly re-renders the field set. */}
      <div key={exchange} className="animate-fade-in mt-4 flex flex-col gap-4">
        {meta.fields.map((field) => (
          <div key={field.name} className="space-y-2">
            <Label htmlFor={`exchange-${field.name}`}>{field.label}</Label>
            {field.kind === 'textarea' ? (
              <Textarea
                id={`exchange-${field.name}`}
                className="num min-h-28 text-xs"
                placeholder={field.placeholder}
                autoComplete="off"
                spellCheck={false}
                value={values[field.name] ?? ''}
                onChange={(event) => applyValue(field.name, event.target.value)}
              />
            ) : (
              <Input
                id={`exchange-${field.name}`}
                className="num"
                type={field.kind === 'password' ? 'password' : 'text'}
                placeholder={field.placeholder}
                autoComplete="off"
                spellCheck={false}
                value={values[field.name] ?? ''}
                onChange={(event) => applyValue(field.name, event.target.value)}
              />
            )}
            <p className="text-xs text-faint">{field.help}</p>
          </div>
        ))}

        {meta.fields.length === 0 && !oauth && (
          <p className="rounded-md border border-dashed border-line bg-navy-light px-3 py-4 text-sm text-mute">
            {meta.label} support is not built yet. Coinbase and Uphold are the exchanges you can connect
            today.
          </p>
        )}

        {oauth && !oauthReady && (
          <OAuthSetupNeeded meta={meta} redirectUri={setup?.redirectUri ?? ''} />
        )}

        {oauth && oauthReady && meta.oauth && <ScopeDisclosure meta={meta} />}
      </div>

      {(meta.fields.length > 0 || oauth) && (
        <>
          {/* The permission warning sits between the fields and the button on
              purpose — this is the last thing read before submitting. */}
          <p className="mt-4 flex items-start gap-2 rounded-md border border-gold-deep bg-gold/[0.06] px-3 py-2 text-xs text-bone-dim">
            <KeyRound className="mt-0.5 size-3.5 shrink-0 text-gold" aria-hidden="true" />
            <span>{meta.readOnlyGuidance}</span>
          </p>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <a
              href={meta.keyUrl}
              target="_blank"
              rel="noreferrer noopener"
              className="inline-flex items-center gap-1.5 text-xs text-gold transition-colors hover:text-gold-glow"
            >
              {oauth ? `Manage app access on ${meta.label}` : `Create a key on ${meta.label}`}
              <ExternalLink className="size-3" aria-hidden="true" />
            </a>
            {oauth ? (
              <Button
                type="button"
                color="primary"
                loading={isStartingOAuth}
                disabled={disabled || !oauthReady}
                leftIcon={<ExternalLink className="size-4" />}
                onClick={() => startOAuth({ exchange, label: label.trim() || undefined })}
              >
                {isStartingOAuth ? `Opening ${meta.label}` : `Connect with ${meta.label}`}
              </Button>
            ) : (
              <Button
                type="submit"
                color="primary"
                loading={isPending}
                disabled={disabled}
                leftIcon={<Plus className="size-4" />}
              >
                {isPending ? 'Verifying key' : 'Connect'}
              </Button>
            )}
          </div>

          <p className="mt-3 text-xs text-faint">{meta.coverage}</p>
        </>
      )}
    </form>
  );
}

/**
 * Exactly what the user is about to approve, in their own language, before they
 * leave the page.
 *
 * The consent screen will list the same scopes in the exchange's wording, which
 * is precise but not plain. Showing both — the scope and what it means — turns
 * the screen they are about to see into something they can check rather than
 * something they have to accept. Every line here corresponds to a scope the
 * server actually requests; see `src/shared/exchanges.ts`.
 */
function ScopeDisclosure({ meta }: { meta: ExchangeMeta }) {
  const oauth = meta.oauth;
  if (!oauth) return null;

  return (
    <div className="animate-fade-in rounded-md border border-line bg-navy-light px-4 py-3.5">
      <p className="text-xs font-medium text-bone">
        {meta.label} will ask you to approve {oauth.scopes.length} permission
        {oauth.scopes.length === 1 ? '' : 's'}:
      </p>
      <ul className="mt-2.5 flex flex-col gap-2">
        {oauth.scopes.map((entry) => (
          <li key={entry.scope} className="flex items-start gap-2 text-xs text-mute">
            <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-gain" aria-hidden="true" />
            <span>
              <code className="num text-[11px] text-bone-dim">{entry.scope}</code>{' '}
              <span className="text-faint">—</span> {entry.means}
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-faint">{oauth.assurance}</p>
    </div>
  );
}

/**
 * An OAuth exchange can only be connected through an application the *operator*
 * registers, so this is a setup panel, not an error. It shows the redirect URL
 * rather than describing it, because both exchanges match it exactly and a
 * retyped URL is the single most common way this flow fails.
 *
 * Generic across exchanges: the console link, the config key names and the step
 * wording all come from the exchange's own meta, so adding a third OAuth
 * exchange needs no change here.
 */
function OAuthSetupNeeded({ meta, redirectUri }: { meta: ExchangeMeta; redirectUri: string }) {
  const oauth = meta.oauth;
  if (!oauth) return null;

  return (
    <div className="animate-fade-in rounded-md border border-dashed border-line bg-navy-light px-4 py-4 text-sm text-bone-dim">
      <p className="font-medium text-bone">{meta.label} needs a one-time setup.</p>
      <p className="mt-1.5 text-xs text-mute">
        Read-only access comes from an OAuth application registered once by whoever runs this
        deployment, not by each person connecting. Until that exists, the connect button has nowhere to
        send you.
      </p>
      <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-xs text-mute">
        <li>
          Create an application in the{' '}
          <a
            href={oauth.consoleUrl}
            target="_blank"
            rel="noreferrer noopener"
            className="text-gold transition-colors hover:text-gold-glow"
          >
            {oauth.consoleLabel}
          </a>
          .
        </li>
        <li>
          Set its redirect URL to exactly this:
          <code className="num mt-1 block break-all rounded bg-navy px-2 py-1.5 text-[11px] text-bone">
            {redirectUri || '(the site URL is not configured yet)'}
          </code>
        </li>
        <li>
          Paste the client id and secret into{' '}
          {oauth.configKeys.map((key, index) => (
            <span key={key}>
              {index > 0 && ' and '}
              <code className="num rounded bg-navy px-1 py-0.5 text-[11px] text-bone">{key}</code>
            </span>
          ))}{' '}
          in the Modelence dashboard configuration.
        </li>
      </ol>
    </div>
  );
}

const STATUS_STYLE: Record<ExchangeConnectionStatus, { label: string; className: string }> = {
  connected: { label: 'Connected', className: 'border-gain-deep bg-gain/10 text-gain' },
  error: { label: 'Sync error', className: 'border-loss-deep bg-loss/10 text-loss' },
  needs_reauth: { label: 'Reconnect needed', className: 'border-loss-deep bg-loss/10 text-loss' },
};

function ExchangeCard({
  connection,
  index,
  onChanged,
}: {
  connection: ExchangeSummary;
  index: number;
  onChanged: () => void;
}) {
  const money = useMoney();
  const meta = EXCHANGE_META[connection.exchange];
  const status = STATUS_STYLE[connection.status];
  /**
   * A connection made before this exchange moved to OAuth. It still works — the
   * adapter keeps the key path alive for exactly this reason — but it is holding
   * a credential whose real permissions nobody here can see.
   */
  const legacyKey = connection.credentialKind === 'api-key' && isOAuthExchange(connection.exchange);

  const { mutate: syncExchange, isPending: isSyncing } = useMutation({
    ...modelenceMutation('portfolio.syncExchange'),
    onSuccess: (result: unknown) => {
      const { positions, skippedAssets } = result as ExchangeSyncResult;
      onChanged();
      toast.success(
        `Synced — ${positions} balance${positions === 1 ? '' : 's'}` +
          (skippedAssets > 0 ? `, ${skippedAssets} skipped` : '')
      );
    },
    onError: (error: unknown) => toast.error((error as Error).message || 'Sync failed'),
  });

  const { mutate: removeExchange, isPending: isRemoving } = useMutation({
    ...modelenceMutation('portfolio.removeExchange'),
    onSuccess: () => {
      onChanged();
      toast.success('Connection removed and credentials deleted');
    },
    onError: (error: unknown) => toast.error((error as Error).message || 'Could not remove'),
  });

  const confirmRemove = useCallback(() => {
    const ok = window.confirm(
      `Remove ${connection.label}? Its stored credential is deleted immediately and its ${connection.positions} imported balance${connection.positions === 1 ? '' : 's'} disappear from your portfolio.`
    );
    if (ok) removeExchange({ id: connection.id });
  }, [connection.id, connection.label, connection.positions, removeExchange]);

  const advice = useMemo(() => {
    if (connection.status === 'needs_reauth') {
      return legacyKey
        ? `${meta.label} rejected this key. Remove the connection and use the Connect with ${meta.label} button above.`
        : `${meta.label} has withdrawn this access — usually a revoked connection or a password change. Remove it and connect again.`;
    }
    if (connection.status === 'error') {
      return `Last read failed: ${connection.lastSyncError ?? 'unknown error'}. Balances below are from ${formatAgo(connection.lastSyncedAt)}.`;
    }
    return null;
  }, [connection.lastSyncError, connection.lastSyncedAt, connection.status, legacyKey, meta.label]);

  return (
    <article
      className={cn(
        'animate-rise rounded-xl border border-line bg-navy p-5 transition-colors hover:border-line-bright',
        isRemoving && 'opacity-40'
      )}
      style={{ animationDelay: `${Math.min(index, 6) * 50 + 100}ms` }}
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-md border border-gold-deep bg-gold/10 text-gold">
            <Building2 className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate font-medium text-bone">{connection.label}</h2>
              <span className="rounded border border-line bg-navy-light px-1.5 py-0.5 text-[11px] text-mute">
                {meta.label}
              </span>
              <span
                className={cn('rounded border px-1.5 py-0.5 text-[11px]', status.className)}
              >
                {status.label}
              </span>
            </div>
            {connection.keyHint && (
              <p className="num mt-1 truncate text-xs text-mute">
                {legacyKey ? 'Key' : 'Account'} {connection.keyHint}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-4">
          <div className="text-right">
            <p className="num text-lg font-semibold leading-none text-bone">
              {money(connection.value, { compact: true })}
            </p>
            <p className="mt-1 text-xs text-faint">
              {connection.positions} balance{connection.positions === 1 ? '' : 's'} · read{' '}
              {formatAgo(connection.lastSyncedAt)}
            </p>
          </div>

          <div className="flex items-center gap-1">
            <IconButton
              aria-label="Sync now"
              variant="ghost"
              size="sm"
              disabled={isSyncing || isRemoving}
              onClick={() => syncExchange({ id: connection.id })}
            >
              <RefreshCw className={cn('size-4', isSyncing && 'animate-spin')} />
            </IconButton>
            <IconButton
              aria-label={`Remove ${connection.label}`}
              variant="ghost"
              color="destructive"
              size="sm"
              disabled={isRemoving}
              onClick={confirmRemove}
            >
              <Trash2 className="size-4" />
            </IconButton>
          </div>
        </div>
      </div>

      {advice && (
        <p className="mt-4 flex items-start gap-2 rounded-md border border-loss-deep bg-loss/10 px-3 py-2 text-xs text-loss">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>{advice}</span>
        </p>
      )}

      {/*
        Not an error, and not urgent: this connection reads balances exactly as
        it always did. It is an invitation, phrased as one.

        It deliberately does not offer a one-click reconnect. Connecting by
        OAuth while the key connection still exists would produce two
        connections to the same account — the duplicate check compares a key id
        against an account id and cannot see they are the same — and every
        balance would be counted twice. So the removal has to come first, and
        the copy says why rather than hiding a footgun behind a button.
      */}
      {legacyKey && connection.status !== 'needs_reauth' && (
        <p className="mt-4 flex items-start gap-2 rounded-md border border-line-bright bg-navy-light px-3 py-2 text-xs text-bone-dim">
          <Info className="mt-0.5 size-3.5 shrink-0 text-gold" aria-hidden="true" />
          <span>
            This one still uses an API key you created. It keeps working, but signing in with{' '}
            {meta.label} instead is safer: {meta.label} enforces the read-only permissions itself,
            there is no secret of yours for us to hold, and you can revoke it from your own account
            page. Remove this connection first, then use{' '}
            <span className="text-bone">Connect with {meta.label}</span> above — running both at once
            would import the same balances twice.
          </span>
        </p>
      )}

      {/* A skipped balance is money the user has that this page isn't showing.
          Saying so is the difference between a gap and a wrong total. */}
      {connection.skippedAssets > 0 && (
        <p className="mt-3 text-xs text-faint">
          {connection.skippedAssets} balance{connection.skippedAssets === 1 ? '' : 's'} not imported —
          non-USD fiat and assets with no price feed.
        </p>
      )}
    </article>
  );
}
