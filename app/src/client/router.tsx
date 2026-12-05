import { lazy } from 'react';
import {
  createBrowserRouter,
  Navigate,
  Outlet,
  RouteObject,
  useLocation,
  useSearchParams,
} from 'react-router-dom';
import { useSession } from 'modelence/client';
import { TwoFactorGate } from './components/auth/TwoFactorGate';
import { RouteError } from './components/ErrorScreen';
import { safeRedirect } from './lib/safeRedirect';

// For guest-only routes (login, signup) - redirects to home if already logged in
function GuestRoute() {
  const { user } = useSession();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const redirect = safeRedirect(searchParams.get('_redirect'));

  if (user) {
    return <Navigate to={redirect} state={{ from: location }} replace />;
  }

  return <Outlet />;
}

// For protected routes - redirects to login if not authenticated
function PrivateRoute() {
  const { user } = useSession();
  const location = useLocation();

  if (!user) {
    const fullPath = location.pathname + location.search;
    return (
      <Navigate
        to={`/login?_redirect=${encodeURIComponent(fullPath)}`}
        state={{ from: location }}
        replace
      />
    );
  }

  /*
   * The second factor is checked here rather than per page, so it applies to
   * every private route including ones that do not exist yet — the same reason
   * the server checks it inside `requireOwner` instead of inside each handler.
   */
  return (
    <TwoFactorGate>
      <Outlet />
    </TwoFactorGate>
  );
}

const HomePage = lazy(() => import('./pages/HomePage'));
const LandingPage = lazy(() => import('./pages/LandingPage'));

/**
 * `/` serves two audiences: the marketing page to a visitor, the dashboard to a
 * customer. Kept as one route rather than a redirect so the signed-in URL stays
 * clean and the nav's "Overview" link means the same thing everywhere.
 *
 * This is presentation only. The dashboard renders nothing until
 * `portfolio.getPortfolio` answers, and that query rejects an anonymous caller
 * server-side — the check here is for the visitor's benefit, not the guard.
 */
function HomeRoute() {
  const { user } = useSession();
  // `/` is a public route, so it sits outside `PrivateRoute` and needs its own
  // gate — otherwise the dashboard would be the one page 2FA did not cover.
  return user ? (
    <TwoFactorGate>
      <HomePage />
    </TwoFactorGate>
  ) : (
    <LandingPage />
  );
}

// Public routes (no auth required)
const publicRoutes: RouteObject[] = [
  {
    path: '/',
    Component: HomeRoute,
  },
  {
    path: '/terms',
    Component: lazy(() => import('./pages/TermsPage')),
  },
  /**
   * Public, and deliberately reachable while signed out.
   *
   * Someone deciding whether to hand over their wallet addresses has to be able
   * to read what happens to them before they have an account, and a deleted
   * user has to be able to re-read what they agreed to after they no longer
   * have one.
   */
  {
    path: '/privacy',
    Component: lazy(() => import('./pages/PrivacyPolicyPage')),
  },
  {
    path: '/logout',
    Component: lazy(() => import('./pages/LogoutPage')),
  },
  /**
   * Password recovery is **public, not guest-only** — and that distinction was a
   * real bug for several slices.
   *
   * These two sat under `GuestRoute`, which bounces anyone with a session to the
   * dashboard. The effect: a signed-in user who clicked "Forgot your password?"
   * landed silently on `/` , and — worse — clicking the link in the reset *email*
   * from the browser they were already logged into threw the token away without
   * a word. That is the normal case, not an edge case: people reset their
   * password on the machine they use the app on.
   *
   * There is no authenticated `changePassword` in the framework (see
   * `modelence/client`), so this flow is the *only* way anyone changes a
   * password. Gating it on being signed out made it unreachable for exactly the
   * people most likely to want it.
   *
   * Nothing is loosened by opening it up. `/forgot-password` answers the same
   * "if an account exists" message to everyone and is rate limited server-side,
   * and `/reset-password` acts on the httpOnly cookie minted from the emailed
   * token — never on the session — so being logged in as someone else cannot
   * redirect the reset at your own account.
   */
  {
    path: '/forgot-password',
    Component: lazy(() => import('./pages/ForgotPasswordPage')),
  },
  {
    path: '/reset-password',
    Component: lazy(() => import('./pages/ResetPasswordPage')),
  },
  {
    path: '*',
    Component: lazy(() => import('./pages/NotFoundPage')),
  },
];

