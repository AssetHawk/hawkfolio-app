import { useCallback, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createQueryKey, modelenceMutation, modelenceQuery } from '@modelence/react-query';
import {
  AlertTriangle,
  Check,
  Copy,
  Eye,
  Info,
  Link2,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Wallet,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { EmptyState } from '@/client/components/EmptyState';
import Page from '@/client/components/Page';
import { BitcoinWalletConnectDialog } from '@/client/components/portfolio/BitcoinWalletConnectDialog';
import { Button } from '@/client/components/ui/Button';
import { IconButton } from '@/client/components/ui/IconButton';
import { Input } from '@/client/components/ui/Input';
import { Label } from '@/client/components/ui/Label';
import { Select } from '@/client/components/ui/Select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/client/components/ui/Tooltip';
import type { BitcoinWalletConnectResult } from '@/client/lib/bitcoinWalletConnect';
import { formatAgo } from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import { cn } from '@/client/lib/utils';
import {
  WALLET_CHAINS,
  WALLET_CHAIN_META,
  WALLET_NOTICE_COPY,
  type WalletChain,
  type WalletSummary,
  type WalletSyncResult,
} from '@/shared/portfolio';

const CHAIN_OPTIONS = WALLET_CHAINS.map((chain) => ({
  value: chain,
  label: `${WALLET_CHAIN_META[chain].label} · ${WALLET_CHAIN_META[chain].symbol}`,
}));

export default function WalletsPage() {
  const queryClient = useQueryClient();

  const { data, isLoading, error } = useQuery(modelenceQuery<WalletSummary[]>('portfolio.getWallets', {}));

  const invalidate = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['portfolio.getWallets'] });
    queryClient.invalidateQueries({ queryKey: createQueryKey('portfolio.getPortfolio', {}) });
    queryClient.invalidateQueries({ queryKey: ['portfolio.getHistory'] });
    // A sync also discovers NFTs, which land in the gallery rather than here.
    queryClient.invalidateQueries({ queryKey: createQueryKey('portfolio.getGallery', {}) });
  }, [queryClient]);

  const wallets = data ?? [];

  return (
    <Page seo={{ title: 'Wallets' }}>
      <div className="flex flex-col gap-6">
        <div className="animate-rise">
          <h1 className="text-2xl font-bold text-bone sm:text-[28px]">Wallets</h1>
          <p className="mt-1 max-w-2xl text-sm text-mute">
            Paste a public address and Hawkfolio reads its balances straight from the chain — so crypto
            quantities stop being something you maintain by hand. Eight networks, no API keys.
          </p>
        </div>

        <WatchOnlyNotice />

        <AddWalletForm onAdded={invalidate} />

        {error && (
          <div className="animate-fade-in rounded-lg border border-loss-deep bg-loss/10 px-4 py-3 text-sm text-loss">
            {(error as Error).message}
          </div>
        )}

        {isLoading && <div className="h-28 animate-pulse rounded-xl border border-line bg-navy" />}

        {!isLoading && wallets.length === 0 && (
          <EmptyState title="No addresses watched yet" icon={Eye}>
            Paste a public address in the form above and Hawkfolio starts reading its balances from
            the chain — and finds the NFTs and DeFi positions sitting behind them.
          </EmptyState>
        )}

        <div className="flex flex-col gap-3">
          {wallets.map((wallet, index) => (
            <WalletCard key={wallet.id} wallet={wallet} index={index} onChanged={invalidate} />
          ))}
        </div>
      </div>
    </Page>
  );
}

/**
 * Stated up front, because "connect wallet" means something scarier elsewhere.
 * There is no field in this app that could authorize a transaction.
 */
function WatchOnlyNotice() {
  return (
    <div className="animate-rise flex items-start gap-3 rounded-lg border border-gold-deep bg-gold/[0.07] px-4 py-3">
      <Eye className="mt-0.5 size-4 shrink-0 text-gold" aria-hidden="true" />
      <p className="text-sm text-bone-dim">
        <span className="font-medium text-bone">Watch-only.</span> Hawkfolio stores a public address and
        nothing else — never a seed phrase, private key, or signature. It can read balances and it
        cannot move funds.
      </p>
    </div>
  );
}

