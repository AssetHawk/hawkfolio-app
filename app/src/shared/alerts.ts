/**
 * Turning action items into an email, without deciding whether to send one.
 *
 * Pure on purpose, and for a sharper reason than the usual testability: item
 * headlines carry **user-controlled text**. A wallet label is whatever the owner
 * typed, and `defiActionItems.ts` interpolates it straight into a sentence
 * ("Cold storage is staked but not voting"). The moment that sentence becomes
 * HTML, a label is an injection vector aimed at the owner's own mail client.
 * Escaping is therefore not a formatting detail here, it is the point, and it
 * belongs somewhere a test can hold it still.
 *
 * What this module will not do: decide who to write to, read a store, or call a
 * provider. That is `server/portfolio/alerts.ts`, which is the only half that
 * can fail.
 */

import { CURRENCY_LABELS, type DisplayCurrency } from '@/shared/currency';
import {
  sinceLabel,
  type DefiActionItem,
  type DefiActionSeverity,
} from '@/shared/defiActionItems';

/**
 * How loud a severity is, as a number so it can be compared.
 *
 * Ascending, unlike the descending rank `defiActionItems.ts` sorts by — that one
 * answers "which comes first", this one answers "is this loud enough". Two
 * questions, two orders; conflating them once meant a 'critical' filter let
 * everything through.
 */
const SEVERITY_LOUDNESS: Record<DefiActionSeverity, number> = {
  info: 0,
  warning: 1,
  critical: 2,
};

export interface AlertPrefs {
  enabled: boolean;
  minSeverity: DefiActionSeverity;
}

/**
 * What a user gets when they have never touched the setting.
 *
 * Off. An email is the one thing this app does that reaches a person who did not
 * open it, so it waits to be asked. `minSeverity` still carries a sensible value
 * so the settings form has something to show the first time it is opened, and so
 * switching on is one click rather than two decisions.
 */
export const DEFAULT_ALERT_PREFS: AlertPrefs = {
  enabled: false,
  minSeverity: 'warning',
};

export const ALERT_SEVERITIES: DefiActionSeverity[] = ['info', 'warning', 'critical'];

/** What the settings form reads: the preference, plus where mail would go. */
export interface AlertSettings extends AlertPrefs {
  /** The verified address alerts would reach, or null if there isn't one. */
  recipient: string | null;
}

/**
 * The items loud enough to be worth an email, in the order they arrived.
 *
 * Order is preserved rather than re-sorted: the caller hands over the same list
 * the overview panel shows, already sorted by severity then chain, and an email
 * that ranks conditions differently from the page it links to is an email that
 * makes the reader re-find everything.
 *
 * Returns nothing at all when alerts are off, rather than leaving that check to
 * the caller — the switch being off is a property of the selection, and a caller
 * who forgets to ask sends mail to someone who opted out.
 */
export function selectAlertableItems(
  items: DefiActionItem[],
  prefs: AlertPrefs,
): DefiActionItem[] {
  if (!prefs.enabled) return [];
  const floor = SEVERITY_LOUDNESS[prefs.minSeverity];
  return items.filter((item) => SEVERITY_LOUDNESS[item.severity] >= floor);
}

/** What was last sent for one item id. */
export interface SentAlertRecord {
  itemId: string;
  severity: DefiActionSeverity;
}

export interface DedupePlan {
  /** Worth an email now: never sent, or sent quieter than it is today. */
  toSend: DefiActionItem[];
  /** Ids to write or update after a successful send. */
  toRecord: SentAlertRecord[];
  /** Ids whose condition has gone. Their rows must be deleted. */
  toForget: string[];
}

/**
 * Which of today's items the reader has not already been told about.
 *
 * Three rules, and the second is the one that earns this function:
 *
 * 1. **Never sent → send.** The ordinary case.
 * 2. **Sent, but quieter than it is now → send again.** An item id is stable
 *    across a severity change, so a position that was merely worth watching and
 *    is now close to liquidation would otherwise be permanently silenced by the
 *    email that said it was fine. Escalation is the whole point of a warning
 *    system; a digest that cannot escalate is a newsletter.
 * 3. **Sent at the same or a louder severity → stay quiet.** Including when it
 *    has *de*-escalated: nobody needs an email telling them things got better,
 *    and the row keeps the louder severity so the next escalation still fires.
 *
 * Forgetting is the fourth rule and it happens regardless of what is sent: any
 * recorded id absent from today's list has resolved, and its row must go, or
 * the same condition recurring next month would be silently swallowed.
 *
 * Pure, because "was this already said" is a decision that should be testable
 * without a database or a mail provider standing behind it.
 */
