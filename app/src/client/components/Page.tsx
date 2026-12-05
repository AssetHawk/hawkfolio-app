/**
 * App shell for Hawkfolio. See DESIGN.md — navy surfaces, one gold accent,
 * hairline borders. Every page renders inside this.
 */

import React, { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useSession } from 'modelence/client';
import { Menu, X } from 'lucide-react';
import HashScroll from '@/client/components/HashScroll';
import { MilestoneMark } from '@/client/components/MilestoneMark';
import { ArrivalFlourish } from '@/client/components/portfolio/ArrivalFlourish';
import { CompositionEventProvider } from '@/client/components/portfolio/CompositionEventProvider';
import LoadingSpinner from '@/client/components/LoadingSpinner';
import RippleBackground from '@/client/components/RippleBackground';
import { Seo, type SeoProps } from '@/client/components/Seo';
import { cn } from '@/client/lib/utils';

interface PageProps {
  children?: React.ReactNode;
  isLoading?: boolean;
  className?: string;
  /** Per-page <head> overrides (title, description, OG image, etc). */
  seo?: SeoProps;
}

/** Nav entries with `soon: true` are intentionally inert placeholders. */
const NAV = [
  { label: 'Overview', to: '/', soon: false },
  /** Named for the heading on the page itself. The URL stays `/timeline` so
   * existing bookmarks keep working. */
  { label: 'Flight path', to: '/timeline', soon: false },
  { label: 'Allocation', to: '/allocation', soon: false },
  { label: 'Gallery', to: '/gallery', soon: false },
  { label: 'Wallets', to: '/wallets', soon: false },
  /*
   * Exchanges is hidden from navigation at the user's request — connecting one
   * (Coinbase ECDSA keys, Uphold OAuth) proved too fiddly to be worth carrying
   * as a visible promise. This is a *temporary* hide, not a removal: the route,
   * the OAuth callback, the adapters and the stored-secret handling are all
   * untouched, and `/exchanges` still answers for anyone holding the URL.
   * Restore by uncommenting here and in `NAV_GROUPS` below, and by putting the
   * "Exchange accounts" card back on the landing page.
   */
  // { label: 'Exchanges', to: '/exchanges', soon: false },
  /**
   * "DeFi" rather than "Flare": the tab is the category, and Flare is one
   * project inside it at `/defi/flare`. Naming the tab after its only current
   * occupant would have to be renamed the moment a second chain lands.
   */
  { label: 'DeFi', to: '/defi', soon: false },
  /**
   * Last, and deliberately after DeFi: every other tab answers "what do I hold
   * now", and this one answers "what happened". It is the entry point for the
   * tax-prep views — claims, cost basis, exports — that read the same rows.
   */
  { label: 'History', to: '/history', soon: false },
  /**
   * After History because it is a narrower cut of the same rows — the income
   * ones — and reading it without knowing the ledger exists would make its
   * gaps ("no amount on chain") look inexplicable rather than traceable.
   */
  { label: 'Claims', to: '/claims', soon: false },
  /**
   * Last of the three ledger views because it depends on both: a lot is what a
   * transaction and its value at the time add up to, and its gaps are only
   * legible once you know where the rows and the prices come from.
   */
  { label: 'Basis', to: '/basis', soon: false },
];

/**
 * The drawer's navigation, which is a superset of `NAV` above.
 *
 * The horizontal tab row is width-limited — ten tabs already need more room than
 * the container has — so three destinations (`/positions`, `/pnl`, `/export`)
 * have only ever been reachable from links inside other pages. A vertical drawer
 * has no such limit, so it lists every page there is. That is the honest fix for
 * a phone: hiding a crowded row and offering nothing in its place, which is what
 * this shell did until now, left a signed-in phone user with no navigation at all.
 *
 * Grouped rather than flat because eleven flat links is a list, not a menu. The
 * groups are the app's actual shape: what you hold, where it comes from, where it
 * is put to work, and what happened.
 */
