/**
 * What a logged-out visitor sees at `/`.
 *
 * Deliberately restrained. This is a page about money, and the fastest way to
 * lose someone's trust with their net worth is to sell to them too hard — so it
 * states what the product does, says plainly how their data is kept apart from
 * everyone else's, and gets out of the way.
 *
 * The page is ordered as an argument rather than a feature dump:
 *
 *   hero → **DeFi** → what you can feed it → what it shows you → what it can't do
 *
 * DeFi sits directly under the hero and is the only section with a gold edge,
 * because it is the one thing here that most trackers genuinely do not do. The
 * rest of the app is real and worth promoting, but it is table stakes — if a
 * visitor reads exactly one section before leaving, it should be that one.
 *
 * Everything claimed below is something the app actually does today. Nothing on
 * this page is aspirational, and it should stay that way: a portfolio tracker
 * caught overstating its coverage has nothing left to sell.
 */

import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  CheckCircle2,
  Coins,
  Download,
  HandCoins,
  Images,
  Layers,
  LineChart,
  Lock,
  PencilLine,
  PieChart,
  Route,
  Search,
  ShieldCheck,
  Sprout,
  Wallet,
} from 'lucide-react';
import Page from '@/client/components/Page';
import HawkMark from '@/client/components/HawkMark';
import DefiFlowDiagram from '@/client/components/defi/DefiFlowDiagram';
import { Button } from '@/client/components/ui/Button';

type Feature = {
  icon: typeof Coins;
  title: string;
  body: string;
};

/** Every chain a watch-only address can be added on today. Keep in sync with `WALLET_CHAINS`. */
const CHAINS = [
  'Bitcoin',
  'Ethereum',
  'Solana',
  'XRP',
  'Stellar',
  'XDC',
  'Flare',
  'Hedera',
  'XPR',
];

/* ------------------------------------------------------------------ defi */

/**
 * The three shapes a DeFi position takes, in the order they cost you visibility.
 *
 * Named by mechanic rather than by protocol, because the protocols change and
 * the mechanics don't — and because someone who has not used DeFi needs the
 * mechanic explained before a logo means anything to them.
 */
const DEFI_MECHANICS: Feature[] = [
  {
    icon: Sprout,
    title: 'Staked and delegated',
    body: 'Tokens bonded to a validator or delegated to a price feed still earn, but they have left the balance your wallet reports.',
  },
  {
    icon: HandCoins,
    title: 'Lent and borrowed',
    body: 'Deposits earning interest, debts accruing it, and the distance between the two — a health factor matters more than either number alone.',
  },
  {
    icon: Layers,
    title: 'Wrapped and pooled',
    body: 'Collateral pools, liquidity positions and yield vaults hand you a receipt token. Hawkfolio prices the position, not the receipt.',
  },
];

/** Live today, on the two chains built out. Not a roadmap — these are read. */
const DEFI_VENUES = [
  'FTSO delegation',
  'P-chain staking',
  'sFLR',
  'FAssets / FXRP',
  'Upshift',
  'Firelight',
  'Proton Loan',
  'XPR staking',
];

/* --------------------------------------------------------------- the rest */

const SOURCES: Feature[] = [
  {
    icon: Wallet,
    title: 'Watch-only wallets',
    body: 'Paste a public address on any of nine chains and balances read straight off the chain — no private key, no seed phrase, nothing that could sign.',
  },
  /*
   * The "Exchange accounts" card (Coinbase read-only keys, Uphold OAuth) is
   * pulled while the exchange tab is hidden — see the note in `Page.tsx`. A
   * landing page that sells a connection the app no longer offers a way to make
   * is the worst version of this: it is the first thing a visitor reads.
   */
  {
    icon: PencilLine,
    title: 'Anything entered by hand',
    body: 'Equities and ETFs price themselves live from the ticker. Everything else — metals, cash, private holdings — sits alongside at a value you set.',
  },
];

