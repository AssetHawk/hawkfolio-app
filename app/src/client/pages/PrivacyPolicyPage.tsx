/**
 * Privacy policy.
 *
 * Written from the code rather than from a template: every claim here maps to
 * something in `src/server`, and the list of recipients comes from
 * `@/shared/legal` so it cannot quietly fall out of date. Where the honest
 * answer is unflattering — chain nodes see the addresses you track, two-factor
 * authentication is optional and off by default, deleted data has no backup to
 * restore from — it says so. A policy that overstates protection is a
 * liability, not marketing.
 */

import {
  BROWSER_LOADED_HOSTS,
  CONTACT_EMAIL,
  DATA_RECIPIENTS,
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
    title: 'Who this covers',
    body: (
      <>
        <P>
          This policy describes how {PRODUCT} handles information about you. “We” means{' '}
          {operator}. It applies to the {PRODUCT} website and nothing else — it does not
          cover the exchanges, wallets, block explorers or market data sites you may visit
          separately.
        </P>
        <P>
          Questions, or a request to see or delete your data, go to{' '}
          <Em>{CONTACT_EMAIL}</Em>.
        </P>
      </>
    ),
  },
  {
    title: 'What we collect',
    body: (
      <>
        <P>Only what the service needs to work. In full:</P>
        <Bullets
          items={[
            <>
              <Em>Your account.</Em> Your email address, an account handle, the date you
              signed up, and your password — stored only as a bcrypt hash. We cannot read
              your password, and neither can anyone who obtains the database.
            </>,
            <>
              <Em>What you enter.</Em> The positions you record: asset class, ticker or
              collection, quantity, cost basis, and any prices or NFT values you set by
              hand.
            </>,
            <>
              <Em>Wallet addresses you add.</Em> Public addresses only, for watching. We
              also store what we read from the public chain against them: balances, tokens
              and NFT collections.
            </>,
            <>
              <Em>History we derive.</Em> One net worth snapshot per day, so the timeline
              has something to draw.
            </>,
            <>
              <Em>Technical records.</Em> Server logs and performance monitoring, which
              record IP addresses, timestamps and which parts of the app were called.
              These exist to keep the service running and to investigate faults and abuse.
            </>,
          ]}
        />
      </>
    ),
  },
  {
    title: 'What we never collect',
    body: (
      <>
        <Callout>
          {PRODUCT} never asks for a private key, a seed phrase, or an exchange or
          brokerage login, and stores nothing that could move funds. Wallets are{' '}
          <Em>watch-only</Em>. There is no field in the database capable of authorising a
          transaction.
        </Callout>
        <P>
          We also do not use advertising identifiers, device fingerprinting, session
          recording, or third-party analytics. We do not buy information about you from
          data brokers. We do not currently take payments, so we hold no card details.
        </P>
      </>
    ),
  },
  {
    title: 'How we use it',
    body: (
      <>
        <Bullets
          items={[
            'To show you your portfolio: pricing your positions, reading your wallets, and drawing your history.',
            'To operate your account: signing you in, verifying your email address, and resetting your password.',
            'To keep the service working and secure: diagnosing faults, and rate-limiting abuse.',
            'To email you about the service when something requires it — a verification link, a password reset, or a material change to this policy.',
          ]}
        />
        <P>
          We do not use your data to train machine learning models, and we do not profile
          you for advertising.
        </P>
      </>
    ),
  },
  {
    title: 'We do not sell your data',
    body: (
      <P>
        We do not sell personal information, and we do not share it for cross-context
        behavioural advertising — as those terms are used in the California Consumer
        Privacy Act. We have never done so. Your holdings are not a product we trade in.
      </P>
    ),
  },
  {
    title: 'Who else sees it',
    body: (
      <>
        <P>
          Running the app means asking other services questions on your behalf. What each
          one receives differs a great deal, so they are separated here rather than
          lumped together:
        </P>
        {DATA_RECIPIENTS.map((group) => (
          <div key={group.title} className="rounded-lg border border-line bg-navy/60 p-4">
            <h3 className="text-sm font-semibold text-bone">{group.title}</h3>
            <p className="mt-1 text-sm leading-relaxed text-mute">{group.note}</p>
            <ul className="mt-3 flex flex-col gap-2 border-t border-line pt-3">
              {group.entries.map((entry) => (
                <li key={entry.name} className="text-sm leading-relaxed text-mute">
                  <span className="font-medium text-bone-dim">{entry.name}</span> —{' '}
                  {entry.receives}
                </li>
              ))}
            </ul>
          </div>
        ))}
        <P>
          Separately, your browser loads some images directly from third parties, which
          means those hosts see <Em>your</Em> IP address rather than our server’s:
        </P>
        <Bullets items={BROWSER_LOADED_HOSTS} />
        <P>
          We may also disclose information if we are legally required to, or where it is
          necessary to investigate abuse or protect someone’s safety.
        </P>
      </>
    ),
  },
  {
    title: 'Where it is stored',
    body: (
      <P>
        On infrastructure operated by Modelence Cloud, hosted in the United States. If you
        are in the UK, the EEA or Switzerland, using {PRODUCT} means your information is
        transferred there.
      </P>
    ),
  },
  {
    title: 'How long we keep it',
    body: (
      <>
        <Bullets
          items={[
            <>
              <Em>Your portfolio data</Em> is kept until you delete it, either row by row
              or by deleting your account.
            </>,
            <>
              <Em>When you delete your account</Em>, your positions, wallets, NFT
              collections and history are erased immediately. Your account record is kept
              as an empty marker with your email address, password and personal details
              stripped out — it cannot be signed into, and your email address is released
              so you could sign up again later.
            </>,
            <>
              <Em>Technical logs</Em> are kept for a short period for security and
              debugging, then discarded.
            </>,
          ]}
        />
        <Callout>
          Deletion is immediate and permanent. We do not keep a backup copy of your
          portfolio to restore from, so there is no recovery window and no way for us to
          undo it. Download your data first if you might want it.
        </Callout>
      </>
    ),
  },
  {
    title: 'Your rights',
    body: (
      <>
        <P>
          Two of these are built into the app and need no request — see{' '}
          <Em>Account</Em>, reachable from your handle in the header:
        </P>
        <Bullets
          items={[
            <>
              <Em>Get a copy.</Em> “Download my data” produces a complete JSON file of
              everything we store about you, immediately.
            </>,
            <>
              <Em>Erase it.</Em> “Delete my account” erases your data and closes your
              account, immediately.
            </>,
            <>
              <Em>Correct it.</Em> Every position, wallet and value can be edited or
              removed in the app.
            </>,
          ]}
        />
        <P>
          Depending on where you live you may also have the right to object to or restrict
          processing, to withdraw consent, and to complain to a data protection authority
          — in the UK, the Information Commissioner’s Office; in the EEA, your national
          supervisory authority. For anything not covered by the buttons above, email{' '}
          <Em>{CONTACT_EMAIL}</Em>. We will respond within one month. We will not charge
          you for exercising these rights, or treat you differently for it.
        </P>
      </>
    ),
  },
  {
    title: 'Cookies',
    body: (
      <>
        <P>
          {PRODUCT} uses two cookies, both strictly necessary, and no others. There is no
          advertising or analytics cookie to consent to, which is why there is no cookie
          banner.
        </P>
        <Bullets
          items={[
            <>
              <Em>authToken</Em> — keeps you signed in. Deleting it signs you out.
            </>,
            <>
              A <Em>short-lived password reset cookie</Em>, set when you follow a reset
              link and discarded once the password is changed. It is marked HttpOnly, so
              page scripts cannot read it, and the reset token never appears in the
              address bar.
            </>,
          ]}
        />
      </>
    ),
  },
  {
    title: 'Security',
    body: (
      <>
        <Bullets
          items={[
            'Passwords are stored as bcrypt hashes, never in a readable form.',
            'All traffic is encrypted in transit over HTTPS.',
            'Every read of your data is filtered by your account identity on the server, before results leave the database — not hidden in the interface.',
            'Deleting your account requires your password again, so a borrowed or stolen session cannot destroy your records.',
            'Two-factor authentication is available. Once you turn it on, a code from your authenticator app is required before any of your portfolio data will load, so a stolen password on its own is not enough to read your holdings.',
          ]}
        />
        <Callout>
          <Em>Two-factor authentication is off until you turn it on</Em>, and until then
          your password is the only thing protecting your account — so please use a long,
          unique one. One honest limit worth stating: a correct password still opens a
          signed-in session, and the second factor is checked before your data is
          released rather than at the sign-in screen itself. Someone with your password
          would see your name and nothing else.
        </Callout>
        <P>
          No system is perfectly secure. If you find a vulnerability, please report it to{' '}
          <Em>{CONTACT_EMAIL}</Em> rather than disclosing it publicly, and we will work
          with you on it.
        </P>
      </>
    ),
  },
  {
    title: 'Children',
    body: (
      <P>
        {PRODUCT} is not intended for anyone under {MINIMUM_AGE}, and we do not knowingly
        collect information about them. If you believe a child has created an account,
        email <Em>{CONTACT_EMAIL}</Em> and we will remove it.
      </P>
    ),
  },
  {
    title: 'Changes to this policy',
    body: (
      <P>
        If this policy changes, the date at the top changes with it. If a change
        materially affects how your information is handled, we will email you before it
        takes effect rather than relying on you to re-read the page.
      </P>
    ),
  },
];

export default function PrivacyPolicyPage() {
  return (
    <LegalDocument
      title="Privacy policy"
      description="What hawkfolio stores about you, who else sees it, how long it is kept, and how to get a copy or delete it."
      summary={
        <P>
          The short version: {PRODUCT} stores the portfolio you enter and the public wallet
          addresses you ask it to watch. It never touches a private key or a seed phrase.
          It does not sell your data, run advertising, or track you across other sites. You
          can download everything or delete all of it from the Account page at any time.
          The detail is below.
        </P>
      }
      clauses={CLAUSES}
    />
  );
}
