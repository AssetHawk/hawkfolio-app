/**
 * The client half of two-factor authentication.
 *
 * ## Why this is a wrapper and not a redirect
 *
 * The obvious design is: let a query fail with `TWO_FACTOR_REQUIRED`, catch it,
 * redirect to `/2fa`. That works, but it means every page has to know about the
 * error code, and a page that forgets shows a broken screen full of red instead
 * of a challenge. Wrapping the routes inverts it — the challenge is decided once,
 * above everything, and a page added next year is covered without its author
 * doing anything.
 *
 * The server does not trust this. `requireOwner` rejects every portfolio query
 * from an unverified session regardless of what the browser renders; this exists
 * so the user sees a code field rather than forty error messages.
 */

import { useCallback, useState } from 'react';
import type { ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { modelenceMutation, modelenceQuery } from '@modelence/react-query';
import { logout, useSession } from 'modelence/client';
import { KeyRound, ShieldCheck } from 'lucide-react';
import { AuthNotice } from '@/client/components/auth/AuthNotice';
import { Button } from '@/client/components/ui/Button';
import { Input } from '@/client/components/ui/Input';

/** Mirrors `TwoFactorStatus` on the server. */
export type TwoFactorStatus = {
  enabled: boolean;
  pending: boolean;
  sessionVerified: boolean;
  recoveryCodesRemaining: number;
  confirmedAt: string | null;
  encryptionReady: boolean;
};

/**
 * Shared query options so the account page and the gate read one cached answer.
 *
 * `staleTime: 0` because the whole app's visibility hangs on this: after the
 * challenge is passed the cache is invalidated and the refetch must reflect it
 * immediately, not in five minutes.
 */
export function twoFactorStatusQuery() {
  return { ...modelenceQuery<TwoFactorStatus>('portfolio.getTwoFactorStatus', {}), staleTime: 0 };
}

export function useTwoFactorStatus() {
  const { user } = useSession();
  return useQuery({ ...twoFactorStatusQuery(), enabled: Boolean(user) });
}

export function TwoFactorGate({ children }: { children: ReactNode }) {
  const { user } = useSession();
  const { data, isLoading } = useTwoFactorStatus();

  // Signed out is not this component's problem — `PrivateRoute` and the server
  // both handle it, and a visitor reading the landing page must not be blocked
  // on a query that will never run.
  if (!user) return <>{children}</>;

  /*
   * Render nothing while the status is unknown, rather than rendering the page
   * optimistically. Flashing a dashboard for 200ms before replacing it with a
   * challenge looks exactly like a security bug even though it is not, and on a
   * slow connection "exactly like a security bug" lasts long enough to screenshot.
   */
  if (isLoading) return null;

  if (data?.enabled && !data.sessionVerified) return <TwoFactorChallenge />;

  return <>{children}</>;
}

function TwoFactorChallenge() {
  const queryClient = useQueryClient();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);

  const { mutateAsync: verify, isPending } = useMutation(
    modelenceMutation('portfolio.verifyTwoFactor')
  );

  const submit = useCallback(async () => {
    setError(null);
    try {
      await verify({ code });
      /*
       * Everything cached was fetched by a session that could not read anything,
       * so it is all either empty or an error. Clearing the whole cache is the
       * honest move — invalidating only the status query would leave the pages
       * behind it rendering stale failures until each one happened to refetch.
       */
      await queryClient.resetQueries();
    } catch (caught) {
      setError((caught as Error).message);
      setCode('');
    }
  }, [code, queryClient, verify]);

  const isRecovery = code.replace(/[^0-9a-zA-Z]/g, '').length > 6;

  return (
    <div className="flex min-h-[70vh] items-center justify-center px-4">
      <div className="animate-rise w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-4 flex size-11 items-center justify-center rounded-full border border-gold/30 bg-gold/10">
            <ShieldCheck className="size-5 text-gold" aria-hidden />
          </div>
          <h1 className="font-display text-xl font-extrabold tracking-[-0.02em] text-bone">
            Two-factor verification
          </h1>
          <p className="mt-1.5 text-sm leading-relaxed text-mute">
            Enter the 6-digit code from your authenticator app to reach your portfolio.
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (code && !isPending) submit();
          }}
        >
          <Input
            autoFocus
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="000000"
            /*
             * `one-time-code` is what lets iOS and Android offer the code from
             * the SMS/authenticator sheet above the keyboard. `inputMode` stays
             * off `numeric` because this field also takes recovery codes, which
             * are letters — a numeric keypad would make them untypeable on a
             * phone, on the exact screen someone reaches for when their phone
             * is the thing that broke.
             */
            autoComplete="one-time-code"
            spellCheck={false}
            aria-label="Authentication code"
            className={
              isRecovery
                ? 'text-center font-mono text-base tracking-[0.15em]'
                : 'text-center font-mono text-lg tracking-[0.4em]'
            }
          />

          {error && (
            <AuthNotice tone="error" className="mt-3">
              {error}
            </AuthNotice>
          )}

          <Button
            type="submit"
            className="mt-4 w-full"
            loading={isPending}
            disabled={!code}
          >
            Verify
          </Button>
        </form>

        <div className="mt-6 border-t border-line pt-4 text-center">
          <p className="flex items-center justify-center gap-1.5 text-xs text-mute">
            <KeyRound className="size-3.5" aria-hidden />
            Lost your phone? Enter one of your recovery codes above.
          </p>
          <button
            type="button"
            onClick={() => {
              logout()
                .catch(() => {})
                .finally(() => {
                  window.location.href = '/';
                });
            }}
            className="mt-3 text-xs text-mute underline-offset-4 transition-colors hover:text-gold hover:underline"
          >
            Sign out instead
          </button>
        </div>
      </div>
    </div>
  );
}
