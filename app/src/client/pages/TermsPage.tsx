/**
 * Terms of service.
 *
 * Replaces a two-clause scaffold that the signup form was already collecting
 * consent to — an agreement that said essentially nothing while being presented
 * as one, which is worse than having no checkbox at all.
 *
 * The load-bearing clauses for this particular product are 2 and 3: hawkfolio
 * displays money but does not touch it, and the numbers it displays come from
 * free public feeds that are routinely delayed or wrong. Everything else is
 * ordinary, but those two are what stop a user treating the dashboard as a
 * statement of account.
 */

import {
  CONTACT_EMAIL,
  GOVERNING_LAW,
  LEGAL_ENTITY,
  MINIMUM_AGE,
  PRODUCT,
} from '@/shared/legal';
import {
  Bullets,
  Callout,
  Em,
  LegalDocument,
  P,
  type Clause,
} from '@/client/components/legal/LegalDocument';

const operator = LEGAL_ENTITY ?? `the operator of ${PRODUCT}`;

const CLAUSES: Clause[] = [
  {
    title: 'Agreement',
    body: (
      <>
        <P>
          These terms are an agreement between you and {operator} covering your use of{' '}
          {PRODUCT}. By creating an account or using the service you accept them. If you
          do not, please do not use {PRODUCT}.
        </P>
        <P>
          You must be at least {MINIMUM_AGE} years old to hold an account, and you must
          give an email address you control.
        </P>
      </>
    ),
  },
  {
    title: 'What hawkfolio is — and is not',
    body: (
      <>
        <P>
          {PRODUCT} is a tool for recording and viewing a portfolio you already hold. It
          reads public information and shows you your own figures back.
        </P>
        <Callout>
          <Em>Nothing in {PRODUCT} is financial, investment, tax or legal advice.</Em> We
          are not a broker, exchange, custodian, investment adviser or money transmitter.
          We do not execute trades, hold your assets, or move funds, and we never have
          access to do so. Decisions you make after looking at this app are yours alone.
        </Callout>
        <P>
          Wallets are <Em>watch-only</Em>. You may only add addresses you own or are
          otherwise entitled to monitor. Adding an address gives neither you nor us any
          control over what it holds.
        </P>
      </>
    ),
  },
  {
    title: 'The numbers may be wrong',
    body: (
      <>
        <P>
          Prices come from free public market feeds and public blockchain nodes. They can
          be delayed, incomplete, mismatched to the wrong instrument, or simply
          unavailable — and when a feed fails, a position may show no price at all.
        </P>
        <Bullets
          items={[
            'Prices are indicative, not quotes. You cannot transact at them.',
            'Values you enter by hand — manual prices, NFT estimates, cost basis — are yours, and we do not check them.',
            'NFT collections carry no automatic valuation and are excluded from your net worth unless you assign a value yourself.',
            'Totals are a convenience, not a statement of account, a valuation, or a tax record.',
          ]}
        />
        <P>
          Check anything that matters against your exchange, broker or custodian before
          acting on it.
        </P>
      </>
    ),
  },
  {
    title: 'Your account',
    body: (
      <>
        <P>
          You are responsible for your password and for what happens under your account.
          Accounts are for one person; please do not share yours.
        </P>
        <P>
          Two-factor authentication is available in your account settings and we strongly
          recommend turning it on. Until you do, your password is the only thing
          protecting your account — use a long, unique one. If you enable it, keep your
          recovery codes somewhere safe: losing both your authenticator app and your
          codes means losing access. If you think someone else has access, change your
          password immediately and email <Em>{CONTACT_EMAIL}</Em>.
        </P>
      </>
    ),
  },
  {
    title: 'Acceptable use',
    body: (
      <>
        <P>You agree not to:</P>
        <Bullets
          items={[
            'attempt to access another user’s data, or any part of the system you have not been granted access to;',
            'scrape the service, or drive it automatically at a volume a person could not — including using it as a proxy for the market data and blockchain services behind it;',
            'interfere with the service, probe it destructively, or attempt to disrupt it for others;',
            'use it unlawfully, or to launder, disguise or facilitate anything illegal;',
            'resell or redistribute data obtained through it as if it were your own feed.',
          ]}
        />
        <P>
          Good-faith security research is welcome. Report findings to{' '}
          <Em>{CONTACT_EMAIL}</Em> before disclosing them, and do not access or destroy
          other people’s data while doing it.
        </P>
      </>
    ),
  },
  {
    title: 'Your data stays yours',
    body: (
      <>
        <P>
          You keep ownership of everything you enter. You give us only the permission
          needed to run the service for you: to store your data, process it, and display
          it back to you.
        </P>
        <P>
          You can download a complete copy or delete everything at any time from the
          Account page. How we handle your information is set out in the{' '}
          <a
            href="/privacy"
            className="font-medium text-gold transition-colors hover:text-gold-glow"
          >
            privacy policy
          </a>
          , which forms part of these terms.
        </P>
      </>
    ),
  },
  {
    title: 'Availability and changes',
    body: (
      <P>
        {PRODUCT} is in early access. It is provided as it is, without any promise of
        uptime. Features may change or be withdrawn, upstream data providers may break or
        restrict access, and maintenance may interrupt the service. We will avoid
        destroying your data without warning, but we cannot guarantee availability.
      </P>
    ),
  },
  {
    title: 'Fees',
    body: (
      <P>
        {PRODUCT} is currently free. Paid plans may be introduced later. If they are, we
        will tell you in advance, and you will never be charged without agreeing to a
        price first. Any subscription terms will be presented separately at that point.
      </P>
    ),
  },
  {
    title: 'Ending it',
    body: (
      <>
        <P>
          You may stop at any time by deleting your account, which erases your data
          immediately and permanently. There is no backup to restore from, so download
          anything you want to keep first.
        </P>
        <P>
          We may suspend or close an account that breaches these terms, or where we are
          required to by law. Where it is reasonable to do so, we will tell you first and
          give you a chance to export your data.
        </P>
      </>
    ),
  },
  {
    title: 'No warranty',
    body: (
      <P>
        {PRODUCT} is provided “as is” and “as available”. To the fullest extent the law
        allows, we make no warranties of any kind — express or implied — including
        merchantability, fitness for a particular purpose, accuracy, or uninterrupted
        operation. Some jurisdictions do not allow these exclusions, in which case they
        apply to you only as far as the law permits.
      </P>
    ),
  },
  {
    title: 'Limits on liability',
    body: (
      <>
        <P>
          To the fullest extent the law allows, we are not liable for trading or
          investment losses, lost profits, lost data, or any indirect or consequential
          loss arising from your use of {PRODUCT} — including from prices being wrong,
          delayed or missing.
        </P>
        <P>
          Nothing here excludes liability that cannot lawfully be excluded, such as for
          death or personal injury caused by negligence, or for fraud. Your statutory
          rights as a consumer are unaffected.
        </P>
      </>
    ),
  },
  {
    title: 'Changes to these terms',
    body: (
      <P>
        We may update these terms. The date at the top changes when we do, and for a
        material change we will email you before it takes effect. Continuing to use{' '}
        {PRODUCT} afterwards means you accept the revised terms; if you would rather not,
        you can delete your account.
      </P>
    ),
  },
  /**
   * Governing law, from `GOVERNING_LAW` in `legal.ts`.
   */
  ...(GOVERNING_LAW
    ? [
        {
          title: 'Governing law',
          body: (
            <P>
              These terms are governed by {GOVERNING_LAW}, and the courts there have
              exclusive jurisdiction over any dispute, except where mandatory consumer
              protection law in your own country gives you the right to bring a claim
              locally.
            </P>
          ),
        } satisfies Clause,
      ]
    : []),
  {
    title: 'Contact',
    body: (
      <P>
        Questions about these terms, or anything else: <Em>{CONTACT_EMAIL}</Em>.
      </P>
    ),
  },
];

export default function TermsPage() {
  return (
    <LegalDocument
      title="Terms of service"
      description="The terms you agree to when using hawkfolio, including what it is, what it is not, and the limits of the figures it shows."
      summary={
        <P>
          The short version: {PRODUCT} shows you a portfolio you already own. It cannot
          trade, hold or move anything, its prices come from free public feeds and may be
          wrong, and nothing it displays is financial advice. Your data stays yours and
          you can take it or delete it whenever you like. The detail is below.
        </P>
      }
      clauses={CLAUSES}
    />
  );
}
