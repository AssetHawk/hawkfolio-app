import { describe, expect, it } from 'vitest';

import {
  DEFAULT_ALERT_PREFS,
  escapeHtml,
  planAlertDedupe,
  renderAlertEmail,
  selectAlertableItems,
  type AlertPrefs,
} from './alerts';
import type { DefiActionItem, DefiActionSeverity } from './defiActionItems';

function item(severity: DefiActionSeverity, overrides: Partial<DefiActionItem> = {}) {
  return {
    id: `flare:test:${severity}`,
    chain: 'flare' as const,
    severity,
    headline: `A ${severity} thing`,
    href: '/defi/flare#flare-pools',
    ...overrides,
  };
}

const ON: AlertPrefs = { enabled: true, minSeverity: 'info' };
const BASE = 'https://hawkfolio.example';

describe('DEFAULT_ALERT_PREFS', () => {
  it('starts switched off, because an email reaches someone who did not ask', () => {
    expect(DEFAULT_ALERT_PREFS.enabled).toBe(false);
  });
});

describe('selectAlertableItems', () => {
  it('sends nothing at all when alerts are off, whatever the floor says', () => {
    const items = [item('critical'), item('warning')];
    expect(selectAlertableItems(items, { enabled: false, minSeverity: 'info' })).toEqual([]);
  });

  it("a floor of 'info' lets everything through", () => {
    const items = [item('info'), item('warning'), item('critical')];
    expect(selectAlertableItems(items, ON)).toHaveLength(3);
  });

  it("a floor of 'critical' keeps only the loudest — not everything", () => {
    const items = [item('info'), item('warning'), item('critical')];
    const kept = selectAlertableItems(items, { enabled: true, minSeverity: 'critical' });
    expect(kept.map((i) => i.severity)).toEqual(['critical']);
  });

  it("a floor of 'warning' drops info and keeps critical", () => {
    const items = [item('info'), item('warning'), item('critical')];
    const kept = selectAlertableItems(items, { enabled: true, minSeverity: 'warning' });
    expect(kept.map((i) => i.severity)).toEqual(['warning', 'critical']);
  });

  it('preserves the order it was given, so the email matches the page', () => {
    const items = [
      item('critical', { id: 'a' }),
      item('warning', { id: 'b' }),
      item('critical', { id: 'c' }),
    ];
    expect(selectAlertableItems(items, ON).map((i) => i.id)).toEqual(['a', 'b', 'c']);
  });

  it('an empty list stays empty rather than becoming a problem', () => {
    expect(selectAlertableItems([], ON)).toEqual([]);
  });
});

describe('planAlertDedupe', () => {
  it('sends an item nobody has been told about', () => {
    const plan = planAlertDedupe([item('warning', { id: 'a' })], []);
    expect(plan.toSend.map((i) => i.id)).toEqual(['a']);
    expect(plan.toRecord).toEqual([{ itemId: 'a', severity: 'warning' }]);
  });

  it('stays silent about an item already sent at the same severity', () => {
    const plan = planAlertDedupe(
      [item('warning', { id: 'a' })],
      [{ itemId: 'a', severity: 'warning' }]
    );
    expect(plan.toSend).toEqual([]);
  });

  it('speaks up again when an item escalates — the reason this function exists', () => {
    const plan = planAlertDedupe(
      [item('critical', { id: 'a' })],
      [{ itemId: 'a', severity: 'warning' }]
    );
    expect(plan.toSend.map((i) => i.id)).toEqual(['a']);
    expect(plan.toRecord).toEqual([{ itemId: 'a', severity: 'critical' }]);
  });

  it('stays silent when an item de-escalates — nobody needs good news by email', () => {
    const plan = planAlertDedupe(
      [item('info', { id: 'a' })],
      [{ itemId: 'a', severity: 'critical' }]
    );
    expect(plan.toSend).toEqual([]);
    // And the louder severity is left in place, so a re-escalation still fires.
    expect(plan.toRecord).toEqual([]);
    expect(plan.toForget).toEqual([]);
  });

  it('forgets an item whose condition has gone', () => {
    const plan = planAlertDedupe([], [{ itemId: 'gone', severity: 'warning' }]);
    expect(plan.toForget).toEqual(['gone']);
    expect(plan.toSend).toEqual([]);
  });

  it('forgets on a pass that also sends, not only on a quiet one', () => {
    const plan = planAlertDedupe(
      [item('warning', { id: 'new' })],
      [{ itemId: 'gone', severity: 'info' }]
    );
    expect(plan.toSend.map((i) => i.id)).toEqual(['new']);
    expect(plan.toForget).toEqual(['gone']);
  });

  it('re-alerts once a forgotten condition comes back', () => {
    const first = planAlertDedupe([], [{ itemId: 'a', severity: 'warning' }]);
    expect(first.toForget).toEqual(['a']);
    // The row is gone, so the same condition returning is new again.
    const second = planAlertDedupe([item('warning', { id: 'a' })], []);
    expect(second.toSend.map((i) => i.id)).toEqual(['a']);
  });

  it('keeps an unchanged item out of the email but never forgets it', () => {
    const plan = planAlertDedupe(
      [item('warning', { id: 'a' })],
      [{ itemId: 'a', severity: 'warning' }]
    );
    expect(plan.toForget).toEqual([]);
  });

  it('handles a mixed pass: one new, one unchanged, one escalated, one resolved', () => {
    const plan = planAlertDedupe(
      [
        item('info', { id: 'new' }),
        item('warning', { id: 'same' }),
        item('critical', { id: 'up' }),
      ],
      [
        { itemId: 'same', severity: 'warning' },
        { itemId: 'up', severity: 'info' },
        { itemId: 'gone', severity: 'critical' },
      ]
    );
    expect(plan.toSend.map((i) => i.id)).toEqual(['new', 'up']);
    expect(plan.toForget).toEqual(['gone']);
  });

  it('sends nothing and forgets nothing when there is nothing at all', () => {
    expect(planAlertDedupe([], [])).toEqual({ toSend: [], toRecord: [], toForget: [] });
  });
});