// Guest routes (redirect to home if already logged in)
const guestRoutes: RouteObject[] = [
  {
    path: '/login',
    Component: lazy(() => import('./pages/LoginPage')),
  },
  {
    path: '/signup',
    Component: lazy(() => import('./pages/SignupPage')),
  },
];

/**
 * Private routes (redirect to login if not authenticated).
 *
 * Every page that renders portfolio data lives here. This is the convenience
 * layer — it sends a signed-out visitor to the login form instead of showing
 * them an empty dashboard full of errors. The actual enforcement is server-side
 * in `requireOwner`, since anything decided in the browser can be bypassed.
 */
const privateRoutes: RouteObject[] = [
  /**
   * One asset, every place it is held.
   *
   * `:key` is an asset identity (`crypto-flr`), not a holding id — the whole
   * point of the page is that an asset is usually several holdings. It is
   * derived rather than stored, so a link keeps working across a resync that
   * replaces the underlying rows.
   */
  {
    path: '/asset/:key',
    Component: lazy(() => import('./pages/AssetPage')),
  },
  {
    path: '/timeline',
    Component: lazy(() => import('./pages/TimelinePage')),
  },
  {
    path: '/allocation',
    Component: lazy(() => import('./pages/AllocationPage')),
  },
  {
    path: '/gallery',
    Component: lazy(() => import('./pages/GalleryPage')),
  },
  /**
   * One wallet-discovered collection, piece by piece.
   *
   * `:collectionId` is the `walletNftCollections` row id rather than an
   * issuer/taxon pair: the id is scoped to the owner, so the page can't be used
   * to enumerate what other people hold, and it keeps the URL out of the
   * business of encoding two chains' different notions of collection identity.
   */
  {
    path: '/gallery/:collectionId',
    Component: lazy(() => import('./pages/NftCollectionPage')),
  },
  {
    path: '/wallets',
    Component: lazy(() => import('./pages/WalletsPage')),
  },
  /**
   * Exchanges are a sibling of wallets, not a tab inside them: a wallet is a
   * public address and an exchange connection is a stored secret, so they carry
   * different warnings and different failure states.
   */
  {
    path: '/exchanges',
    Component: lazy(() => import('./pages/ExchangesPage')),
  },
  /**
   * The OAuth return leg. Private on purpose: the authorization code has to be
   * redeemed inside the session that started the flow, so a signed-out visitor
   * landing here should be sent to log in and not have the code consumed. The
   * `:exchange` segment is decoration — the signed `state` says which exchange
   * this is, and only the server's copy of it is trusted.
   */
  {
    path: '/exchanges/callback/:exchange',
    Component: lazy(() => import('./pages/ExchangeOAuthCallbackPage')),
  },
  /**
   * DeFi is organised by venue, not by asset — unlike everything above it.
   *
   * The directory at `/defi` and the per-chain views beneath it are separate
   * routes rather than one page with a selector, because each chain's reader is
   * its own bundle of contract calls: keeping them behind distinct lazy routes
   * means opening the directory doesn't pull in Flare's ABIs.
   */
  {
    path: '/defi',
    Component: lazy(() => import('./pages/DefiPage')),
  },
  /**
   * Flare splits one balance across wrapping, delegation, validator bonding,
   * liquid staking and collateral pools, and none of that survives being
   * flattened into the generic holdings table — so it gets its own view rather
   * than distorting the shared one.
   */
  {
    path: '/defi/flare',
    Component: lazy(() => import('./pages/FlarePage')),
  },
  /**
   * XPR is the only chain here where a DeFi position can be a *negative* number:
   * Proton Loan lets you borrow against your deposits. That makes the page a
   * risk view as much as a balance view — hence its own route rather than a
   * section bolted onto the wallet reader.
   */
  {
    path: '/defi/xpr',
    Component: lazy(() => import('./pages/XprPage')),
  },
  /**
   * XRPL is the odd one out: its AMM is part of the ledger rather than a
   * contract on it, so a pool position is a trust line and needs no protocol
   * registry at all. Separate route for the same bundling reason as the others.
   */
  {
    path: '/defi/xrp',
    Component: lazy(() => import('./pages/XrpPage')),
  },
  /**
   * Ethereum is the only one of the four whose central figure is a *distance*
   * rather than a balance: Aave's health factor says how far a position is from
   * being liquidated by a stranger. That earns its own route for the same
   * bundling reason as the others, and its own page because the wording around
   * that number is load-bearing in a way no balance is.
   */
  {
    path: '/defi/ethereum',
    Component: lazy(() => import('./pages/EthereumPage')),
  },
  /**
   * The page lived at `/flare` for several slices before DeFi grew a directory
   * above it. Bookmarks still have to land somewhere useful, so the old path
   * stays as a redirect rather than becoming a 404.
   */
  {
    path: '/flare',
    element: <Navigate to="/defi/flare" replace />,
  },
  /**
   * The transaction ledger — the base every tax-prep view is derived from.
   *
   * Sits at the top level rather than under `/defi` because history is not a
   * venue: it covers plain transfers and wallet-to-wallet moves as much as
   * protocol activity, and the claims, cost-basis and export views that come
   * next all read the same rows.
   */
  {
    path: '/history',
    Component: lazy(() => import('./pages/HistoryPage')),
  },
  /**
   * Rewards and claims — the income slice of the same ledger.
   *
   * A sibling of `/history` rather than a child, because it is a destination
   * in its own right: at tax time it is the page someone opens first, and the
   * full transaction list is where they go to correct what they find here.
   */
  {
    path: '/claims',
    Component: lazy(() => import('./pages/ClaimsPage')),
  },
  /**
   * Cost basis and lots — the same ledger replayed forwards.
   *
   * Also a sibling: it is derived from `/history` and `/claims` but it is where
   * the export and the gain figures come from, so it stands on its own rather
   * than hiding as a tab inside either.
   */
  {
    path: '/basis',
    Component: lazy(() => import('./pages/BasisPage')),
  },
  /**
   * Gains and income — the totals the other three pages add up to.
   *
   * Off the nav for the same reason as `/export`: the row is full. Reached from
   * `/basis`, which is the page whose method choice decides every realised figure
   * here — arriving without having seen that choice would make the headline look
   * like the only answer rather than one of three.
   */
  {
    path: '/pnl',
    Component: lazy(() => import('./pages/PnlPage')),
  },
  /**
   * DeFi positions, open and closed.
   *
   * Also off the nav row, which is full. Reached from `/defi` — the question this
   * page answers ("what am I actually still in, and what happened to the pools I
   * left?") is a DeFi question, not a tax one, even though the same events feed it.
   */
  {
    path: '/positions',
    Component: lazy(() => import('./pages/PositionsPage')),
  },
  /**
   * The way out of the app.
   *
   * Reached from the three ledger pages rather than from the top nav: the nav
   * row is already at the width of its container, and an export only makes sense
   * once you have seen what is being exported — the pages that link here are the
   * ones where a user finds out whether the data is right.
   */
  {
    path: '/export',
    Component: lazy(() => import('./pages/ExportPage')),
  },
  {
    path: '/account',
    Component: lazy(() => import('./pages/AccountPage')),
  },
];

/**
 * Gives every route — including ones added later — a failure state.
 *
 * Applied here rather than written onto each route by hand for one reason: a
 * route someone forgets to annotate is exactly the route that white-screens, and
 * there is no way to notice the omission short of triggering the bug. Doing it
 * structurally means the guarantee holds for routes that do not exist yet.
 *
 * Every level gets one, not just the leaves. React Router walks up to the
 * nearest `errorElement`, so annotating only leaves would leave a throw inside
 * `PrivateRoute` or `TwoFactorGate` — the wrappers, i.e. the code every single
 * signed-in page depends on — with nowhere to land.
 */
function withErrorBoundary(routes: RouteObject[]): RouteObject[] {
  return routes.map(
    (route) =>
      ({
        ...route,
        errorElement: <RouteError />,
        ...(route.children ? { children: withErrorBoundary(route.children) } : {}),
      }) as RouteObject,
  );
}

export const router = createBrowserRouter(
  withErrorBoundary([
    ...publicRoutes,
    {
      Component: GuestRoute,
      children: guestRoutes,
    },
    {
      Component: PrivateRoute,
      children: privateRoutes,
    },
  ]),
);