export function planAlertDedupe(
  items: DefiActionItem[],
  alreadySent: SentAlertRecord[],
): DedupePlan {
  const sent = new Map(alreadySent.map((row) => [row.itemId, row.severity]));
  const present = new Set(items.map((item) => item.id));

  const toSend: DefiActionItem[] = [];
  const toRecord: SentAlertRecord[] = [];

  for (const item of items) {
    const previous = sent.get(item.id);
    const isNew = previous === undefined;
    const escalated = previous !== undefined && SEVERITY_LOUDNESS[item.severity] > SEVERITY_LOUDNESS[previous];
    if (isNew || escalated) {
      toSend.push(item);
      toRecord.push({ itemId: item.id, severity: item.severity });
    }
  }

  const toForget = alreadySent
    .map((row) => row.itemId)
    .filter((itemId) => !present.has(itemId));

  return { toSend, toRecord, toForget };
}

/** Every character that can end an attribute or open a tag. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * An absolute link, or nothing.
 *
 * Item hrefs are app-relative ('/defi/flare#flare-pools') and a relative link in
 * an email goes nowhere. Anything that isn't a plain absolute http(s) base or an
 * app-relative path is dropped rather than patched — a link is the one part of
 * this email a reader is invited to click, so a malformed one should be absent,
 * not guessed at.
 */