function AddWalletForm({ onAdded }: { onAdded: () => void }) {
  const [chain, setChain] = useState<WalletChain>('solana');
  const [address, setAddress] = useState('');
  const [label, setLabel] = useState('');
  const [pairing, setPairing] = useState(false);
  const meta = WALLET_CHAIN_META[chain];

  // Setup state, not user data: whether a WalletConnect project is configured at
  // all. Only fetched on the Bitcoin branch, which is the only chain that offers
  // the flow.
  const { data: wcSetup } = useQuery({
    ...modelenceQuery<{ projectId: string | null }>('portfolio.getWalletConnectSetup', {}),
    enabled: chain === 'bitcoin',
  });
  const projectId = wcSetup?.projectId ?? null;

  const { mutate: addWallet, isPending } = useMutation({
    ...modelenceMutation('portfolio.addWallet'),
    onSuccess: (result: unknown) => {
      const { positions, unknownTokens, synced, notice } = result as WalletSyncResult & {
        synced: boolean;
      };
      setAddress('');
      setLabel('');
      onAdded();

      if (!synced) {
        toast.error('Address saved, but the chain read failed — try Sync in a moment');
        return;
      }
      // The diagnosis, immediately — not just on the card the user has to go
      // find. Held longer than a normal toast because it asks them to do
      // something, and it stays on the card either way.
      if (notice) {
        toast(WALLET_NOTICE_COPY[notice].title, { duration: 8000 });
        return;
      }
      if (positions === 0) {
        toast.success('Address connected — no recognized assets held');
        return;
      }
      toast.success(
        `Imported ${positions} position${positions === 1 ? '' : 's'}` +
          (unknownTokens > 0 ? ` (${unknownTokens} other asset${unknownTokens === 1 ? '' : 's'} not valued)` : '')
      );
    },
    onError: (error: unknown) => toast.error((error as Error).message || 'Could not add wallet'),
  });

  const handleSubmit = useCallback(
    (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const trimmed = address.trim();
      if (!trimmed) return toast.error('Paste an address');
      addWallet({ chain, address: trimmed, label: label.trim() || undefined });
    },
    [addWallet, address, chain, label]
  );

  const handleConnected = useCallback(
    ({ account, siblings }: BitcoinWalletConnectResult) => {
      // The account identifier becomes the row's address; its siblings ride
      // along on the same row, so one wallet reads as one wallet.
      addWallet({
        chain: 'bitcoin',
        address: account,
        label: label.trim() || undefined,
        watchedAddresses: siblings,
      });
    },
    [addWallet, label]
  );

  return (
    <form
      onSubmit={handleSubmit}
      className="animate-rise rounded-xl border border-line bg-navy p-5 sm:p-6"
      style={{ animationDelay: '60ms' }}
    >
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end">
        <div className="space-y-2 lg:w-52">
          <Label htmlFor="wallet-chain">Chain</Label>
          <Select
            options={CHAIN_OPTIONS}
            value={chain}
            onValueChange={(next) => {
              setChain(next as WalletChain);
              // An address is only valid for one chain, so keeping it would
              // guarantee a validation error on submit.
              setAddress('');
            }}
          />
        </div>
        <div className="flex-1 space-y-2">
          <Label htmlFor="wallet-address">{meta.addressLabel ?? 'Address'}</Label>
          <Input
            id="wallet-address"
            className="num"
            placeholder={meta.addressHint}
            autoComplete="off"
            spellCheck={false}
            value={address}
            onChange={(event) => setAddress(event.target.value)}
          />
        </div>
        <div className="space-y-2 lg:w-40">
          <Label htmlFor="wallet-label">
            Label <span className="text-faint">(optional)</span>
          </Label>
          <Input
            id="wallet-label"
            placeholder="Main wallet"
            autoComplete="off"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
          />
        </div>
        <Button
          type="submit"
          color="primary"
          loading={isPending}
          leftIcon={<Plus className="size-4" />}
        >
          Connect
        </Button>
      </div>
      {chain === 'bitcoin' && (
        <div className="animate-fade-in mt-4 flex flex-wrap items-center gap-3 border-t border-line pt-4">
          <Button
            type="button"
            color="neutral"
            leftIcon={<Link2 className="size-4" />}
            disabled={!projectId || isPending}
            onClick={() => setPairing(true)}
          >
            Connect with WalletConnect
          </Button>
          <p className="max-w-md text-xs text-faint">
            {projectId
              ? 'Reads the addresses your wallet currently uses, then disconnects. No signing permission is requested.'
              : 'Unavailable until a WalletConnect project id is set in this app’s configuration.'}
          </p>
        </div>
      )}

      {/* Coverage up front, not in a footnote after the fact. */}
      <p key={chain} className="animate-fade-in mt-3 text-xs text-faint">
        {meta.coverage}
      </p>

      {projectId && (
        <BitcoinWalletConnectDialog
          open={pairing}
          onOpenChange={setPairing}
          projectId={projectId}
          onConnected={handleConnected}
        />
      )}
    </form>
  );
}