const VIEWS: Feature[] = [
  {
    icon: Coins,
    title: 'One row per asset',
    body: 'A coin held in a wallet, on an exchange and staked in a contract is one line with one combined balance — not three you add up in your head.',
  },
  {
    icon: PieChart,
    title: 'Allocation, two rings deep',
    body: 'An outer ring for asset classes and an inner one for the positions inside them. Open a class and it takes the whole circle.',
  },
  {
    icon: Route,
    title: 'Net worth flight path',
    body: 'A daily point stacked by asset class across 7 days, 30, 90 or everything you have — the shape of a year rather than a snapshot of a Tuesday.',
  },
  {
    icon: LineChart,
    title: 'Every asset, opened up',
    body: 'Open any line for a 24-hour chart and a breakdown of each place you hold it, down to the individual wallet, exchange and contract.',
  },
  {
    icon: Images,
    title: 'NFTs as a gallery',
    body: 'Collections found on your wallets shown as artwork instead of rows of hex, and kept out of net worth unless you price them yourself.',
  },
  {
    icon: Search,
    title: 'Search, and hide the dust',
    body: 'Find any holding by name or ticker, and fold away everything under a dollar so a long tail of airdrops stops crowding the view.',
  },
];

const CONTROLS: Feature[] = [
  {
    icon: ShieldCheck,
    title: 'Two-factor authentication',
    body: 'Optional TOTP from any authenticator app, with single-use recovery codes for the day the phone goes missing.',
  },
  {
    icon: Lock,
    title: 'Filtered at the database',
    body: 'Every read is scoped to your account on the server, not hidden in the interface. Two people can track the same public address and never know it.',
  },
  {
    icon: Download,
    title: 'Export it, or erase it',
    body: 'Download the whole portfolio as JSON whenever you want, and delete the account outright — holdings, wallets, history, all of it.',
  },
];

/* ------------------------------------------------------------- components */

function FeatureCard({ icon: Icon, title, body, delay = 0 }: Feature & { delay?: number }) {
  return (
    <div
      className="animate-tile-in rounded-lg border border-line bg-navy p-5 transition-colors hover:border-line-bright"
      style={{ animationDelay: `${delay}ms` }}
    >
      <Icon className="size-5 text-gold" />
      <h3 className="mt-3 text-[15px] font-semibold text-bone">{title}</h3>
      <p className="mt-1.5 text-sm leading-relaxed text-mute">{body}</p>
    </div>
  );
}

/**
 * A numbered stage of the page's argument.
 *
 * The numeral is the only ordinal cue — the sections would otherwise read as
 * three interchangeable grids, when they are actually a sequence: put data in,
 * look at it, stay in control of it.
 */
function Stage({
  step,
  title,
  lead,
  children,
}: {
  step: string;
  title: string;
  lead: string;
  children: ReactNode;
}) {
  return (
    <section>
      <div className="animate-rise max-w-2xl">
        <div className="flex items-baseline gap-3">
          <span className="num text-sm text-faint">{step}</span>
          <h2 className="text-[22px] font-bold tracking-[-0.01em] text-bone sm:text-2xl">
            {title}
          </h2>
        </div>
        <p className="mt-2 text-sm leading-relaxed text-mute">{lead}</p>
      </div>
      <div className="mt-5">{children}</div>
    </section>
  );
}

/**
 * The DeFi band — the loudest thing on the page, and the only gold-edged one.
 *
 * It gets the flow diagram from `/defi` rather than a stock illustration
 * because the diagram already answers the question a newcomer actually has
 * ("what is a position, versus a balance?") and it carries no live data, so it
 * is safe to render to a logged-out stranger.
 */