function absoluteHref(baseUrl: string, href: string): string | null {
  if (!href.startsWith('/')) return null;
  if (!/^https?:\/\//i.test(baseUrl)) return null;
  return `${baseUrl.replace(/\/+$/, '')}${href}`;
}

const SEVERITY_LABEL: Record<DefiActionSeverity, string> = {
  info: 'Worth knowing',
  warning: 'Worth acting on',
  critical: 'Acting on now',
};

/**
 * Where a condition is, in words a reader recognises.
 *
 * The chain is on every item and was never shown. It is the cheapest orientation
 * an email can give: a headline names the position, the badge names the ledger,
 * and a reader scanning four rows knows which two are about the same wallet
 * without reading either sentence.
 */
const CHAIN_LABEL: Record<DefiActionItem['chain'], string> = {
  flare: 'Flare',
  xrp: 'XRP Ledger',
  xpr: 'XPR Network',
  ethereum: 'Ethereum',
};

/* Hex literals, not theme tokens: mail clients have no stylesheet and no
   custom properties. These are the same navy/gold/bone values as
   `client/index.css`, copied because there is no way to share them across
   that boundary. Gold stays reserved for the one interactive thing — the
   link — exactly as it is in the app. */
const MAIL = {
  navyDeep: '#071A2E',
  navy: '#0C2340',
  navyLight: '#152D4D',
  line: '#1B3556',
  bone: '#F4EFE0',
  boneDim: '#D5CDB8',
  mute: '#B7AA85',
  gold: '#D4AF37',
  gain: '#79A836',
  loss: '#DE6A62',
} as const;

const SEVERITY_COLOR: Record<DefiActionSeverity, string> = {
  info: MAIL.mute,
  warning: MAIL.gold,
  critical: MAIL.loss,
};

export interface AlertEmail {
  subject: string;
  html: string;
  /**
   * The same email as words.
   *
   * Sent alongside the HTML rather than instead of it. Two reasons, and
   * deliverability is the duller one: a multipart message scores better than a
   * lone HTML part, and some readers genuinely have images and markup off. The
   * better reason is that a digest whose whole content survives as plain text is
   * a digest that is not hiding anything in its styling.
   */
  text: string;
}

/* `sinceLabel` now lives in `shared/defiActionItems.ts`, beside the `sinceIso`
   it reads, so the overview row and this email cannot disagree about how old
   the same condition is. */

/**
 * "1 acting on now · 2 worth acting on" — the shape of the list, before the list.
 *
 * Counted loudest first, and silent about severities with nothing in them. On a
 * three-item digest this is redundant with the rows below it; on a nine-item one
 * it is the only part a reader takes in on a phone, which is the case it exists
 * for.
 */
function severityTally(items: DefiActionItem[]): { severity: DefiActionSeverity; count: number }[] {
  return (['critical', 'warning', 'info'] as DefiActionSeverity[])
    .map((severity) => ({
      severity,
      count: items.filter((item) => item.severity === severity).length,
    }))
    .filter((entry) => entry.count > 0);
}

/**
 * One email covering a set of items.
 *
 * Tables and inline styles throughout, because that is what mail clients
 * actually render — this is the one place in the app where the markup is
 * allowed to look twenty years old. Nothing here loads: no image, no web font,
 * no remote stylesheet. A digest that needs the reader to click "display
 * images" before it means anything is a digest that failed at the one moment it
 * had their attention, and a tracking pixel is not something this app is going
 * to put in a security warning.
 *
 * The subject names the count and the loudest severity, so the inbox line alone
 * distinguishes "three things to look at when you get a chance" from "one
 * position is close to liquidation". Never says a number this app has not
 * measured: counts are counts, and every figure in a row is text the derive
 * layer already wrote.
 *
 * `now` is a parameter rather than a `Date.now()` call so the "true for three
 * days" lines can be held still by a test.
 */
export function renderAlertEmail(
  items: DefiActionItem[],
  baseUrl: string,
  currency?: DisplayCurrency,
  now: Date = new Date()
): AlertEmail {
  const loudest = items.reduce<DefiActionSeverity>(
    (worst, item) =>
      SEVERITY_LOUDNESS[item.severity] > SEVERITY_LOUDNESS[worst] ? item.severity : worst,
    'info',
  );

  const noun = items.length === 1 ? 'item' : 'items';
  const subject =
    items.length === 0
      ? 'Hawkfolio: nothing needs attention'
      : `Hawkfolio: ${items.length} ${noun} — ${SEVERITY_LABEL[loudest].toLowerCase()}`;

  const tally = severityTally(items);
  const tallySentence = tally
    .map((entry) => `${entry.count} ${SEVERITY_LABEL[entry.severity].toLowerCase()}`)
    .join(' · ');

  /* The grey line an inbox prints after the subject. Left to itself it picks up
     whatever text comes first — here, the tagline — and every digest in the
     list reads identically. Spending it on the loudest headline is the
     difference between a list of four identical rows and four distinguishable
     ones. Hidden with the usual belt-and-braces: zero size, zero opacity, and
     pushed off-screen, because no single one of those works everywhere. */
  const preheaderText =
    items.length === 0
      ? 'All quiet across your positions.'
      : `${tallySentence}. ${items[0].headline}`;
  const preheader = `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:${MAIL.navyDeep};opacity:0;">${escapeHtml(preheaderText)}</div>`;

  const rows = items
    .map((item) => {
      const link = absoluteHref(baseUrl, item.href);
      const headline = escapeHtml(item.headline);
      const headlineCell = link
        ? `<a href="${escapeHtml(link)}" style="color:${MAIL.gold};text-decoration:none;font-weight:600;">${headline}</a>`
        : `<span style="color:${MAIL.bone};font-weight:600;">${headline}</span>`;

      const detail = item.detail
        ? `<div style="margin-top:7px;color:${MAIL.boneDim};font-size:13px;line-height:1.55;">${escapeHtml(item.detail)}</div>`
        : '';

      const since = sinceLabel(item.sinceIso, now);
      const sinceRow = since
        ? `<div style="margin-top:8px;font-size:11px;color:${MAIL.mute};">${escapeHtml(since)}</div>`
        : '';

      /* A solid colour block down the left edge rather than a tinted row. Gold
         over navy at any opacity a mail client would honour goes olive, and half
         of them would not honour it anyway — a bare `bgcolor` cell is the one
         way to put severity on a row that renders in Outlook, Gmail and a
         fifteen-year-old phone identically. */
      return `
        <tr>
          <td style="padding:0;">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">
              <tr>
                <td width="3" bgcolor="${SEVERITY_COLOR[item.severity]}" style="width:3px;font-size:0;line-height:0;">&nbsp;</td>
                <td style="padding:16px 20px;border-top:1px solid ${MAIL.line};">
                  <div style="font-size:10px;letter-spacing:0.1em;text-transform:uppercase;margin-bottom:8px;">
                    <span style="color:${SEVERITY_COLOR[item.severity]};font-weight:700;">${escapeHtml(SEVERITY_LABEL[item.severity])}</span><span style="color:${MAIL.line};"> &nbsp;/&nbsp; </span><span style="color:${MAIL.mute};">${escapeHtml(CHAIN_LABEL[item.chain])}</span>
                  </div>
                  <div style="font-size:15px;line-height:1.45;">${headlineCell}</div>
                  ${detail}
                  ${sinceRow}
                </td>
              </tr>
            </table>
          </td>
        </tr>`;
    })
    .join('');

  const body =
    items.length === 0
      ? `<tr><td style="padding:22px 20px;border-top:1px solid ${MAIL.line};color:${MAIL.boneDim};font-size:14px;line-height:1.6;"><span style="color:${MAIL.gain};font-weight:600;">All quiet.</span> Nothing on your positions needs attention right now — nothing close to liquidation, nothing staked and idle, nothing waiting to be claimed. You will hear from us the moment that changes.</td></tr>`
      : rows;

  /* Said once, in the footer, when the figures are not in dollars. The rows
     carry a currency symbol already, but a reader who set this weeks ago
     deserves to be told what they are looking at rather than left to infer a
     conversion from a glyph. Silent for USD, where there is nothing to say. */
  const currencyNote =
    currency && currency !== 'USD'
      ? `Amounts are shown in ${escapeHtml(CURRENCY_LABELS[currency].toLowerCase())}, converted from the US dollar figures Hawkfolio stores.<br />`
      : '';

  const dashboard = absoluteHref(baseUrl, '/defi');
  /* A padded cell with a background colour, not a styled `<a>`: Outlook drops
     padding and border-radius off an anchor and leaves a bare gold word. The
     anchor fills the cell instead, so the whole block is the click target
     everywhere. Gold on navy-deep, which keeps the one accent on the one
     interactive thing, exactly as the app does. */
  const cta = dashboard
    ? `
      <tr>
        <td style="padding:20px 20px 22px;border-top:1px solid ${MAIL.line};" align="left">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0">
            <tr>
              <td bgcolor="${MAIL.gold}" style="border-radius:8px;">
                <a href="${escapeHtml(dashboard)}" style="display:inline-block;padding:11px 22px;font-family:Helvetica,Arial,sans-serif;font-size:14px;font-weight:700;color:${MAIL.navyDeep};text-decoration:none;border-radius:8px;">Open Hawkfolio</a>
              </td>
            </tr>
          </table>
        </td>
      </tr>`
    : '';

  const headerNote =
    items.length === 0 ? 'Nothing is asking for you' : `What your positions are asking for · ${escapeHtml(tallySentence)}`;

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta name="color-scheme" content="dark" />
    <meta name="supported-color-schemes" content="dark" />
    <title>${escapeHtml(subject)}</title>
  </head>
  <body style="margin:0;padding:0;background-color:${MAIL.navyDeep};">
    ${preheader}
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color:${MAIL.navyDeep};">
      <tr>
        <td align="center" style="padding:28px 12px 32px;font-family:Helvetica,Arial,sans-serif;">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:560px;background-color:${MAIL.navy};border:1px solid ${MAIL.line};border-radius:14px;overflow:hidden;">
            <tr>
              <td style="padding:24px 20px 18px;">
                <div style="font-size:18px;font-weight:700;color:${MAIL.bone};letter-spacing:0.01em;">Hawkfolio</div>
                <div style="width:26px;height:2px;background-color:${MAIL.gold};font-size:0;line-height:0;margin:9px 0 10px;">&nbsp;</div>
                <div style="font-size:13px;color:${MAIL.mute};line-height:1.5;">${headerNote}</div>
              </td>
            </tr>
            ${body}
            ${cta}
            <tr>
              <td style="padding:16px 20px 18px;border-top:1px solid ${MAIL.line};background-color:${MAIL.navyLight};font-size:12px;color:${MAIL.mute};line-height:1.65;">
                ${currencyNote}Hawkfolio watches, it never signs. Turn these emails off any time from your account settings.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { subject, html, text: renderAlertText(items, baseUrl, currency, now, tallySentence) };
}

/**
 * The same digest as words, for the plain-text part.
 *
 * Deliberately carries every fact the HTML does — severity, chain, headline,
 * detail, age and link. A text part that summarises rather than restates is one
 * a reader can be shown *instead* of the real thing without anyone noticing it
 * is thinner.
 *
 * No escaping here, and that is not an oversight: there is no markup to break
 * out of. The user-controlled label is the payload the HTML half has to defend
 * against, and in a text part it is just a label.
 */
function renderAlertText(
  items: DefiActionItem[],
  baseUrl: string,
  currency: DisplayCurrency | undefined,
  now: Date,
  tallySentence: string
): string {
  const lines: string[] = ['HAWKFOLIO', ''];

  if (items.length === 0) {
    lines.push(
      'All quiet. Nothing on your positions needs attention right now.',
      'You will hear from us the moment that changes.'
    );
  } else {
    lines.push(`What your positions are asking for — ${tallySentence}.`, '');
    for (const item of items) {
      lines.push(`[${SEVERITY_LABEL[item.severity].toUpperCase()}] ${CHAIN_LABEL[item.chain]}`);
      lines.push(item.headline);
      if (item.detail) lines.push(`  ${item.detail}`);
      const since = sinceLabel(item.sinceIso, now);
      if (since) lines.push(`  ${since}`);
      const link = absoluteHref(baseUrl, item.href);
      if (link) lines.push(`  ${link}`);
      lines.push('');
    }
  }

  const dashboard = absoluteHref(baseUrl, '/defi');
  lines.push('');
  if (dashboard) lines.push(`Open Hawkfolio: ${dashboard}`);
  if (currency && currency !== 'USD') {
    lines.push(
      `Amounts are shown in ${CURRENCY_LABELS[currency].toLowerCase()}, converted from the US dollar figures Hawkfolio stores.`
    );
  }
  lines.push('Hawkfolio watches, it never signs. Turn these emails off any time from your account settings.');

  return lines.join('\n');
}
