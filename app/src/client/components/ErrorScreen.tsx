import { Component, type ErrorInfo, type ReactNode } from 'react';
import { useRouteError } from 'react-router-dom';
import { AlertTriangle, RefreshCw, Home, Mail } from 'lucide-react';
import HawkMark from '@/client/components/HawkMark';
import { Button } from '@/client/components/ui/Button';
import { describeError, isStaleBundleError } from '@/client/lib/errors';

/**
 * What the user sees instead of a blank page.
 *
 * Deliberately **not** wrapped in `<Page>`. The nav shell reads the session and
 * renders ten links; if the thing that threw was in that shell, or the session
 * itself, reusing it here would throw again and produce the white screen this
 * component exists to prevent. So this renders its own minimal chrome and
 * imports nothing that touches app data.
 */

/** Support address, so a stuck user has somewhere to go that isn't the back button. */
const SUPPORT_EMAIL = 'support@hawkfolio.app';

interface ErrorScreenProps {
  error: unknown;
  /**
   * Where the failure was caught. Shown in the copyable details rather than the
   * headline — it means something to you and nothing to a customer.
   */
  scope: string;
}

export function ErrorScreen({ error, scope }: ErrorScreenProps) {
  const stale = isStaleBundleError(error);
  const message = describeError(error);

  return (
    <div className="flex min-h-screen items-center justify-center bg-navy-deep px-5 py-10">
      <div className="w-full max-w-lg animate-rise">
        <div className="mb-8 flex items-center gap-2.5">
          <HawkMark className="size-6 shrink-0 text-gold" />
          <span className="font-display text-[18px] font-bold tracking-[-0.02em] text-bone">
            hawkfolio
          </span>
        </div>

        <div className="rounded-xl border border-line bg-navy p-6 sm:p-7">
          <div className="flex items-start gap-3">
            <span
              className={
                'mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg ' +
                (stale ? 'bg-gold/10 text-gold' : 'bg-loss/10 text-loss')
              }
            >
              {stale ? (
                <RefreshCw className="size-4.5" aria-hidden="true" />
              ) : (
                <AlertTriangle className="size-4.5" aria-hidden="true" />
              )}
            </span>
            <div>
              <h1 className="text-lg font-bold text-bone">
                {stale ? 'hawkfolio has been updated' : 'This page stopped working'}
              </h1>
              <p className="mt-1.5 text-sm leading-relaxed text-mute">
                {stale
                  ? 'A newer version was released while this tab was open, so part of the app could not load. Reloading picks up the new version.'
                  : 'Something in this page threw an error, so it stopped rather than showing you numbers it could not stand behind. Your data is untouched — nothing here writes anything.'}
              </p>
            </div>
          </div>

          <div className="mt-6 flex flex-wrap gap-2.5">
            {/*
              A real reload, not a react-router navigation. Whatever broke may
              have left the router or the query cache in a bad state, and the
              point of this screen is to be the one thing that always works.
            */}
            <Button
              onClick={() => window.location.reload()}
              leftIcon={<RefreshCw className="size-4" />}
            >
              Reload this page
            </Button>
            {!stale && (
              <Button
                variant="outline"
                onClick={() => {
                  window.location.href = '/';
                }}
                leftIcon={<Home className="size-4" />}
              >
                Back to overview
              </Button>
            )}
          </div>

          {!stale && (
            <details className="group mt-6 border-t border-line/70 pt-4">
              <summary className="cursor-pointer text-xs text-faint transition-colors hover:text-mute">
                Technical details
              </summary>
              {/*
                Shown, not hidden. A user who can copy one line into an email is
                the difference between a bug you can fix and "it broke sometimes".
                It is the message only — never a stack trace, which can carry
                file paths and inlined values.
              */}
              <p className="num mt-2.5 rounded-lg border border-line/70 bg-navy-deep px-3 py-2.5 text-[11px] leading-relaxed break-words text-bone-dim">
                {scope}: {message}
              </p>
              <a
                href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(
                  'hawkfolio error',
                )}&body=${encodeURIComponent(`What I was doing:\n\n\n---\n${scope}: ${message}`)}`}
                className="mt-3 inline-flex items-center gap-1.5 text-xs text-mute transition-colors hover:text-gold"
              >
                <Mail className="size-3.5" aria-hidden="true" />
                Send this to support
              </a>
            </details>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * The `errorElement` for every route.
 *
 * React Router catches render errors per route and hands them over through
 * `useRouteError`, which is why this is a function component and the class
 * boundary below is only needed for what sits *outside* the router.
 */
export function RouteError() {
  const error = useRouteError();
  // Kept, deliberately: this screen shows one line, and the console is where
  // the stack still lives for anyone who opens dev tools.
  console.error('[route error]', error);
  return <ErrorScreen error={error} scope="route" />;
}

interface BoundaryState {
  error: unknown | null;
}

/**
 * Catches what the router cannot: the providers above `RouterProvider`.
 *
 * Route-level `errorElement` covers every page, but an error thrown by the
 * tooltip provider, the toaster, or the router's own construction happens
 * outside all of them — and that is exactly the case that produces a white
 * screen with nothing in it at all.
 */
export class AppErrorBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return { error };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error('[app error]', error, info.componentStack);
  }

  render() {
    if (this.state.error !== null) {
      return <ErrorScreen error={this.state.error} scope="app" />;
    }
    return this.props.children;
  }
}
