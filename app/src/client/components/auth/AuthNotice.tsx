import { AlertCircle, CheckCircle2, Info } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/client/lib/utils';

/**
 * Inline feedback for the auth forms.
 *
 * Exists because every auth screen previously swallowed its errors — a failed
 * login or a rejected password produced a blank screen. Shared so login,
 * signup, and password reset all report failures the same way, and so tone is
 * the only decision at each call site.
 *
 * Deliberately inline rather than a toast: an auth error is about the form the
 * user is still looking at, and a toast that disappears after four seconds is
 * the wrong place for "here is why your password was rejected".
 */
const TONES = {
  error: {
    icon: AlertCircle,
    className: 'border-loss/40 bg-loss/10 text-loss',
  },
  success: {
    icon: CheckCircle2,
    className: 'border-gain/40 bg-gain/10 text-gain',
  },
  info: {
    icon: Info,
    className: 'border-line-bright bg-navy-light/60 text-bone-dim',
  },
} as const;

export function AuthNotice({
  tone = 'error',
  children,
  className,
}: {
  tone?: keyof typeof TONES;
  children: ReactNode;
  className?: string;
}) {
  const { icon: Icon, className: toneClass } = TONES[tone];

  return (
    <div
      // `role="alert"` so a screen reader announces the failure rather than
      // leaving it silently rendered below the button.
      role="alert"
      className={cn(
        'animate-fade-in flex items-start gap-2 rounded-lg border px-3 py-2.5 text-sm',
        toneClass,
        className
      )}
    >
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0 space-y-0.5">{children}</div>
    </div>
  );
}