describe('escapeHtml', () => {
  it('neutralises tags, quotes and ampersands', () => {
    expect(escapeHtml(`<script>"x"&'y'`)).toBe(
      '&lt;script&gt;&quot;x&quot;&amp;&#39;y&#39;'
    );
  });

  it('escapes the ampersand first, so an escape is not double-escaped wrongly', () => {
    expect(escapeHtml('&lt;')).toBe('&amp;lt;');
  });
});

describe('renderAlertEmail', () => {
  it('escapes a wallet label carrying a script tag, which is the whole point', () => {
    const nasty = '<img src=x onerror=alert(1)>';
    const { html } = renderAlertEmail([item('warning', { headline: nasty })], BASE);
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('escapes the detail line too, not just the headline', () => {
    const { html } = renderAlertEmail(
      [item('warning', { detail: '</td><script>bad()</script>' })],
      BASE
    );
    expect(html).not.toContain('<script>bad()');
  });

  it('makes item links absolute, because a relative link in an email goes nowhere', () => {
    const { html } = renderAlertEmail([item('warning')], BASE);
    expect(html).toContain('https://hawkfolio.example/defi/flare#flare-pools');
  });

  it('drops the link rather than guessing when there is no site url', () => {
    const { html } = renderAlertEmail([item('warning')], '');
    expect(html).not.toContain('<a href');
    expect(html).toContain('A warning thing');
  });

  it('tolerates a trailing slash on the base url without doubling it', () => {
    const { html } = renderAlertEmail([item('warning')], 'https://hawkfolio.example/');
    expect(html).not.toContain('example//defi');
  });

  it('names the count and the loudest severity in the subject', () => {
    const { subject } = renderAlertEmail([item('info'), item('critical')], BASE);
    expect(subject).toContain('2 items');
    expect(subject).toContain('acting on now');
  });

  it('uses the singular for one item', () => {
    expect(renderAlertEmail([item('warning')], BASE).subject).toContain('1 item');
  });

  it('says plainly that nothing needs attention rather than sending a blank page', () => {
    const { subject, html } = renderAlertEmail([], BASE);
    expect(subject).toBe('Hawkfolio: nothing needs attention');
    expect(html).toContain('Nothing on your positions needs attention');
  });

  it('renders every item it is given', () => {
    const { html } = renderAlertEmail(
      [item('info', { headline: 'One' }), item('critical', { headline: 'Two' })],
      BASE
    );
    expect(html).toContain('One');
    expect(html).toContain('Two');
  });
});

describe('renderAlertEmail — display currency', () => {
  it('says which currency the figures are in when it is not dollars', () => {
    const { html } = renderAlertEmail([], 'https://app.example.com', 'EUR');
    expect(html).toContain('shown in euro');
    expect(html).toContain('converted from the US dollar figures');
  });

  it('says nothing at all for dollars, or when the currency is unknown', () => {
    expect(renderAlertEmail([], 'https://app.example.com', 'USD').html).not.toContain('shown in');
    expect(renderAlertEmail([], 'https://app.example.com').html).not.toContain('shown in');
  });
});

describe('renderAlertEmail — the inbox line', () => {
  it('spends the preheader on the loudest headline rather than the tagline', () => {
    const { html } = renderAlertEmail([item('critical', { headline: 'Close to liquidation' })], BASE);
    // Before the visible card, so the inbox picks this up and not the wordmark.
    expect(html.indexOf('Close to liquidation')).toBeLessThan(html.indexOf('Hawkfolio</div>'));
  });

  it('escapes the preheader too — it is the same user text, just hidden', () => {
    const { html } = renderAlertEmail([item('warning', { headline: '<b>x</b>' })], BASE);
    expect(html).not.toContain('<b>x</b>');
  });

  it('counts by severity, loudest first, and skips the empty ones', () => {
    const { html } = renderAlertEmail(
      [item('critical', { id: 'a' }), item('info', { id: 'b' }), item('info', { id: 'c' })],
      BASE
    );
    expect(html).toContain('1 acting on now · 2 worth knowing');
    expect(html).not.toContain('worth acting on');
  });
});

describe('renderAlertEmail — orientation on a row', () => {
  it('names the chain, which the item always carried and the email never showed', () => {
    const { html } = renderAlertEmail([item('warning', { chain: 'xrp' })], BASE);
    expect(html).toContain('XRP Ledger');
  });

  it('says how long a condition has been true, in whole days past two', () => {
    const now = new Date('2026-01-10T00:00:00Z');
    const { html } = renderAlertEmail(
      [item('warning', { sinceIso: '2026-01-07T00:00:00Z' })],
      BASE,
      undefined,
      now
    );
    expect(html).toContain('True for 3 days');
  });

  it('stays quiet rather than saying "0 hours" for something that just appeared', () => {
    const now = new Date('2026-01-10T00:00:00Z');
    const { html } = renderAlertEmail(
      [item('warning', { sinceIso: '2026-01-09T23:40:00Z' })],
      BASE,
      undefined,
      now
    );
    expect(html).not.toContain('True for');
  });

  it('ignores a clock skew that dates the condition in the future', () => {
    const now = new Date('2026-01-10T00:00:00Z');
    const { html } = renderAlertEmail(
      [item('warning', { sinceIso: '2026-02-01T00:00:00Z' })],
      BASE,
      undefined,
      now
    );
    expect(html).not.toContain('True for');
  });
});

describe('renderAlertEmail — the plain-text part', () => {
  it('restates every fact the markup carries, not a summary of them', () => {
    const now = new Date('2026-01-10T00:00:00Z');
    const { text } = renderAlertEmail(
      [
        item('critical', {
          chain: 'xpr',
          headline: 'Cold storage is staked but not voting',
          detail: 'Voting would earn about $120 a year.',
          sinceIso: '2026-01-04T00:00:00Z',
        }),
      ],
      BASE,
      undefined,
      now
    );
    expect(text).toContain('[ACTING ON NOW] XPR Network');
    expect(text).toContain('Cold storage is staked but not voting');
    expect(text).toContain('Voting would earn about $120 a year.');
    expect(text).toContain('True for 6 days');
    expect(text).toContain('https://hawkfolio.example/defi/flare#flare-pools');
  });

  it('carries no markup and no escaping — there is nothing to break out of', () => {
    const { text } = renderAlertEmail([item('warning', { headline: '<b>plain</b>' })], BASE);
    expect(text).toContain('<b>plain</b>');
    expect(text).not.toContain('&lt;');
  });

  it('has something to say when there is nothing to say', () => {
    const { text } = renderAlertEmail([], BASE);
    expect(text).toContain('All quiet');
    expect(text).toContain('Open Hawkfolio: https://hawkfolio.example/defi');
  });

  it('omits links entirely when there is no site url, like the markup does', () => {
    const { text } = renderAlertEmail([item('warning')], '');
    expect(text).not.toContain('http');
  });
});

describe('renderAlertEmail — the call to action', () => {
  it('is a padded cell rather than a styled anchor, so Outlook keeps the button', () => {
    const { html } = renderAlertEmail([item('warning')], BASE);
    expect(html).toContain('bgcolor="#D4AF37"');
    expect(html).toContain('Open Hawkfolio</a>');
  });

  it('loads nothing: no image, no font, no remote stylesheet', () => {
    const { html } = renderAlertEmail([item('critical'), item('info')], BASE);
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<link');
    expect(html).not.toContain('@import');
  });
});