const NAV_GROUPS: {
  title: string;
  items: { label: string; to: string; note?: string }[];
}[] = [
  {
    title: 'Portfolio',
    items: [
      { label: 'Overview', to: '/' },
      { label: 'Flight path', to: '/timeline' },
      { label: 'Allocation', to: '/allocation' },
      { label: 'Gallery', to: '/gallery', note: 'NFTs' },
    ],
  },
  {
    title: 'Sources',
    items: [
      { label: 'Wallets', to: '/wallets' },
      // Hidden alongside the tab above — see the note in `NAV`.
      // { label: 'Exchanges', to: '/exchanges' },
    ],
  },
  {
    title: 'DeFi',
    items: [
      { label: 'DeFi projects', to: '/defi' },
      { label: 'Position history', to: '/positions', note: 'Open and closed' },
    ],
  },
  {
    title: 'Records',
    items: [
      { label: 'History', to: '/history' },
      { label: 'Claims', to: '/claims' },
      { label: 'Cost basis', to: '/basis' },
      { label: 'Gains and income', to: '/pnl' },
      { label: 'Export', to: '/export' },
    ],
  },
];

/**
 * Highlighted when you are on the entry's page *or* anywhere beneath it, so the
 * DeFi tab stays lit on `/defi/flare`. `/` is exact-matched — every path is
 * beneath it, and prefix-matching would leave "Overview" permanently active.
 */
function isCurrent(pathname: string, to: string) {
  if (to === '/') return pathname === '/';
  return pathname === to || pathname.startsWith(`${to}/`);
}

/**
 * Which section of the app a path belongs to, for the shell background's tint.
 *
 * Derived from `NAV_GROUPS` rather than from a second list of prefixes, so a
 * page can never drift into a different family in the background than the one
 * it sits under in the menu. Reuses `isCurrent`, which means nested routes
 * inherit their parent's family — `/defi/flare` is DeFi.
 *
 * `undefined` for anything outside the groups (login, settings, legal). Those
 * get the default tint, which is correct: they are not part of the portfolio,
 * so claiming a section for them would be a small lie.
 */
function familyFor(pathname: string): string | undefined {
  const group = NAV_GROUPS.find((candidate) =>
    candidate.items.some((item) => isCurrent(pathname, item.to)),
  );
  return group?.title.toLowerCase();
}

/**
 * The mark sits bare (no chip or tile) at the kit's 24px minimum, with the
 * wordmark lowercase at 700 and -0.02em — the kit's wordmark spec verbatim.
 */
function Wordmark() {
  return (
    <Link
      to="/"
      className="group flex items-center gap-2.5 transition-opacity hover:opacity-85"
      aria-label="Hawkfolio home"
    >
      <MilestoneMark className="size-6 shrink-0 text-gold transition-colors group-hover:text-gold-glow" />
      <span className="font-display text-[18px] font-bold tracking-[-0.02em] text-bone">
        hawkfolio
      </span>
    </Link>
  );
}

/**
 * Who you're signed in as, and the way out.
 *
 * Shown only when there's a session — on the landing page the same slot offers
 * the way in instead. Displaying the account identity is not decoration here:
 * an app that isolates data per user has to make it obvious *whose* data is on
 * screen, or the isolation is unverifiable from the outside.
 */
function AccountMenu() {
  const { user } = useSession();

  if (!user) {
    return (
      <div className="flex items-center gap-1">
        <Link
          to="/login"
          className="rounded-md px-2.5 py-1.5 text-sm text-mute transition-colors hover:bg-navy-light hover:text-bone"
        >
          Sign in
        </Link>
        <Link
          to="/signup"
          className="rounded-md bg-gold px-3 py-1.5 text-sm font-semibold text-navy-deep transition-colors hover:bg-gold-glow"
        >
          Create account
        </Link>
      </div>
    );
  }

  /*
   * Signed in, wide screens only. Below `lg` this whole block is replaced by the
   * drawer, which carries the same two destinations in its footer — duplicating
   * them in a cramped header is how the tab row ran out of width in the first
   * place.
   */
  return (
    <div className="hidden items-center gap-3 lg:flex">
      {/*
        The identity doubles as the way into account settings — the convention
        everywhere, and it keeps "Account" out of the workspace nav, which is
        for views of the portfolio rather than for administering it.
      */}
      <Link
        to="/account"
        className="max-w-[170px] truncate rounded-md px-2 py-1 text-xs text-faint transition-colors hover:bg-navy-light hover:text-mute"
        title={`${user.handle} — account settings`}
      >
        {user.handle}
      </Link>
      <Link
        to="/logout"
        className="shrink-0 rounded-md border border-line px-2.5 py-1.5 text-xs text-mute transition-colors hover:border-line-bright hover:text-bone"
      >
        Sign out
      </Link>
    </div>
  );
}