function DefiHighlight() {
  return (
    <section className="animate-rise relative overflow-hidden rounded-2xl border border-gold/30 bg-navy p-6 sm:p-9">
      {/* A single warm bloom, well outside the text. Enough to make the section
          read as raised without tinting anything anyone has to read. */}
      <div
        aria-hidden
        className="pointer-events-none absolute -right-28 -top-28 size-72 rounded-full bg-gold/[0.07] blur-3xl"
      />

      <div className="relative grid items-center gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div>
          <p className="text-xs font-semibold tracking-[0.02em] text-gold">
            The part most trackers miss
          </p>

          <h2 className="mt-2 text-[26px] font-extrabold leading-tight tracking-[-0.02em] text-bone sm:text-[32px]">
            DeFi, counted properly
          </h2>

          <p className="mt-4 text-[15px] leading-relaxed text-mute">
            A wallet showing almost nothing can be a wallet with most of your money at
            work. The moment an asset is staked, delegated, lent or posted as collateral
            it stops being a balance and starts being a position — and every tracker that
            reads only wallet balances quietly leaves it out of your net worth.
          </p>

          <p className="mt-3 text-[15px] leading-relaxed text-mute">
            Hawkfolio reads those positions from the contracts holding them and folds them
            into the same total as everything else —{' '}
            <span className="text-bone-dim">exactly once</span>, which is harder than it
            sounds when the same token can be wrapped, delegated and pooled at the same
            time. Borrowings are subtracted rather than ignored, so what you see is what
            you actually own.
          </p>
        </div>

        {/*
          Hidden on phones on purpose. The labels inside are 11px at the SVG's
          natural 560px width, so on a 375px screen they scale to under 7px —
          an unreadable smudge that costs vertical space and says nothing. The
          three mechanic cards below carry the same content in real text.
        */}
        <DefiFlowDiagram className="hidden h-auto w-full sm:block" />
      </div>

      <ul className="relative mt-8 grid gap-3 sm:grid-cols-3">
        {DEFI_MECHANICS.map((mechanic, index) => (
          <li
            key={mechanic.title}
            className="animate-tile-in rounded-lg border border-line bg-navy-light p-4"
            style={{ animationDelay: `${120 + index * 80}ms` }}
          >
            <mechanic.icon className="size-4 text-gold" />
            <h3 className="mt-2 text-sm font-semibold text-bone">{mechanic.title}</h3>
            <p className="mt-1.5 text-sm leading-relaxed text-bone-dim">{mechanic.body}</p>
          </li>
        ))}
      </ul>

      <div className="relative mt-7 border-t border-line pt-5">
        <p className="text-xs text-faint">Read today on Flare and XPR Network</p>
        <ul className="mt-2.5 flex flex-wrap gap-1.5">
          {DEFI_VENUES.map((venue) => (
            <li
              key={venue}
              className="rounded-pill border border-line-bright px-2.5 py-0.5 text-[11px] text-bone-dim"
            >
              {venue}
            </li>
          ))}
        </ul>
        <p className="mt-4 max-w-2xl text-sm leading-relaxed text-mute">
          Every one of these is read from a public address. Hawkfolio watches — it never
          signs, never stakes, never claims, and never moves anything.
        </p>
      </div>
    </section>
  );
}

/* -------------------------------------------------------------- the page */

