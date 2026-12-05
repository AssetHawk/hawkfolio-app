/**
 * Turning two-factor authentication on and off, on the account page.
 *
 * Three states, and the middle one is the one that matters: enrolment is not a
 * single button because a secret that never reached the phone is a lockout, not
 * a security improvement. So the flow is scan → prove → save codes, and 2FA is
 * not actually on until the middle step succeeds.
 */

import { useCallback, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createQueryKey, modelenceMutation } from '@modelence/react-query';
import { Check, Copy, Download, ShieldCheck, ShieldOff } from 'lucide-react';
import { AuthNotice } from '@/client/components/auth/AuthNotice';
import { useTwoFactorStatus } from '@/client/components/auth/TwoFactorGate';
import { Button } from '@/client/components/ui/Button';
import { Input } from '@/client/components/ui/Input';
import { Label } from '@/client/components/ui/Label';

type Enrollment = { secret: string; uri: string; qr: string };

/** Formats a base32 secret in groups of four for anyone typing it by hand. */
function grouped(secret: string) {
  return secret.replace(/(.{4})/g, '$1 ').trim();
}

export function TwoFactorSection() {
  const queryClient = useQueryClient();
  const { data: status, isLoading } = useTwoFactorStatus();

  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [code, setCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [isDisabling, setIsDisabling] = useState(false);
  const [password, setPassword] = useState('');

  const { mutateAsync: begin, isPending: isBeginning } = useMutation(
    modelenceMutation('portfolio.beginTwoFactorEnrollment')
  );
  const { mutateAsync: confirm, isPending: isConfirming } = useMutation(
    modelenceMutation('portfolio.confirmTwoFactorEnrollment')
  );
  const { mutateAsync: disable, isPending: isTurningOff } = useMutation(
    modelenceMutation('portfolio.disableTwoFactor')
  );
  const { mutateAsync: regenerate, isPending: isRegenerating } = useMutation(
    modelenceMutation('portfolio.regenerateRecoveryCodes')
  );

  const refreshStatus = useCallback(
    () =>
      queryClient.invalidateQueries({
        queryKey: createQueryKey('portfolio.getTwoFactorStatus', {}),
      }),
    [queryClient]
  );

  const handleBegin = useCallback(async () => {
    setError(null);
    setRecoveryCodes(null);
    try {
      setEnrollment((await begin({})) as Enrollment);
    } catch (caught) {
      setError((caught as Error).message);
    }
  }, [begin]);

  const handleConfirm = useCallback(async () => {
    setError(null);
    try {
      const result = (await confirm({ code })) as { recoveryCodes: string[] };
      setRecoveryCodes(result.recoveryCodes);
      setEnrollment(null);
      setCode('');
      await refreshStatus();
    } catch (caught) {
      setError((caught as Error).message);
      setCode('');
    }
  }, [code, confirm, refreshStatus]);

  const handleDisable = useCallback(async () => {
    setError(null);
    try {
      await disable({ password });
      setPassword('');
      setIsDisabling(false);
      setRecoveryCodes(null);
      await refreshStatus();
    } catch (caught) {
      setError((caught as Error).message);
    }
  }, [disable, password, refreshStatus]);

  const handleRegenerate = useCallback(async () => {
    setError(null);
    try {
      const result = (await regenerate({ password })) as { recoveryCodes: string[] };
      setRecoveryCodes(result.recoveryCodes);
      setPassword('');
      await refreshStatus();
    } catch (caught) {
      setError((caught as Error).message);
    }
  }, [password, refreshStatus, regenerate]);

  if (isLoading) {
    return <div className="h-5 w-40 animate-pulse rounded bg-line" />;
  }

  const enabled = Boolean(status?.enabled);

  return (
    <div>
      {/* --- current state --- */}
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${
            enabled
              ? 'border-gain/40 bg-gain/10 text-gain'
              : 'border-line-bright bg-navy-light/60 text-mute'
          }`}
        >
          {enabled ? <ShieldCheck className="size-3.5" /> : <ShieldOff className="size-3.5" />}
          {enabled ? 'On' : 'Off'}
        </span>
        {enabled && status && (
          <span className="text-xs text-mute">
            {status.recoveryCodesRemaining} recovery{' '}
            {status.recoveryCodesRemaining === 1 ? 'code' : 'codes'} left
          </span>
        )}
      </div>

      {error && (
        <AuthNotice tone="error" className="mb-4">
          {error}
        </AuthNotice>
      )}

      {/* --- the codes, shown exactly once --- */}
      {recoveryCodes && <RecoveryCodes codes={recoveryCodes} onDone={() => setRecoveryCodes(null)} />}

      {/* --- step one and two of enrolment --- */}
      {!enabled && enrollment && (
        <EnrollmentSteps
          enrollment={enrollment}
          code={code}
          onCodeChange={setCode}
          onConfirm={handleConfirm}
          onCancel={() => {
            setEnrollment(null);
            setCode('');
            setError(null);
          }}
          isConfirming={isConfirming}
        />
      )}

      {!enabled && !enrollment && !recoveryCodes && (
        <div>
          <Button
            onClick={handleBegin}
            loading={isBeginning}
            disabled={!status?.encryptionReady}
            leftIcon={<ShieldCheck className="size-4" />}
          >
            Turn on two-factor
          </Button>
          {/*
            Explained before the click rather than after it. The secret is
            sealed with the environment's encryption key, so without one there
            is nowhere safe to put it — and "it failed" is a much worse answer
            than "here is the one thing to set first".
          */}
          {!status?.encryptionReady && (
            <AuthNotice tone="info" className="mt-3 max-w-lg">
              <p className="font-medium text-bone">One setup step first.</p>
              <p className="mt-1 leading-relaxed">
                Set <span className="num text-bone-dim">portfolio.exchangeEncryptionKey</span>{' '}
                in your Modelence dashboard configuration to any random string of 32
                characters or more. Your authenticator secret is encrypted with it, so
                two-factor cannot be turned on until it exists.
              </p>
            </AuthNotice>
          )}
        </div>
      )}

      {/* --- managing it once it is on --- */}
      {enabled && !recoveryCodes && (
        <div className="flex flex-col gap-4">
          {!isDisabling ? (
            <div className="flex flex-wrap gap-2.5">
              <Button variant="outline" onClick={() => setIsDisabling(true)}>
                Manage
              </Button>
            </div>
          ) : (
            <div className="max-w-md animate-slide-down">
              {/*
                One password field serving both actions. Both are the same kind
                of act — changing what it takes to get into the account — and
                both must cost a password, so splitting them into two forms with
                two password boxes would be ceremony without safety.
              */}
              <Label htmlFor="twofactor-password" className="text-bone-dim">
                Confirm your password
              </Label>
              <Input
                id="twofactor-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1.5"
                placeholder="Your password"
              />
              <div className="mt-4 flex flex-wrap gap-2.5">
                <Button
                  variant="outline"
                  disabled={!password}
                  loading={isRegenerating}
                  onClick={handleRegenerate}
                >
                  New recovery codes
                </Button>
                <Button
                  variant="outline"
                  color="destructive"
                  disabled={!password}
                  loading={isTurningOff}
                  leftIcon={<ShieldOff className="size-4" />}
                  onClick={handleDisable}
                >
                  Turn off two-factor
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setIsDisabling(false);
                    setPassword('');
                    setError(null);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function EnrollmentSteps({
  enrollment,
  code,
  onCodeChange,
  onConfirm,
  onCancel,
  isConfirming,
}: {
  enrollment: Enrollment;
  code: string;
  onCodeChange: (value: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
  isConfirming: boolean;
}) {
  const [copied, setCopied] = useState(false);

  return (
    <div className="animate-slide-down flex flex-col gap-6 sm:flex-row sm:items-start">
      <div className="shrink-0">
        {/*
          A plain `<img>` on a server-rendered data URL. An inline SVG would need
          `dangerouslySetInnerHTML`, and this app currently has zero uses of it —
          worth keeping at zero for a QR code.
        */}
        <img
          src={enrollment.qr}
          alt="QR code for setting up two-factor authentication"
          width={168}
          height={168}
          className="rounded-md border border-line bg-white p-2"
        />
      </div>

      <div className="min-w-0 flex-1">
        <ol className="space-y-4 text-sm">
          <li>
            <p className="font-medium text-bone">1. Scan this with your authenticator app</p>
            <p className="mt-1 leading-relaxed text-mute">
              Google Authenticator, 1Password, Authy, Bitwarden — any of them work.
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <code className="rounded border border-line bg-navy-light/60 px-2 py-1 font-mono text-xs tracking-wider text-bone-dim">
                {grouped(enrollment.secret)}
              </code>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(enrollment.secret).then(
                    () => {
                      setCopied(true);
                      window.setTimeout(() => setCopied(false), 2000);
                    },
                    () => {}
                  );
                }}
                className="inline-flex items-center gap-1 text-xs text-mute transition-colors hover:text-gold"
              >
                {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                {copied ? 'Copied' : 'Copy key'}
              </button>
            </div>
            <p className="mt-1.5 text-xs text-mute">
              Can&apos;t scan? Enter the key above by hand instead.
            </p>
          </li>

          <li>
            <p className="font-medium text-bone">2. Enter the code it shows</p>
            <form
              className="mt-2 flex flex-wrap items-center gap-2.5"
              onSubmit={(e) => {
                e.preventDefault();
                if (code && !isConfirming) onConfirm();
              }}
            >
              <Input
                value={code}
                onChange={(e) => onCodeChange(e.target.value)}
                placeholder="000000"
                inputMode="numeric"
                autoComplete="one-time-code"
                aria-label="Code from your authenticator app"
                className="w-32 text-center font-mono tracking-[0.3em]"
              />
              <Button type="submit" loading={isConfirming} disabled={!code}>
                Confirm
              </Button>
              <Button type="button" variant="ghost" onClick={onCancel}>
                Cancel
              </Button>
            </form>
            <p className="mt-2 text-xs text-mute">
              Two-factor is not on until this succeeds — so a QR that didn&apos;t scan
              properly can&apos;t lock you out.
            </p>
          </li>
        </ol>
      </div>
    </div>
  );
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const asText = codes.join('\n');

  return (
    <div className="animate-slide-down mb-5 rounded-md border border-gold/30 bg-gold/[0.05] p-4">
      <p className="font-medium text-bone">Save your recovery codes</p>
      <p className="mt-1 text-sm leading-relaxed text-mute">
        Each one works once, in place of a code from your app. This is the only time
        they are shown — we store hashes, so we cannot show them to you again. Keep
        them somewhere that is not your phone.
      </p>

      <div className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1.5 rounded border border-line bg-navy-light/50 p-3 font-mono text-sm text-bone-dim sm:grid-cols-2">
        {codes.map((entry) => (
          <span key={entry}>{entry}</span>
        ))}
      </div>

      <div className="mt-3 flex flex-wrap gap-2.5">
        <Button
          variant="outline"
          leftIcon={copied ? <Check className="size-4" /> : <Copy className="size-4" />}
          onClick={() => {
            navigator.clipboard?.writeText(asText).then(
              () => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 2000);
              },
              () => {}
            );
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </Button>
        <Button
          variant="outline"
          leftIcon={<Download className="size-4" />}
          onClick={() => {
            const url = URL.createObjectURL(new Blob([asText], { type: 'text/plain' }));
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = 'hawkfolio-recovery-codes.txt';
            document.body.appendChild(anchor);
            anchor.click();
            document.body.removeChild(anchor);
            window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
          }}
        >
          Download
        </Button>
        <Button variant="ghost" onClick={onDone}>
          I&apos;ve saved them
        </Button>
      </div>
    </div>
  );
}
