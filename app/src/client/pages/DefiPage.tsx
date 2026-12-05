/**
 * DeFi projects — the directory that sits above the per-chain DeFi views.
 *
 * Hawkfolio's other pages are organised by *asset*: what you hold, what it is
 * worth, how it is split. This one is organised by *venue*, because a DeFi
 * position is not really a holding — it is a relationship with a contract, and
 * which contract it is determines what can be read about it and what can go
 * wrong with it. Flare, XPR, XRPL and Ethereum are the ones built out; the rest are named
 * honestly as not built, with the specific thing each would read, so the grid is
 * a roadmap rather than a wall of logos.
 *
 * Deliberately static. It makes no queries: it is a directory, and the numbers
 * live one click in. A page that fans out RPC calls across seven chains to
 * decorate a menu would be slow at exactly the moment the user is still
 * deciding where to go.
 */

import { Link } from 'react-router-dom';
import {
  ArrowUpRight,
  Coins,
  Droplets,
  Flame,
  Gift,
  HandCoins,
  Landmark,
  Layers,
  Lock,
  Route,
  ScrollText,
  Sparkles,
  Waves,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import Page from '@/client/components/Page';
import DefiFlowDiagram from '@/client/components/defi/DefiFlowDiagram';
import { cn } from '@/client/lib/utils';

type ProjectStatus = 'active' | 'planned';

interface DefiProject {
  name: string;
  /** The chain, when it differs from the project name. */
  network: string;
  status: ProjectStatus;
  icon: LucideIcon;
  /** Accent for the card's icon tile. Never gold — gold means interactive. */
  tone: string;
  /** What the page does, or would do. Concrete, not marketing. */
  blurb: string;
  /** Named protocols, so "planned" is a commitment rather than a gesture. */
  protocols: string[];
  to?: string;
}

/**
 * Only chains Hawkfolio can already sync a wallet on appear here. Listing a
 * chain the app cannot read would turn "planned" into a wish.
 *
 * Bitcoin is missing on purpose: there is no on-chain DeFi to read from a
 * watch-only Bitcoin address, and a card saying so would be noise.
 */
const PROJECTS: DefiProject[] = [
  {
    name: 'Flare',
    network: 'Flare mainnet',
    status: 'active',
    icon: Flame,
    tone: 'var(--color-class-crypto)',
    blurb:
      'FTSO delegation, validator stake, liquid staking, FAsset collateral pools and FXRP yield vaults — every form your FLR is held in, counted once.',
    protocols: ['FTSO', 'P-chain staking', 'sFLR', 'FAssets', 'Upshift', 'Firelight'],
    to: '/defi/flare',
  },
  {
    name: 'XPR Network',
    network: 'XPR mainnet',
    status: 'active',
    icon: HandCoins,
    tone: 'var(--color-class-other)',
    blurb:
      'Native staking — including whether it is actually earning, since XPR pays only accounts that vote — plus Metal X pools and farms, and Proton Loan deposits, debts and distance to liquidation.',
    protocols: ['Native staking', 'Producer votes', 'Metal X pools', 'Proton Loan'],
    to: '/defi/xpr',
  },
  {
    name: 'XRP Ledger',
    network: 'XRPL mainnet',
    status: 'active',
    icon: Waves,
    tone: 'var(--color-class-stock)',
    blurb:
      'AMM liquidity pools, read straight from your trust lines — what each pool holds, your share of both sides, and the fee swappers pay you. No indexer, no protocol to connect.',
    protocols: ['XRPL AMM', 'LP trust lines'],
    to: '/defi/xrp',
  },
  {
    name: 'Ethereum',
    network: 'Mainnet',
    status: 'active',
    icon: Layers,
    tone: 'var(--color-class-nft)',
    blurb:
      'Aave v3 supplies and borrowings, priced by Aave\u2019s own oracle, with how far each address sits from being liquidated. Lido staking receipts are read as ordinary balances. Uniswap is not read yet.',
    protocols: ['Aave v3', 'Lido (stETH, wstETH)'],
    to: '/defi/ethereum',
  },
  {
    name: 'Solana',
    network: 'Mainnet beta',
    status: 'planned',
    icon: Zap,
    tone: 'var(--color-class-crypto)',
    blurb:
      'Native stake accounts plus liquid staking tokens. The subtlety is that a stake account is a separate account, so a plain balance read misses it entirely.',
    protocols: ['Marinade', 'Jito', 'Native stake'],
  },
  {
    name: 'Hedera',
    network: 'Hedera mainnet',
    status: 'planned',
    icon: Droplets,
    tone: 'var(--color-class-stock)',
    blurb:
      'Account-level staking to a node, and LP positions on the HTS-based DEXes — two different APIs for what looks like one balance.',
    protocols: ['Node staking', 'SaucerSwap'],
  },
  {
    name: 'Stellar',
    network: 'Stellar mainnet',
    status: 'planned',
    icon: Landmark,
    tone: 'var(--color-class-other)',
    blurb:
      'Classic liquidity pool shares, and Soroban contract positions once there is something worth reading in them.',
    protocols: ['Liquidity pools', 'Soroban'],
  },
  {
    name: 'XDC',
    network: 'XDC network',
    status: 'planned',
    icon: Coins,
    tone: 'var(--color-class-other)',
    blurb:
      'Masternode delegation and the small set of EVM protocols deployed on it. Smallest surface here, and the quickest to add once the shape is proven.',
    protocols: ['Masternode staking'],
  },
];

/** The three mechanics the diagram names, spelled out underneath it. */
const CONCEPTS = [
  {
    icon: Lock,
    title: 'Your keys stay yours',
    body: 'DeFi positions are held by contracts you can inspect, not by a company. That cuts counterparty risk and replaces it with contract risk.',
  },
  {
    icon: Sparkles,
    title: 'Yield has a source',
    body: 'Rewards come from somewhere real — block rewards, borrower interest, trading fees. If a rate has no visible source, that is the finding.',
  },
  {
    icon: Layers,
    title: 'One balance, many states',
    body: 'The same token can be idle, wrapped, delegated, staked or posted as collateral. Balance sheets look identical; outcomes do not.',
  },
];

export default function DefiPage() {
  const active = PROJECTS.filter((project) => project.status === 'active');
  const planned = PROJECTS.filter((project) => project.status === 'planned');

  return (
    <Page seo={{ title: 'DeFi projects' }}>
      <div className="flex flex-col gap-6">
        <div className="animate-rise">
          <h1 className="text-2xl font-bold text-bone sm:text-[28px]">DeFi projects</h1>
          <p className="mt-1 max-w-2xl text-sm text-mute">
            Where your assets are put to work, chain by chain. Every position here is read from a
            public address — Hawkfolio watches, it never signs.
          </p>
        </div>

        <Explainer />

        <section className="flex flex-col gap-3">
          <SectionHeading
            title="Active"
            note={`${active.length} of ${PROJECTS.length} networks built out`}
          />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {active.map((project, index) => (
              <ProjectCard key={project.name} project={project} index={index} />
            ))}
          </div>
        </section>

        <RecordsBand activeCount={active.length} />

        <section className="flex flex-col gap-3">
          <SectionHeading
            title="Possible next"
            note="Named, not built — each one needs its own reader"
          />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {planned.map((project, index) => (
              <ProjectCard key={project.name} project={project} index={index + active.length} />
            ))}
          </div>
        </section>
      </div>
    </Page>
  );
}

/**
 * The bridge from "what I hold" to "what happened".
 *
 * The project cards above all answer the present tense — they read balances, so a
 * pool you exited last year vanishes from them completely. These three pages are
 * built from the transaction ledger instead, which is the only place that record
 * survives. Positions leads because it is the same subject as the cards above,
 * just with a past; the other two are the raw material it is derived from.
 *
 * Placed between Active and Possible next on purpose: it applies to the chains
 * that work, not to the ones that don't exist yet.
 */
function RecordsBand({ activeCount }: { activeCount: number }) {
  const records = [
    {
      to: '/positions',
      icon: Route,
      title: 'Position history',
      body: 'Every pool, farm, loan and mint you have entered — the ones you are still in and the ones you left, each with its own entry and exit events.',
      lead: true,
    },
    {
      to: '/history',
      icon: ScrollText,
      title: 'Transaction history',
      body: 'The classified ledger underneath all of this. Correct a label here and every page above follows.',
      lead: false,
    },
    {
      to: '/claims',
      icon: Gift,
      title: 'Claims and rewards',
      body: 'What each protocol paid you, when, and what it was worth on the day it landed.',
      lead: false,
    },
  ];

  return (
    <section className="flex flex-col gap-3">
      <SectionHeading
        title="The record"
        note={`Read from history, across all ${activeCount} active chains`}
      />
      <div className="grid gap-3 sm:grid-cols-3">
        {records.map((record, index) => (
          <Link
            key={record.to}
            to={record.to}
            className={cn(
              'animate-tile-in group flex flex-col rounded-xl border p-4 transition-colors',
              record.lead
                ? 'border-gold/40 bg-navy hover:border-gold hover:bg-navy-light'
                : 'border-line bg-navy hover:border-line-bright hover:bg-navy-light'
            )}
            style={{ animationDelay: `${200 + index * 55}ms` }}
          >
            <record.icon
              className={cn('size-4.5', record.lead ? 'text-gold' : 'text-mute')}
              aria-hidden="true"
            />
            <h3 className="mt-3 flex items-center gap-1 text-sm font-semibold text-bone">
              {record.title}
              <ArrowUpRight
                className="size-3.5 text-mute transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
                aria-hidden="true"
              />
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-mute">{record.body}</p>
          </Link>
        ))}
      </div>
    </section>
  );
}

function SectionHeading({ title, note }: { title: string; note: string }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 className="text-sm font-semibold text-bone">{title}</h2>
      <span className="text-xs text-faint">{note}</span>
    </div>
  );
}

