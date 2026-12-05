/**
 * Where an exchange sends the browser back to after its consent screen.
 *
 * One route serves every OAuth exchange — the exchange is a path parameter, and
 * which credential to redeem the code against is decided server-side from the
 * signed state rather than from the URL, so a tampered path cannot redirect a
 * code at the wrong adapter. The parameter is used for wording only.
 *
 * The page has one job and no controls: take `code` and `state` out of the
 * query string, hand them to the server, and get the user back to the
 * exchanges page. It exists as a route rather than a server redirect because
 * the redemption has to happen inside the user's authenticated session, and
 * the session lives in the client.
 *
 * Two details that are easy to get wrong:
 *
 * - **The code is single-use.** React runs effects twice in development, and a
 *   second redemption of the same code fails — so the attempt is guarded by a
 *   ref rather than by the effect's dependency list.
 * - **The URL holds a live credential** until it is redeemed. It is scrubbed
 *   from the address bar immediately with `replaceState`, so it doesn't end up
 *   in history, in a screenshot, or in a `Referer` header on the next click.
 */

import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createQueryKey, modelenceMutation } from '@modelence/react-query';
import { AlertTriangle, Loader2 } from 'lucide-react';
import toast from 'react-hot-toast';
import Page from '@/client/components/Page';
import { Button } from '@/client/components/ui/Button';
import { EXCHANGE_META, type ExchangeId, type ExchangeSyncResult } from '@/shared/exchanges';

export default function ExchangeOAuthCallbackPage() {
  const [params] = useSearchParams();
  const { exchange } = useParams<{ exchange: string }>();
  // Falls back to a generic noun rather than echoing the path back at the
  // reader: an unrecognised segment means the URL was mangled, and printing it
  // would put attacker-chosen text on the page.
  const known = EXCHANGE_META[exchange as ExchangeId]?.label ?? null;
  const label = known ?? 'exchange';
  const sender = known ?? 'the exchange';
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const attempted = useRef(false);
  const [failure, setFailure] = useState<string | null>(null);

  const { mutate: complete } = useMutation({
    ...modelenceMutation('portfolio.completeExchangeOAuth'),
    onSuccess: (result: unknown) => {
      const { positions, skippedAssets, synced } = result as ExchangeSyncResult & { synced: boolean };

      queryClient.invalidateQueries({ queryKey: ['portfolio.getExchanges'] });
      queryClient.invalidateQueries({ queryKey: createQueryKey('portfolio.getPortfolio', {}) });
      queryClient.invalidateQueries({ queryKey: ['portfolio.getHistory'] });

      if (!synced) {
        toast.error('Connected, but the first read failed — try Sync in a moment');
      } else if (positions === 0) {
        toast.success('Connected — no balances to import');
      } else {
        toast.success(
          `Imported ${positions} balance${positions === 1 ? '' : 's'}` +
            (skippedAssets > 0 ? ` (${skippedAssets} skipped)` : '')
        );
      }

      navigate('/exchanges', { replace: true });
    },
    onError: (error: unknown) => setFailure((error as Error).message || 'Could not finish the connection'),
  });

  useEffect(() => {
    if (attempted.current) return;
    attempted.current = true;

    const code = params.get('code');
    const state = params.get('state');
    // Both exchanges report a refusal in the query string rather than by not
    // redirecting, so "the user pressed Deny" arrives here looking like a
    // callback. It is not an error worth a red panel.
    const denied = params.get('error');

    // Strip the credential from the address bar before anything else happens.
    window.history.replaceState(null, '', window.location.pathname);

    if (denied) {
      toast('Connection cancelled');
      navigate('/exchanges', { replace: true });
      return;
    }
    if (!code || !state) {
      setFailure(
        `That link is missing the information ${sender} was supposed to send back. Start the connection again.`
      );
      return;
    }

    complete({ code, state });
  }, [complete, navigate, params, sender]);

  return (
    <Page seo={{ title: 'Connecting' }}>
      <div className="flex min-h-[50vh] items-center justify-center">
        {failure ? (
          <div className="animate-rise max-w-md rounded-xl border border-loss-deep bg-loss/10 px-5 py-6 text-center">
            <AlertTriangle className="mx-auto size-5 text-loss" aria-hidden="true" />
            <p className="mt-3 text-sm text-bone-dim">{failure}</p>
            <Button
              className="mt-4"
              color="primary"
              onClick={() => navigate('/exchanges', { replace: true })}
            >
              Back to exchanges
            </Button>
          </div>
        ) : (
          <div className="animate-fade-in text-center">
            <Loader2 className="mx-auto size-6 animate-spin text-gold" aria-hidden="true" />
            <p className="mt-3 text-sm text-mute">Finishing the {label} connection…</p>
          </div>
        )}
      </div>
    </Page>
  );
}