/**
 * The navigation on anything narrower than a desktop.
 *
 * A panel rather than a dropdown menu: there are fifteen destinations once the
 * account links are counted, and they need headings and breathing room to be
 * scannable with a thumb. Full height and right-aligned, because the button that
 * opens it is in the top right and a panel that appears somewhere other than
 * under your finger is disorienting.
 *
 * Closes on backdrop tap, on Escape, and on navigation. The last one matters most
 * — a drawer that stays open over the page you just asked for reads as a broken
 * tap.
 */
function NavDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { pathname } = useLocation();
  const { user } = useSession();

  /* Escape closes it. Bound only while open, so it never competes with dialogs. */
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  /*
   * Freeze the page behind the drawer. Without this, a scroll gesture that starts
   * on the panel and runs past its end scrolls the page underneath instead, which
   * on a phone feels like the menu slipped out from under your thumb.
   */
  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 lg:hidden">
      <button
        type="button"
        aria-label="Close menu"
        onClick={onClose}
        className="animate-fade-in absolute inset-0 bg-navy-deep/80 backdrop-blur-sm"
      />

      <nav
        aria-label="Main"
        className="animate-slide-in-right absolute inset-y-0 right-0 flex w-[86%] max-w-sm flex-col border-l border-line bg-navy shadow-2xl"
      >
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-line px-4">
          <span className="text-sm font-semibold text-bone">Menu</span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close menu"
            className="rounded-md p-1.5 text-mute transition-colors hover:bg-navy-light hover:text-bone"
          >
            <X className="size-5" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain px-3 py-3">
          {NAV_GROUPS.map((group, groupIndex) => (
            <section
              key={group.title}
              className="animate-fade-in mb-4 last:mb-0"
              style={{ animationDelay: `${groupIndex * 45}ms` }}
            >
              <h2 className="px-2 pb-1.5 text-[11px] font-semibold tracking-wide text-faint">
                {group.title}
              </h2>
              <ul className="flex flex-col gap-0.5">
                {group.items.map((item) => {
                  const current = isCurrent(pathname, item.to);
                  return (
                    <li key={item.to}>
                      <Link
                        to={item.to}
                        onClick={onClose}
                        aria-current={current ? 'page' : undefined}
                        className={cn(
                          'flex items-baseline justify-between gap-2 rounded-md px-2.5 py-2.5 text-[15px] transition-colors',
                          current
                            ? 'bg-navy-lift font-semibold text-bone'
                            : 'text-bone-dim active:bg-navy-light',
                        )}
                      >
                        <span className="flex items-center gap-2">
                          {/* A bar, not a colour swap: it survives at a glance. */}
                          <span
                            className={cn(
                              'h-4 w-0.5 rounded-full',
                              current ? 'bg-gold' : 'bg-transparent',
                            )}
                            aria-hidden="true"
                          />
                          {item.label}
                        </span>
                        {item.note && (
                          <span className="shrink-0 text-[11px] text-faint">{item.note}</span>
                        )}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>

        {user && (
          <div className="shrink-0 border-t border-line px-3 py-3">
            <Link
              to="/account"
              onClick={onClose}
              className="block truncate rounded-md px-2.5 py-2 text-sm text-bone-dim transition-colors active:bg-navy-light"
            >
              Account
              <span className="mt-0.5 block truncate text-[11px] text-faint">{user.handle}</span>
            </Link>
            <Link
              to="/logout"
              onClick={onClose}
              className="mt-1 block rounded-md border border-line px-2.5 py-2 text-center text-sm text-mute transition-colors active:bg-navy-light"
            >
              Sign out
            </Link>
          </div>
        )}
      </nav>
    </div>
  );
}

function Header() {
  const { pathname } = useLocation();
  const { user } = useSession();
  const [menuOpen, setMenuOpen] = useState(false);

  /*
   * Shut the drawer whenever the route changes, including on a browser back
   * gesture — which is not a tap on any of the links above, so `onClick` alone
   * would leave the panel covering the page the user just went back to.
   */
  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);

  /*
   * The drawer is returned as a *sibling* of the header, not nested inside it.
   * The header sets `backdrop-blur`, and a backdrop-filter makes an element the
   * containing block for its fixed-position descendants — so a drawer inside it
   * would be pinned to the 56px-tall header rather than to the viewport.
   */
  return (
    <>
      <header className="sticky top-0 z-40 border-b border-line bg-navy-deep/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 w-full max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-5">
            <Wordmark />
            {/*
            Nav is for the workspace, so it only exists once there is one.

            `lg` rather than `sm`: ten tabs, the wordmark and the account block
            need roughly 1,170px of the container's 1,104px, so at tablet widths
            this row silently overflowed and pushed the account links off screen.
            Below `lg` the drawer takes over, and it holds more than this row can.
          */}
            {user && (
              <nav className="hidden items-center gap-0.5 lg:flex">
                {NAV.map((item) =>
                  item.soon ? (
                    <span
                      key={item.label}
                      aria-disabled="true"
                      title="Not built yet"
                      className="cursor-not-allowed rounded-md px-2 py-1.5 text-sm text-faint"
                    >
                      {item.label}
                      <span className="ml-1.5 text-[11px] text-faint">soon</span>
                    </span>
                  ) : (
                    <Link
                      key={item.label}
                      to={item.to}
                      aria-current={isCurrent(pathname, item.to) ? 'page' : undefined}
                      className={cn(
                        'shrink-0 rounded-md px-2 py-1.5 text-sm transition-colors',
                        isCurrent(pathname, item.to)
                          ? 'bg-navy-light text-bone'
                          : 'text-mute hover:bg-navy-light hover:text-bone',
                      )}
                    >
                      {item.label}
                    </Link>
                  ),
                )}
              </nav>
            )}
          </div>

          {/*
          Sentence case, no letter-spaced caps: the brand kit bans ALL CAPS
          outright, so hierarchy here leans on size and colour.
        */}
          <AccountMenu />

          {/*
          The way in on narrow screens. Only for signed-in users: a guest's
          header already shows both of its destinations as buttons, so a
          hamburger there would open a panel to repeat them.
        */}
          {user && (
            <button
              type="button"
              onClick={() => setMenuOpen(true)}
              aria-label="Open menu"
              aria-expanded={menuOpen}
              className="-mr-1 shrink-0 rounded-md p-2 text-mute transition-colors hover:bg-navy-light hover:text-bone lg:hidden"
            >
              <Menu className="size-5" aria-hidden="true" />
            </button>
          )}
        </div>
      </header>

      <NavDrawer open={menuOpen} onClose={() => setMenuOpen(false)} />
    </>
  );
}

export default function Page({ children, className, isLoading = false, seo }: PageProps) {
  const { pathname } = useLocation();

  return (
    /* The provider wraps the shell so that both the flourish here and the chip on
       the dashboard read one event from one place. See CompositionEventProvider. */
    <CompositionEventProvider>
      <div
        /* Read by CSS only, to crossfade the ground's tint between sections.
           Not aria-anything: the section you are in is already stated by the
           nav's active entry and the page heading, and a decorative attribute
           that duplicated it would just be read out twice. */
        data-family={familyFor(pathname)}
        className="shell-bg flex min-h-screen max-w-full flex-col overflow-x-hidden"
      >
        <Seo {...seo} />
        {/* Inside the shell rather than at the document root, so its negative
            z-index resolves against `.shell-bg`'s isolation and lands in the
            same layer as the two background pseudo-elements.
          *
            One instance, here, for the whole app. It does remount on
            navigation — each route renders its own `<Page>` — which costs a
            listener swap and drops any ripples in flight. That is the right
            trade for keeping the layer inside the shell: hoisting it to the
            router root to survive navigation would put it outside
            `.shell-bg`'s stacking context, and the negative z-index would then
            hide it behind the page background entirely. */}
        <RippleBackground />
        {/* Deep links from the overview name a section on a chain page; that
            section renders only after its chain answers, so the scroll has to
            wait for it. See HashScroll. */}
        <HashScroll />
        <ArrivalFlourish />
        <Header />
        <main
          className={cn(
            'mx-auto flex w-full max-w-6xl flex-1 flex-col px-4 py-6 sm:px-6 sm:py-8',
            className,
          )}
        >
          {isLoading ? (
            <div className="flex h-full w-full flex-1 items-center justify-center">
              <LoadingSpinner />
            </div>
          ) : (
            children
          )}
        </main>
        <footer className="border-t border-line px-4 py-4 sm:px-6">
          <div className="mx-auto flex w-full max-w-6xl items-center justify-between text-xs text-faint">
            <span>hawkfolio — your view from above</span>
            <div className="flex items-center gap-4">
              <Link to="/privacy" className="transition-colors hover:text-mute">
                Privacy
              </Link>
              <Link to="/terms" className="transition-colors hover:text-mute">
                Terms
              </Link>
            </div>
          </div>
        </footer>
      </div>
    </CompositionEventProvider>
  );
}
