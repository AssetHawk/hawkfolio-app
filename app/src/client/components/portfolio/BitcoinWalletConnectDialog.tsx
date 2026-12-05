import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, Eye, QrCode } from 'lucide-react';
import { Button } from '@/client/components/ui/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/client/components/ui/Dialog';
import { Spinner } from '@/client/components/ui/Spinner';
import {
  connectBitcoinWallet,
  pairingQrCode,
  type BitcoinWalletConnectResult,
} from '@/client/lib/bitcoinWalletConnect';

/**
 * Pairs with a Bitcoin wallet and hands back the addresses it reports.
 *
 * The pairing lives for exactly as long as this dialog: opening it starts the
 * relay client, closing it aborts, and reading the addresses tears the session
 * down immediately. Nothing signing-capable is requested — see
 * `bitcoinWalletConnect.ts` for what the session is scoped to and why.
 */
export function BitcoinWalletConnectDialog({
  open,
  onOpenChange,
  projectId,
  onConnected,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  onConnected: (result: BitcoinWalletConnectResult) => void;
}) {
  const [uri, setUri] = useState<string | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open) return;

    const controller = new AbortController();
    abortRef.current = controller;
    setUri(null);
    setQr(null);
    setError(null);
    setCopied(false);

    connectBitcoinWallet({
      projectId,
      signal: controller.signal,
      onUri: (next) => {
        if (controller.signal.aborted) return;
        setUri(next);
        // The QR encoder is loaded on demand and can fail; the copyable URI
        // below is the fallback, so a failed render is not a failed pairing.
        pairingQrCode(next)
          .then((dataUrl) => !controller.signal.aborted && setQr(dataUrl))
          .catch(() => {});
      },
    })
      .then((result) => {
        if (controller.signal.aborted) return;
        onConnected(result);
        onOpenChange(false);
      })
      .catch((cause: unknown) => {
        // A cancel is the user closing the dialog, not a failure to report.
        if (controller.signal.aborted) return;
        setError((cause as Error).message || 'Could not connect to your wallet');
      });

    return () => controller.abort();
    // `onConnected` is intentionally not a dependency: a new function identity
    // on every parent render would restart the pairing mid-scan.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, projectId]);

  const handleCopy = useCallback(() => {
    if (!uri) return;
    void navigator.clipboard.writeText(uri);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  }, [uri]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) abortRef.current?.abort();
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="text-bone">Connect a Bitcoin wallet</DialogTitle>
          <DialogDescription>
            Scan this with your wallet, or paste the link into it. Hawkfolio asks for one thing —
            the list of addresses your wallet uses — and disconnects as soon as it has them.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col items-center gap-4 py-2">
          {error ? (
            <p className="w-full rounded-lg border border-loss-deep bg-loss/10 px-4 py-3 text-sm text-loss">
              {error}
            </p>
          ) : qr ? (
            <img
              src={qr}
              alt="WalletConnect pairing code"
              className="animate-fade-in size-60 rounded-xl border border-line-bright"
            />
          ) : (
            <div className="flex size-60 flex-col items-center justify-center gap-3 rounded-xl border border-line text-faint">
              {uri ? <QrCode className="size-6" aria-hidden="true" /> : <Spinner />}
              <span className="text-xs">{uri ? 'Use the link below' : 'Opening a session…'}</span>
            </div>
          )}

          {uri && !error && (
            <Button
              type="button"
              color="neutral"
              onClick={handleCopy}
              leftIcon={
                copied ? <Check className="size-4" /> : <Copy className="size-4" />
              }
            >
              {copied ? 'Link copied' : 'Copy link instead'}
            </Button>
          )}
        </div>

        <div className="flex items-start gap-3 rounded-lg border border-gold-deep bg-gold/[0.07] px-4 py-3">
          <Eye className="mt-0.5 size-4 shrink-0 text-gold" aria-hidden="true" />
          <p className="text-xs text-bone-dim">
            Your wallet may still show a general approval screen. This session requests no signing
            permission at all, so nothing here can spend, and it is closed the moment your addresses
            are read. The addresses are a snapshot — as your wallet moves onto new ones, reconnect,
            or paste an extended key instead to cover them permanently.
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
