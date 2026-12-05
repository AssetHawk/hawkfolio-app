/**
 * Your data, and the door out.
 *
 * Both halves of this page are legal obligations rather than product features
 * (GDPR Art. 15/20 and Art. 17), which shapes the tone: no dark patterns, no
 * "are you sure you want to lose all your amazing insights?", no burying the
 * delete button. The export is offered first and pointed at from the delete
 * flow, because the one genuinely helpful thing to say to someone leaving is
 * "take your data with you".
 */

import { useCallback, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { modelenceMutation, modelenceQuery } from '@modelence/react-query';
import { logout, useSession } from 'modelence/client';
import { Download, KeyRound, ShieldAlert, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import Page from '@/client/components/Page';
import { AuthNotice } from '@/client/components/auth/AuthNotice';
import { AlertPrefsSection } from '@/client/components/account/AlertPrefsSection';
import { CurrencySection } from '@/client/components/account/CurrencySection';
import { TwoFactorSection } from '@/client/components/auth/TwoFactorSection';
import { Button } from '@/client/components/ui/Button';
import { Input } from '@/client/components/ui/Input';
import { Label } from '@/client/components/ui/Label';

/** Mirrors `DataExport` on the server; only the parts this page reads. */
type DataExport = {
  exportedAt: string;
  counts: Record<string, number>;
};

const COUNT_LABELS: Record<string, string> = {
  holdings: 'positions',
  wallets: 'wallets',
  nftCollections: 'NFT collections',
  dailyHistory: 'days of history',
};

function Section({
  title,
  description,
  children,
  tone = 'normal',
}: {
  title: string;
  description: string;
  children: React.ReactNode;
  tone?: 'normal' | 'danger';
}) {
  return (
    <section
      className={`animate-rise rounded-lg border p-5 sm:p-6 ${
        tone === 'danger'
          ? 'border-loss/35 bg-loss/[0.04]'
          : 'border-line bg-navy/60'
      }`}
    >
      <h2
        className={`font-display text-base font-bold tracking-[-0.01em] ${
          tone === 'danger' ? 'text-loss' : 'text-bone'
        }`}
      >
        {title}
      </h2>
      <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-mute">{description}</p>
      <div className="mt-5">{children}</div>
    </section>
  );
}

export default function AccountPage() {
  const { user } = useSession();
  const queryClient = useQueryClient();

  const [isExporting, setIsExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportSummary, setExportSummary] = useState<string | null>(null);

  const [isConfirmingDelete, setIsConfirmingDelete] = useState(false);
  const [password, setPassword] = useState('');
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const { mutateAsync: deleteAccount, isPending: isDeleting } = useMutation(
    modelenceMutation('portfolio.deleteMyAccount')
  );

  /**
   * Fetched imperatively rather than with `useQuery`, because a data export is
   * an action the user takes — not state the page is showing. A live query
   * would pull the whole portfolio into memory on every visit for nothing, and
   * refetch it on window focus.
   */
  const handleExport = useCallback(async () => {
    setIsExporting(true);
    setExportError(null);
    setExportSummary(null);
    try {
      const data = await queryClient.fetchQuery({
        ...modelenceQuery<DataExport>('portfolio.exportMyData', {}),
        // Never serve a cached copy: the point of pressing this is to get the
        // data as it stands right now.
        staleTime: 0,
        gcTime: 0,
      });

      const stamp = new Date().toISOString().slice(0, 10);
      const blob = new Blob([JSON.stringify(data, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `hawkfolio-export-${stamp}.json`;
      /**
       * In the DOM before clicking, and revoked on a later tick.
       *
       * Both matter: Firefox ignores `.click()` on a detached anchor, and the
       * download is started asynchronously — revoking the blob in the same tick
       * can pull the data out from under it, which fails as an empty or
       * cancelled file rather than as an error anyone would see. The revoke is
       * still required, or the entire export stays in memory until the tab
       * closes.
       */
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);

      const parts = Object.entries(data.counts)
        .filter(([, n]) => n > 0)
        .map(([key, n]) => `${n} ${COUNT_LABELS[key] ?? key}`);
      setExportSummary(
        parts.length > 0 ? `Downloaded ${parts.join(', ')}.` : 'Downloaded — there was no data to include yet.'
      );
    } catch (caught) {
      setExportError((caught as Error).message);
    } finally {
      setIsExporting(false);
    }
  }, [queryClient]);

  const handleDelete = useCallback(async () => {
    setDeleteError(null);
    try {
      await deleteAccount({ password });
      /**
       * The server has already destroyed the session, but the client still
       * holds a cached user and a query cache full of the deleted portfolio.
       * A hard navigation after `logout()` is the only way to be sure none of
       * it survives in memory on a shared machine.
       *
       * `logout()` may itself fail — its session is already gone server-side —
       * which must not block the redirect.
       */
      await logout().catch(() => {});
      window.location.href = '/?deleted=1';
    } catch (caught) {
      setDeleteError((caught as Error).message);
    }
  }, [deleteAccount, password]);

  return (
    <Page
      seo={{
        title: 'Account — hawkfolio',
        description: 'Download a copy of your data, or close your hawkfolio account.',
      }}
    >
      <header className="mb-6">
        <h1 className="font-display text-2xl font-extrabold tracking-[-0.02em] text-bone">
          Account
        </h1>
        <p className="mt-1 text-sm text-mute">
          Signed in as <span className="text-bone-dim">{user?.handle}</span>
        </p>
      </header>

      <div className="flex flex-col gap-5">
        {/*
          First on the page, above the export and the delete button. This is the
          only section here that makes the account safer rather than emptier, and
          it is the one most people came looking for.
        */}
        <Section
          title="Two-factor authentication"
          description="A second step from an app on your phone. With it on, knowing your password is not enough to reach your portfolio — every page, and the export below, stays locked until a code is entered."
        >
          <TwoFactorSection />
        </Section>

        <Section
          title="Email alerts"
          description="The same action items your DeFi overview shows, checked every six hours and emailed when something new appears. You are only told about a condition once — unless it gets worse, in which case you are told again. Nothing is sent until you switch this on."
        >
          <AlertPrefsSection />
        </Section>

        <Section
          title="Display currency"
          description="Which currency figures are shown in. Nothing is re-recorded: prices, cost basis and your net-worth history stay in dollars, and this only changes the last step before a number reaches the screen — so switching back and forth loses nothing."
        >
          <CurrencySection />
        </Section>

        {/*
          There is no authenticated "change password" in the framework — the
          emailed reset link is the only mechanism there is — so this section is
          a signpost to that flow rather than a form.
        */}
        <Section
          title="Password"
          description="Changing your password is done through an emailed link, so that a borrowed or unlocked machine can't be used to lock you out of your own account. The link lasts one hour, and using it signs out every other session."
        >
          <Link to="/forgot-password">
            <Button variant="outline" leftIcon={<KeyRound className="size-4" />}>
              Email me a reset link
            </Button>
          </Link>
        </Section>

        <Section
          title="Download your data"
          description="A complete copy of everything hawkfolio stores for you — positions, wallet addresses, NFT collections and your daily net worth history — as one JSON file. Live prices and gains are not included: they are calculated fresh every time you open the app and are never stored."
        >
          <div className="flex flex-wrap items-center gap-3">
            <Button
              onClick={handleExport}
              loading={isExporting}
              leftIcon={<Download className="size-4" />}
            >
              Download my data
            </Button>
            {exportSummary && (
              <span className="text-sm text-gain">{exportSummary}</span>
            )}
          </div>
          {exportError && (
            <AuthNotice tone="error" className="mt-4">
              {exportError}
            </AuthNotice>
          )}
        </Section>

        <Section
          tone="danger"
          title="Delete your account"
          description="This erases your positions, wallets, NFT collections and history, and closes your account. It cannot be undone and there is no recovery window — we do not keep a backup copy of your portfolio to restore from."
        >
          {!isConfirmingDelete ? (
            <Button
              variant="outline"
              color="destructive"
              leftIcon={<Trash2 className="size-4" />}
              onClick={() => setIsConfirmingDelete(true)}
            >
              Delete my account
            </Button>
          ) : (
            <div className="max-w-md animate-slide-down">
              <div className="mb-4 flex gap-2.5 rounded-md border border-loss/40 bg-loss/10 p-3">
                <ShieldAlert className="mt-0.5 size-4 shrink-0 text-loss" />
                <div className="text-sm leading-relaxed text-bone-dim">
                  <p className="font-medium text-loss">This is permanent.</p>
                  <p className="mt-1">
                    If you want a copy of your portfolio, download it first — once this
                    runs there is nothing left to export.
                  </p>
                </div>
              </div>

              {/*
                Password re-entry rather than "type your email to confirm".
                Typing your own address proves only that you can read the
                screen; on a borrowed or unlocked machine that is no barrier at
                all, and this action destroys financial records irreversibly.
              */}
              <Label htmlFor="delete-password" className="text-bone-dim">
                Confirm your password to continue
              </Label>
              <Input
                id="delete-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && password && !isDeleting) handleDelete();
                }}
                className="mt-1.5"
                placeholder="Your password"
              />

              {deleteError && (
                <AuthNotice tone="error" className="mt-3">
                  {deleteError}
                </AuthNotice>
              )}

              <div className="mt-4 flex flex-wrap gap-2.5">
                <Button
                  color="destructive"
                  loading={isDeleting}
                  disabled={!password}
                  leftIcon={<Trash2 className="size-4" />}
                  onClick={handleDelete}
                >
                  Permanently delete
                </Button>
                <Button
                  variant="ghost"
                  disabled={isDeleting}
                  onClick={() => {
                    setIsConfirmingDelete(false);
                    setPassword('');
                    setDeleteError(null);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </Section>
      </div>
    </Page>
  );
}
