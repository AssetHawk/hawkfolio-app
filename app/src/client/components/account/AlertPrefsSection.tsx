/**
 * Email alerts, switched on and proved.
 *
 * The "send one now" button is not a nicety. An alert setting is a promise about
 * mail that arrives when the reader is not looking, and there is no way to check
 * a promise like that except by asking for one. Pressing it answers three
 * questions at once: does the address work, is the severity floor where they
 * meant it, and what does the thing actually look like.
 *
 * Only two settings, because only two are honoured. Digest timing, quiet hours
 * and per-chain mutes belong to a scheduler that does not exist yet, and a
 * switch that stores a value nothing reads is worse than no switch at all.
 */

import { useCallback, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createQueryKey, modelenceMutation, modelenceQuery } from '@modelence/react-query';
import { Mail, Send } from 'lucide-react';

import { AuthNotice } from '@/client/components/auth/AuthNotice';
import { Button } from '@/client/components/ui/Button';
import { Switch } from '@/client/components/ui/Switch';
import { cn } from '@/client/lib/utils';
import type { AlertSettings } from '@/shared/alerts';
import type { DefiActionSeverity } from '@/shared/defiActionItems';

/**
 * Each floor described by what it lets through, not by its own name.
 *
 * "Warning" means nothing to someone who has not read the derive layer; "things
 * worth acting on and anything urgent" is the same choice stated as a
 * consequence, which is the only form a setting can be judged in.
 */
const FLOORS: { value: DefiActionSeverity; label: string; detail: string }[] = [
  {
    value: 'info',
    label: 'Everything',
    detail: 'Every item on your DeFi overview, including the ones that are only worth knowing.',
  },
  {
    value: 'warning',
    label: 'Worth acting on',
    detail: 'Idle capital, positions out of range, rewards waiting to be claimed — and anything urgent.',
  },
  {
    value: 'critical',
    label: 'Only urgent',
    detail: 'Just the conditions that are costing money now, like a position close to liquidation.',
  },
];

type SendResult = { sent: boolean; itemCount: number; reason?: string };

export function AlertPrefsSection() {
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery(
    modelenceQuery<AlertSettings>('portfolio.getAlertPrefs', {})
  );

  const [error, setError] = useState<string | null>(null);
  const [sendNote, setSendNote] = useState<SendResult | null>(null);

  const { mutateAsync: save, isPending: isSaving } = useMutation(
    modelenceMutation('portfolio.saveAlertPrefs')
  );
  const { mutateAsync: sendTest, isPending: isSending } = useMutation(
    modelenceMutation('portfolio.sendTestAlert')
  );

  const apply = useCallback(
    async (next: { enabled: boolean; minSeverity: DefiActionSeverity }) => {
      setError(null);
      setSendNote(null);
      try {
        /* Written through the server and then re-read, rather than held
           optimistically. This is a setting about mail leaving the building —
           the screen should show what was stored, not what was clicked. */
        await save(next);
        await queryClient.invalidateQueries({
          queryKey: createQueryKey('portfolio.getAlertPrefs', {}),
        });
      } catch (caught) {
        setError((caught as Error).message);
      }
    },
    [save, queryClient]
  );

  const handleSend = useCallback(async () => {
    setError(null);
    setSendNote(null);
    try {
      setSendNote((await sendTest({})) as SendResult);
    } catch (caught) {
      setError((caught as Error).message);
    }
  }, [sendTest]);

  if (isLoading || !data) {
    return <div className="h-24 animate-pulse rounded-lg bg-navy-light/60" />;
  }

  const { enabled, minSeverity, recipient } = data;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start justify-between gap-4 rounded-lg border border-line bg-navy-light/40 px-4 py-3 transition-colors hover:border-line-bright">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-sm font-semibold text-bone">
            <Mail className="size-4 text-mute" />
            Email me about my action items
          </div>
          <p className="mt-1 text-xs leading-relaxed text-mute">
            {recipient ? (
              <>
                Alerts would go to <span className="text-bone-dim">{recipient}</span>.
              </>
            ) : (
              'There is no verified email address on this account, so nothing can be sent yet.'
            )}
          </p>
        </div>
        <Switch
          checked={enabled}
          disabled={isSaving}
          onCheckedChange={(checked: boolean) => apply({ enabled: checked, minSeverity })}
          aria-label="Email me about my action items"
        />
      </div>

      {/* The floor only means anything while alerts are on, so it fades rather
          than vanishing — a control that disappears makes the switch feel like
          it did something it didn't. */}
      <div
        className={cn(
          'flex flex-col gap-2 transition-opacity duration-200',
          enabled ? 'opacity-100' : 'pointer-events-none opacity-40'
        )}
      >
        <div className="text-xs uppercase tracking-[0.08em] text-faint">Send me</div>
        {FLOORS.map((floor) => {
          const active = floor.value === minSeverity;
          return (
            <button
              key={floor.value}
              type="button"
              disabled={isSaving}
              onClick={() => apply({ enabled, minSeverity: floor.value })}
              className={cn(
                'rounded-lg border px-4 py-3 text-left transition-colors',
                active
                  ? 'border-gold/60 bg-gold/10'
                  : 'border-line bg-navy-light/30 hover:border-line-bright'
              )}
            >
              <div
                className={cn(
                  'text-sm font-semibold',
                  active ? 'text-gold' : 'text-bone-dim'
                )}
              >
                {floor.label}
              </div>
              <div className="mt-0.5 text-xs leading-relaxed text-mute">{floor.detail}</div>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="outline"
          onClick={handleSend}
          loading={isSending}
          disabled={!enabled || !recipient}
          leftIcon={<Send className="size-4" />}
        >
          Send one now
        </Button>
        {/* Said next to the button because the button behaves differently from
            the schedule, and someone who presses it twice should not conclude
            the alerts are broken when the second scheduled email never comes. */}
        {!sendNote && (
          <span className="text-xs text-faint">
            Sends everything that currently applies, ignoring what you have already been told.
          </span>
        )}
        {sendNote?.sent && (
          <span className="text-sm text-gain">
            {sendNote.itemCount === 0
              ? 'Sent — nothing currently needs attention.'
              : `Sent, covering ${sendNote.itemCount} item${sendNote.itemCount === 1 ? '' : 's'}.`}
          </span>
        )}
        {sendNote && !sendNote.sent && (
          <span className="text-sm text-mute">{sendNote.reason}</span>
        )}
      </div>

      {error && <AuthNotice tone="error">{error}</AuthNotice>}
    </div>
  );
}