/**
 * The "what is DeFi" band. Diagram first, prose second — the shape is the
 * explanation, and the three cards below just name its parts.
 */
function Explainer() {
  return (
    <section
      className="animate-rise overflow-hidden rounded-xl border border-line bg-navy"
      style={{ animationDelay: '60ms' }}
    >
      <div className="grid gap-6 p-5 sm:p-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] lg:items-center">
        <div>
          <h2 className="text-base font-semibold text-bone">
            Everything under this tab does one thing
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-mute">
            An asset leaves your wallet, takes on a job inside a contract, and comes back with
            something extra. Staking, lending and providing liquidity are three versions of that
            single move — and the reason they need their own pages is that once an asset takes a
            job, it stops looking like a balance.
          </p>
          <p className="mt-3 text-sm leading-relaxed text-mute">
            A wallet showing zero can be a wallet with six figures at work. These pages find the
            rest of it.
          </p>
        </div>

        <DefiFlowDiagram className="h-auto w-full" />
      </div>

      <div className="grid gap-px border-t border-line bg-line sm:grid-cols-3">
        {CONCEPTS.map((concept, index) => (
          <div
            key={concept.title}
            className="animate-fade-in bg-navy p-5"
            style={{ animationDelay: `${160 + index * 70}ms` }}
          >
            <concept.icon className="size-4 text-mute" aria-hidden="true" />
            <h3 className="mt-2.5 text-sm font-semibold text-bone">{concept.title}</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-mute">{concept.body}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

/**
 * Active cards are links; planned cards are visibly inert.
 *
 * A disabled-looking card that navigates is worse than either, so the two are
 * different elements rather than one element with a flag — the planned card has
 * no hover affordance at all.
 */
function ProjectCard({ project, index }: { project: DefiProject; index: number }) {
  const isActive = project.status === 'active';

  const body = (
    <>
      <div className="flex items-start justify-between gap-3">
        <span
          className="flex size-9 shrink-0 items-center justify-center rounded-lg border transition-colors"
          style={{
            borderColor: isActive ? project.tone : 'var(--color-line)',
            backgroundColor: isActive ? `color-mix(in srgb, ${project.tone} 14%, transparent)` : 'transparent',
            color: isActive ? project.tone : 'var(--color-faint)',
          }}
        >
          <project.icon className="size-4.5" aria-hidden="true" />
        </span>
        <StatusChip status={project.status} tone={project.tone} />
      </div>

      <div className="mt-3.5">
        <h3
          className={cn(
            'flex items-center gap-1 text-sm font-semibold',
            isActive ? 'text-bone' : 'text-bone-dim'
          )}
        >
          {project.name}
          {isActive && (
            <ArrowUpRight
              className="size-3.5 text-mute transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
              aria-hidden="true"
            />
          )}
        </h3>
        <p className="text-xs text-faint">{project.network}</p>
      </div>

      <p
        className={cn(
          'mt-2.5 flex-1 text-xs leading-relaxed',
          isActive ? 'text-mute' : 'text-faint'
        )}
      >
        {project.blurb}
      </p>

      <ul className="mt-3.5 flex flex-wrap gap-1.5">
        {project.protocols.map((protocol) => (
          <li
            key={protocol}
            className={cn(
              'rounded-pill border px-2 py-0.5 text-[11px]',
              isActive ? 'border-line-bright text-bone-dim' : 'border-line text-faint'
            )}
          >
            {protocol}
          </li>
        ))}
      </ul>
    </>
  );

  const shared = 'animate-tile-in flex flex-col rounded-xl border p-4';
  const style = { animationDelay: `${240 + index * 55}ms` };

  if (isActive && project.to) {
    return (
      <Link
        to={project.to}
        style={style}
        className={cn(
          shared,
          'group border-line-bright bg-navy transition-all hover:-translate-y-0.5 hover:border-gold/50 hover:bg-navy-light',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold'
        )}
      >
        {body}
      </Link>
    );
  }

  return (
    <div
      style={style}
      className={cn(shared, 'border-dashed border-line bg-navy/50')}
      aria-disabled="true"
    >
      {body}
    </div>
  );
}

function StatusChip({ status, tone }: { status: ProjectStatus; tone: string }) {
  if (status === 'active') {
    return (
      <span
        className="inline-flex items-center gap-1.5 rounded-pill border px-2 py-0.5 text-[11px] font-medium"
        style={{
          borderColor: `color-mix(in srgb, ${tone} 45%, transparent)`,
          color: tone,
        }}
      >
        <span
          className="animate-breathe size-1.5 rounded-full"
          style={{ backgroundColor: tone }}
          aria-hidden="true"
        />
        Active
      </span>
    );
  }

  return (
    <span className="rounded-pill border border-line px-2 py-0.5 text-[11px] text-faint">
      Not built yet
    </span>
  );
}