function WalletCard({
  wallet,
  index,
  onChanged,
}: {
  wallet: WalletSummary;
  index: number;
  onChanged: () => void;
}) {
  const money = useMoney();
  const [copied, setCopied] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draftLabel, setDraftLabel] = useState(wallet.label);
  const meta = WALLET_CHAIN_META[wallet.chain];
  const noticeCopy = wallet.notice ? WALLET_NOTICE_COPY[wallet.notice] : null;

  const { mutate: syncWallet, isPending: isSyncing } = useMutation({
    ...modelenceMutation('portfolio.syncWallet'),
    onSuccess: (result: unknown) => {
      const { positions, nftCollections } = result as WalletSyncResult;
      onChanged();
      toast.success(
        `Synced — ${positions} position${positions === 1 ? '' : 's'} on chain` +
          // NFTs don't show up in this wallet's value, so say where they went.
          (nftCollections > 0
            ? `, plus ${nftCollections} NFT collection${nftCollections === 1 ? '' : 's'} in the gallery`
            : '')
      );
    },
    onError: (error: unknown) => toast.error((error as Error).message || 'Sync failed'),
  });

  const { mutate: removeWallet, isPending: isRemoving } = useMutation({
    ...modelenceMutation('portfolio.removeWallet'),
    onSuccess: () => {
      onChanged();
      toast.success('Wallet disconnected');
    },
    onError: (error: unknown) => toast.error((error as Error).message || 'Could not disconnect'),
  });

  const { mutate: renameWallet, isPending: isRenaming } = useMutation({
    ...modelenceMutation('portfolio.renameWallet'),
    onSuccess: () => {
      setRenaming(false);
      onChanged();
      toast.success('Wallet renamed');
    },
    // The draft stays on screen on failure — retyping a name the user already
    // typed is the wrong way to report a network blip.
    onError: (error: unknown) => toast.error((error as Error).message || 'Could not rename'),
  });

  const trimmedDraft = draftLabel.trim();
  // Saving the name it already has is a no-op the server would accept; there's
  // no reason to spend a round trip on it.
  const canSave = trimmedDraft.length > 0 && trimmedDraft !== wallet.label;

  const startRenaming = useCallback(() => {
    setDraftLabel(wallet.label);
    setRenaming(true);
  }, [wallet.label]);

  const submitRename = useCallback(() => {
    if (!canSave) {
      setRenaming(false);
      return;
    }
    renameWallet({ id: wallet.id, label: trimmedDraft });
  }, [canSave, renameWallet, trimmedDraft, wallet.id]);

  const copyAddress = useCallback(() => {
    navigator.clipboard.writeText(wallet.address).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      },
      () => toast.error('Could not copy')
    );
  }, [wallet.address]);

  const neverRead = wallet.lastSyncedAt === null;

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
            <Wallet className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            {renaming ? (
              <form
                className="animate-fade-in flex items-center gap-1.5"
                onSubmit={(event) => {
                  event.preventDefault();
                  submitRename();
                }}
              >
                <Input
                  aria-label={`Name for ${wallet.address}`}
                  autoFocus
                  autoComplete="off"
                  maxLength={40}
                  className="h-8 w-44 text-sm"
                  value={draftLabel}
                  onChange={(event) => setDraftLabel(event.target.value)}
                  // Escape backs out, which is what every rename field anywhere
                  // does — a user who opened this by mistake shouldn't need the
                  // mouse to close it.
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') setRenaming(false);
                  }}
                />
                <IconButton
                  type="submit"
                  aria-label="Save name"
                  variant="ghost"
                  size="sm"
                  loading={isRenaming}
                  disabled={!canSave}
                  className="shrink-0"
                >
                  <Check className="size-4" />
                </IconButton>
                <IconButton
                  type="button"
                  aria-label="Cancel rename"
                  variant="ghost"
                  size="sm"
                  disabled={isRenaming}
                  className="shrink-0"
                  onClick={() => setRenaming(false)}
                >
                  <X className="size-4" />
                </IconButton>
              </form>
            ) : (
              <div className="flex items-center gap-2">
                <h2 className="truncate font-medium text-bone">{wallet.label}</h2>
                <IconButton
                  aria-label={`Rename ${wallet.label}`}
                  variant="ghost"
                  size="sm"
                  disabled={isRemoving}
                  className="shrink-0"
                  onClick={startRenaming}
                >
                  <Pencil className="size-3.5" />
                </IconButton>
                <span className="shrink-0 rounded border border-line bg-navy-light px-1.5 py-0.5 text-[11px] text-mute">
                  {meta.label}
                </span>
                {/* Only ever shown when it's true: a row reading seven addresses
                    must not look like a row reading the one below it. */}
                {wallet.addressCount > 1 && (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <span className="num shrink-0 cursor-help rounded border border-line bg-navy-light px-1.5 py-0.5 text-[11px] text-mute">
                          {wallet.addressCount} addresses
                        </span>
                      }
                    />
                    <TooltipContent>
                      One wallet, read across {wallet.addressCount} addresses of the same account.
                      The set was captured when you connected — reconnect after your wallet moves
                      onto new addresses.
                    </TooltipContent>
                  </Tooltip>
                )}
              </div>
            )}
            <button
              type="button"
              onClick={copyAddress}
              title="Copy address"
              className="num mt-1 flex max-w-full items-center gap-1.5 text-xs text-mute transition-colors hover:text-bone-dim"
            >
              <span className="truncate">{wallet.address}</span>
              {copied ? (
                <Check className="size-3 shrink-0 text-gold" aria-hidden="true" />
              ) : (
                <Copy className="size-3 shrink-0" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        <div className="flex items-center gap-4">
          <div className="text-right">
            <p className="num text-lg font-semibold leading-none text-bone">
              {money(wallet.value, { compact: true })}
            </p>
            <p className="mt-1 text-xs text-faint">
              {wallet.positions} position{wallet.positions === 1 ? '' : 's'} · read{' '}
              {formatAgo(wallet.lastSyncedAt)}
            </p>
          </div>

          <div className="flex items-center gap-1">
            <IconButton
              aria-label="Sync now"
              variant="ghost"
              size="sm"
              disabled={isSyncing || isRemoving}
              onClick={() => syncWallet({ id: wallet.id })}
            >
              <RefreshCw className={cn('size-4', isSyncing && 'animate-spin')} />
            </IconButton>
            <IconButton
              aria-label={`Disconnect ${wallet.label}`}
              variant="ghost"
              color="destructive"
              size="sm"
              disabled={isRemoving}
              onClick={() => removeWallet({ id: wallet.id })}
            >
              <Trash2 className="size-4" />
            </IconButton>
          </div>
        </div>
      </div>

      {wallet.lastSyncError && (
        <p className="mt-4 flex items-start gap-2 rounded-md border border-loss-deep bg-loss/10 px-3 py-2 text-xs text-loss">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>
            Last read failed: {wallet.lastSyncError}. The balances above are from{' '}
            {formatAgo(wallet.lastSyncedAt)}.
          </span>
        </p>
      )}

      {/*
        A specific, chain-derived reason beats the generic line below, so it
        replaces it rather than stacking with it. Gold, not red: nothing has
        failed here — the app read the chain correctly and has something useful
        to tell you.
      */}
      {noticeCopy && !wallet.lastSyncError && (
        <div className="animate-fade-in mt-4 flex items-start gap-2.5 rounded-md border border-gold-deep bg-gold/[0.07] px-3 py-2.5">
          <Info className="mt-0.5 size-3.5 shrink-0 text-gold" aria-hidden="true" />
          <p className="text-xs text-bone-dim">
            <span className="font-medium text-bone">{noticeCopy.title}.</span> {noticeCopy.detail}
          </p>
        </div>
      )}

      {/*
        Where an address carries no checksum, a typo is a perfectly valid address
        that simply isn't yours — and an empty result is the only symptom. Say so
        rather than letting the user conclude they're broke. Where the format
        *is* checksummed, say the opposite, so nobody hunts for an impossible typo.
      */}
      {!noticeCopy && !neverRead && wallet.positions === 0 && !wallet.lastSyncError && (
        <p className="mt-4 rounded-md border border-line bg-navy-light px-3 py-2 text-xs text-mute">
          This address holds nothing we recognize.{' '}
          {meta.typoRisk ??
            'The address checksum is valid, so this really is the account — it just holds nothing Hawkfolio values.'}
        </p>
      )}

      {wallet.unknownTokens > 0 && (
        <p className="mt-3 flex items-center gap-1.5 text-xs text-faint">
          <Tooltip>
            <TooltipTrigger
              render={
                <span className="cursor-help border-b border-dotted border-line-bright">
                  {wallet.unknownTokens} other asset
                  {wallet.unknownTokens === 1 ? '' : 's'} not valued
                </span>
              }
            />
            <TooltipContent>{meta.coverage}</TooltipContent>
          </Tooltip>
        </p>
      )}
    </article>
  );
}
