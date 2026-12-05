/**
 * Getting an action-item email to the person it is about.
 *
 * The failing half of `shared/alerts.ts`: stores, a user record, a mail
 * provider. Every judgement about *what* to say lives in the pure module; this
 * one only answers "is there an address, and did the send go through".
 *
 * Two ways in, and they are deliberately different. `sendAlertEmail` is the
 * button: it sends whatever is true right now, every time, because the point of
 * pressing it is to see the thing. `runScheduledAlerts` is the cron: it sends
 * only what has not already been said, because an unprompted email that repeats
 * itself trains the reader to ignore the sender.
 */

import { dbUsers, getConfig, sendEmail } from 'modelence/server';

import {
  DEFAULT_ALERT_PREFS,
  planAlertDedupe,
  renderAlertEmail,
  selectAlertableItems,
  type AlertPrefs,
  type SentAlertRecord,
} from '@/shared/alerts';
import type { DefiActionSeverity } from '@/shared/defiActionItems';

import { dbNotificationPrefs, dbSentAlerts } from './db';
import { getDefiActionItems } from './defiActionItems';
import { readDisplayCurrency } from './displayPrefs';
import type { Owner } from './owner';

/**
 * The friendly name on the envelope.
 *
 * Only the name. Modelence's managed provider replaces the address part with a
 * sender it controls, which is what makes mail work with no DNS setup at all, so
 * writing a real address here would be writing something the reader never sees.
 */
const FROM = 'Hawkfolio <support@hawkfolio.app>';

export async function readAlertPrefs(owner: Owner): Promise<AlertPrefs> {
  const row = await dbNotificationPrefs.findOne(owner.filter);
  if (!row) return DEFAULT_ALERT_PREFS;
  return { enabled: row.enabled, minSeverity: row.minSeverity as DefiActionSeverity };
}

export async function saveAlertPrefs(owner: Owner, prefs: AlertPrefs): Promise<AlertPrefs> {
  const now = new Date();
  await dbNotificationPrefs.upsertOne(owner.filter, {
    $set: { enabled: prefs.enabled, minSeverity: prefs.minSeverity, updatedAt: now },
    $setOnInsert: { ...owner.stamp, createdAt: now },
  });
  return prefs;
}

/**
 * Where an alert would land, or null if nowhere.
 *
 * Modelence keeps addresses in an array, and an unverified one is an address
 * someone typed, not an address someone owns. Mailing it would use this app as a
 * way to send a stranger a list of another person's positions, so unverified
 * addresses are skipped and a user with only unverified addresses simply has no
 * recipient.
 */
export async function alertRecipient(owner: Owner): Promise<string | null> {
  const user = await dbUsers.findOne({ _id: owner.userId });
  const emails = (user?.emails ?? []) as { address: string; verified?: boolean }[];
  const verified = emails.find((email) => email.verified && email.address);
  return verified?.address ?? null;
}

export interface AlertSendResult {
  /** True only when a provider accepted the message. */
  sent: boolean;
  /** How many items were in it. Zero is a real, sendable email. */
  itemCount: number;
  /** Present when nothing was sent, in the words the UI should show. */
  reason?: string;
}

/**
 * Build and send one alert email for this owner, now.
 *
 * Reads the items live rather than taking them from the caller: the point of
 * pressing the button is to find out what an alert would actually say today, and
 * a list handed down from a page the reader opened an hour ago would answer a
 * different question.
 *
 * An empty list is still sent. "Nothing needs attention" is the answer to "does
 * this work", and silently doing nothing would leave the reader unable to tell a
 * clean portfolio from a broken integration.
 */
export async function sendAlertEmail(owner: Owner): Promise<AlertSendResult> {
  const prefs = await readAlertPrefs(owner);
  if (!prefs.enabled) {
    return { sent: false, itemCount: 0, reason: 'Alerts are switched off.' };
  }

  const to = await alertRecipient(owner);
  if (!to) {
    return {
      sent: false,
      itemCount: 0,
      reason: 'No verified email address on this account.',
    };
  }

  const items = selectAlertableItems(await getDefiActionItems(owner), prefs);
  const baseUrl = String(getConfig('_system.site.url') ?? '');
  /* `getDefiActionItems` already rendered the figures in this owner's currency.
     Reading the preference again here is only for the footer note — it costs one
     indexed lookup and keeps the email from showing euros without saying so. */
  const currency = await readDisplayCurrency(owner);
  const { subject, html, text } = renderAlertEmail(items, baseUrl, currency);

  try {
    /* Multipart: the same digest twice, once as markup and once as words. The
       text part is not a fallback nobody reads — a lone HTML part is scored
       worse by every spam filter worth the name, and this is an app whose
       emails say "close to liquidation". */
    await sendEmail({ from: FROM, to, subject, html, text });
  } catch (error) {
    console.error('[alerts] failed to send alert email', error);
    throw new Error('Could not send the email just now. Try again in a minute.');
  }

  return { sent: true, itemCount: items.length };
}

/**
 * The unprompted send, for one owner.
 *
 * Differs from the button in one respect and it is the whole reason this
 * function exists separately: it emails **only what it has not said before**,
 * and stays silent when there is nothing new. Silence is the correct output
 * most of the time — a scheduled job that writes every six hours to say the
 * same three things is a job the reader will filter into a folder, taking the
 * one alert that mattered with it.
 *
 * Bookkeeping runs even when nothing is sent. Resolved conditions are forgotten
 * on every pass, not only on passes that produce an email, so a condition that
 * clears quietly today can raise a fresh alert when it returns.
 *
 * The record is written **after** the provider accepts. Writing first would
 * mean a failed send permanently silences the item it failed on — the one
 * outcome worse than a duplicate.
 */
export async function runScheduledAlerts(owner: Owner): Promise<AlertSendResult> {
  const prefs = await readAlertPrefs(owner);
  if (!prefs.enabled) return { sent: false, itemCount: 0, reason: 'Alerts are switched off.' };

  const to = await alertRecipient(owner);
  if (!to) return { sent: false, itemCount: 0, reason: 'No verified email address.' };

  const items = selectAlertableItems(await getDefiActionItems(owner), prefs);
  const previous = (await dbSentAlerts.fetch(owner.filter, { limit: 1000 })).map(
    (row): SentAlertRecord => ({
      itemId: row.itemId,
      severity: row.severity as DefiActionSeverity,
    })
  );

  const { toSend, toRecord, toForget } = planAlertDedupe(items, previous);

  if (toForget.length > 0) {
    await dbSentAlerts.deleteMany({ ...owner.filter, itemId: { $in: toForget } });
  }

  if (toSend.length === 0) return { sent: false, itemCount: 0, reason: 'Nothing new to say.' };

  const baseUrl = String(getConfig('_system.site.url') ?? '');
  const { subject, html, text } = renderAlertEmail(
    toSend,
    baseUrl,
    await readDisplayCurrency(owner)
  );
  await sendEmail({ from: FROM, to, subject, html, text });

  const now = new Date();
  for (const record of toRecord) {
    await dbSentAlerts.upsertOne(
      { ...owner.filter, itemId: record.itemId },
      {
        $set: { severity: record.severity, sentAt: now },
        $setOnInsert: { ...owner.stamp, itemId: record.itemId },
      }
    );
  }

  return { sent: true, itemCount: toSend.length };
}