export default function LandingPage() {
  /**
   * Set by the redirect at the end of account deletion. Deleting your account
   * signs you out, so the confirmation has nowhere to live but here — and an
   * irreversible action that ends by silently dropping someone on a marketing
   * page reads like something went wrong.
   */
  const [searchParams] = useSearchParams();
  const wasDeleted = searchParams.get('deleted') === '1';

  return (
    <Page
      seo={{
        title: undefined,
        description:
          'Hawkfolio tracks crypto, stocks, NFTs and DeFi positions — staking, lending and collateral pools included — in one private portfolio, and visualises them together. Your view from above.',
      }}
    >
      <div className="flex flex-col gap-16 py-8 sm:gap-20 sm:py-14">
        {wasDeleted && (
          <div
            role="status"
            className="mx-auto flex max-w-xl animate-fade-in items-start gap-2.5 rounded-lg border border-line-bright bg-navy-light/60 p-4"
          >
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-gain" />
            <p className="text-sm leading-relaxed text-bone-dim">
              Your account and all of its data have been deleted. Your email address is
              free to use again if you ever want to come back.
            </p>
          </div>
        )}

        {/* ------------------------------------------------------------ hero */}
        <section className="flex flex-col items-center text-center">
          <HawkMark className="size-10 animate-breathe text-gold" />

          <h1 className="mt-6 max-w-3xl animate-rise text-[34px] font-extrabold leading-[1.1] tracking-[-0.02em] text-bone sm:text-[52px]">
            Everything you own,
            <br />
            <span className="text-gold">from above</span>
          </h1>

          <p className="mt-5 max-w-2xl animate-rise text-[15px] leading-relaxed text-mute sm:text-base">
            Crypto, equities, NFTs and the DeFi positions most trackers can't see — pulled
            into one portfolio, priced live, charted over time, and private to you.
          </p>

          <div className="mt-8 flex animate-rise flex-wrap items-center justify-center gap-3">
            <Link to="/signup">
              <Button size="lg">Create your portfolio</Button>
            </Link>
            <Link to="/login">
              <Button size="lg" variant="outline">
                Sign in
              </Button>
            </Link>
          </div>

          <p className="mt-4 text-xs text-faint">
            Free while in early access. No card, no keys, no seed phrase.
          </p>
        </section>

        {/* ------------------------------------------------------------ defi */}
        <DefiHighlight />

        {/* --------------------------------------------------------- sources */}
        <Stage
          step="01"
          title="Bring everything in"
          lead="Three ways in, so nothing has to be left out of the total just because it lives somewhere awkward."
        >
          <div className="grid gap-4 sm:grid-cols-3">
            {SOURCES.map((item, index) => (
              <FeatureCard key={item.title} {...item} delay={index * 70} />
            ))}
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-xs text-faint">Chains read today</span>
            {CHAINS.map((chain) => (
              <span
                key={chain}
                className="rounded-pill border border-line px-2.5 py-0.5 text-[11px] text-bone-dim"
              >
                {chain}
              </span>
            ))}
          </div>
        </Stage>

        {/* ----------------------------------------------------------- views */}
        <Stage
          step="02"
          title="See the whole thing at once"
          lead="Six views of one portfolio. Visualisation is the point of hawkfolio — a total is a fact, but a shape is something you can act on."
        >
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {VIEWS.map((item, index) => (
              <FeatureCard key={item.title} {...item} delay={index * 60} />
            ))}
          </div>
        </Stage>

        {/* -------------------------------------------------------- controls */}
        <Stage
          step="03"
          title="Stay in control of it"
          lead="What hawkfolio can't do matters as much as what it can. It cannot move your money, and it cannot show your portfolio to anyone else."
        >
          <div className="grid gap-4 sm:grid-cols-3">
            {CONTROLS.map((item, index) => (
              <FeatureCard key={item.title} {...item} delay={index * 70} />
            ))}
          </div>

          <p className="mt-4 max-w-2xl text-sm leading-relaxed text-mute">
            Prices come from public market feeds, and only the ticker is ever sent to them
            — never your positions. Read the{' '}
            <Link to="/privacy" className="text-gold underline-offset-4 hover:underline">
              privacy policy
            </Link>{' '}
            before you sign up, not after.
          </p>
        </Stage>

        {/* ------------------------------------------------------------- cta */}
        <section className="flex flex-col items-center gap-4 text-center">
          <h2 className="text-xl font-bold text-bone">Ready to see it all in one place?</h2>
          <p className="max-w-md text-sm leading-relaxed text-mute">
            Start with one address. Hawkfolio will find what's on it — including the parts
            that left the wallet.
          </p>
          <Link to="/signup">
            <Button size="lg">Create your portfolio</Button>
          </Link>
        </section>
      </div>
    </Page>
  );
}
