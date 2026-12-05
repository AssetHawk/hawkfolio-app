import { startApp } from 'modelence/server';
import { time } from 'modelence';
import portfolioModule from '@/server/portfolio';
import { removeOutageHistoryPoints } from '@/server/migrations/history';
import {
  removePasswordResetProbeAccount,
  removeSecurityProbeAccounts,
  scopeDataToUsers,
} from '@/server/migrations/multiTenancy';
import { checkPassword } from '@/shared/passwordPolicy';

/**
 * Boot diagnostics. This fixes nothing — it makes a failed start say why.
 *
 * Verified in `modelence/dist/chunk-OFRRQZVE.js`: the framework registers its
 * own `unhandledRejection` and `uncaughtException` handlers immediately before
 * `listen()`. Anything that throws earlier — config sync, store index
 * creation, a migration handler — exits the process with no framework logging
 * at all. That is exactly the shape of a rollout that reports "may be failing
 * to start" with an empty log, which is where a failed publish left us with
 * nothing to work from.
 *
 * So: log the phase, and log the reason for any pre-`listen` death, with a
 * prefix that is greppable in the platform's build log. Then exit non-zero, so
 * the behaviour is unchanged from Node's default — a handler that logged and
 * returned would turn a crash into a hang, which reads the same to the
 * platform but is harder to diagnose.
 *
 * These handlers are removed the moment `startApp` resolves, so they cannot
 * change how a *running* app behaves: once the framework's own handlers are in
 * place, a background rejection is theirs to swallow, and this file has no
 * business turning one into an exit.
 *
 * Not covered, and worth knowing: a throw while *importing* the module graph
 * happens before this file's body runs, so nothing here can catch it. Making
 * the imports dynamic to close that gap would cost more clarity than it buys.
 */
console.log('[boot] app.ts loaded, calling startApp');

function reportStartupDeath(signal: string) {
  return (reason: unknown) => {
    console.error(`[boot] died during startup via ${signal}:`, reason);
    process.exit(1);
  };
}

const onStartupRejection = reportStartupDeath('unhandledRejection');
const onStartupException = reportStartupDeath('uncaughtException');
process.on('unhandledRejection', onStartupRejection);
process.on('uncaughtException', onStartupException);

startApp({
  modules: [portfolioModule],

  security: {
    frameAncestors: [
      'https://modelence.com',
      'https://*.modelence.com',
      'http://localhost:*',
      'https://*.exp.direct',
    ],
  },

  email: {
    passwordReset: {
      /**
       * Where `/api/_internal/auth/reset-password` sends the browser after it
       * validates the emailed token and stores it in an httpOnly cookie.
       *
       * Without this the default is `/`, which for a signed-out visitor is the
       * marketing page — the reset would appear to do nothing. The token never
       * touches the URL, so this page has no query string to protect.
       */
      redirectUrl: '/reset-password',
    },
  },

  auth: {
    /**
     * The password policy. The framework enforces a floor of 8 characters,
     * which admits every entry in a standard wordlist; `checkPassword` raises
     * it and rejects the strings that defeat a length rule.
     *
     * Shared with the signup form so both sides agree — the form checks first
     * for a fast, inline message, but this is the control. Throwing here
     * surfaces the message to the client verbatim.
     */
    validateSignup: ({ email, password }) => {
      const rejection = checkPassword(password, email);
      if (rejection) throw new Error(rejection);
    },

    /**
     * Login throttling, tightened from the framework's defaults.
     *
     * Verified rather than assumed: `loginWithPassword` in
     * `modelence/dist` consumes `{ bucket: 'signin', type: 'ip' }` before it
     * touches the password hash, and the shipped defaults are 50 per 15
     * minutes and 500 per day per IP. That is real protection, but 200 guesses
     * an hour from a single address is loose for an app holding portfolio data,
     * and there is no burst window at all — the default permits 50 attempts in
     * one second.
     *
     * So: a 1-minute burst cap is added, and both default windows are lowered.
     * The numbers are still far above what a person mistyping a password
     * reaches, including several people behind one office NAT.
     *
     * Two limits of this design are worth stating rather than papering over:
     *
     *  - It is keyed by **IP only**. The framework has no per-email or
     *    per-account signin bucket, and no `onBeforeLogin` hook to add one from
     *    here, so a distributed attack against one account is not slowed by
     *    this. Declaring a `{ type: 'email' }` rule under `signin` would be
     *    accepted by the config and then never consumed, which is worse than
     *    nothing — it would read as a control that does not exist.
     *  - The framework only consumes the bucket when `connectionInfo.ip` is
     *    present. Behind Modelence Cloud it is.
     */
    rateLimits: {
      signin: [
        { type: 'ip', window: time.minutes(1), limit: 10 },
        { type: 'ip', window: time.minutes(15), limit: 25 },
        { type: 'ip', window: time.days(1), limit: 200 },
      ],
    },
  },

  migrations: [
    {
      version: 1,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 2,
      description: 'Scope portfolio data to users and remove the demo account',
      handler: scopeDataToUsers,
    },
    {
      version: 3,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 4,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 5,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 6,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 7,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 8,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 9,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    /**
     * Cleanup for the security review's auth probes. Signing up throwaway
     * accounts was the only way to establish, rather than assume, what the
     * framework enforces — it rejected a 1-character password and refused
     * login until the address was verified. Both facts changed the severity of
     * findings in that review, and neither is documented anywhere we control.
     */
    {
      version: 10,
      description: 'Remove the security-review probe accounts',
      handler: removeSecurityProbeAccounts,
    },
    /**
     * Same handler, re-run. Verifying the new `validateSignup` policy meant
     * firing real signups at the live server, and the last one — a passphrase
     * that the policy correctly accepted — created `sec-probe-3` before the
     * verification email failed. A migration that has already run will not run
     * again, so the cleanup needs a fresh version number rather than an edit.
     */
    {
      version: 11,
      description: 'Remove the probe account left by password-policy testing',
      handler: removeSecurityProbeAccounts,
    },
    {
      version: 12,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 13,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 14,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 15,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 16,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 17,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 18,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 19,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 20,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 21,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 22,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 23,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 24,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 25,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 27,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    /**
     * Deletes daily history points recorded while the crypto feed was down.
     * See `removeOutageHistoryPoints` — a recorded crypto class of exactly $0
     * is an outage artefact, and it draws a crash on the timeline that never
     * happened. `feedOutage` now stops these being written in the first place.
     */
    {
      version: 28,
      description: 'Remove net worth history points corrupted by a price-feed outage',
      handler: removeOutageHistoryPoints,
    },
    /**
     * Cleanup for the password-reset investigation.
     *
     * The flow was proved end to end on a throwaway account rather than by
     * reading the code: token written and hashed at rest, reset email accepted
     * by the provider, `/api/_internal/auth/reset-password` redirecting to
     * `/reset-password` on an absolute site URL, and the httpOnly cookie being
     * parsed on the way back in (a bogus cookie answered "Invalid or expired
     * reset token", a missing one answered "Required" — so the cookie is read,
     * not ignored). None of that is visible from the source.
     */
    {
      version: 29,
      description: 'Remove the password-reset probe account',
      handler: removePasswordResetProbeAccount,
    },
    {
      version: 30,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 31,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 32,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 33,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 34,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 35,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 36,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 37,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 38,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 39,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 40,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 41,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 42,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 43,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 44,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 45,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 46,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    /*
     * 47 is burned. The file watcher restarted between the edit that added the
     * migration entry and the edit that added its import, so it ran once with
     * `probePnl` undefined and recorded itself as failed — and a failed version
     * is never retried. Add the import and the entry in a single edit.
     */
    {
      version: 47,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 48,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 49,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 50,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 51,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 52,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 53,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 54,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 55,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 56,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 57,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 58,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 59,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
    {
      version: 60,
      description: 'Retired: no-op placeholder (kept so migration numbering stays stable)',
      handler: async () => {},
    },
  ],
})
  .then(() => {
    console.log('[boot] startApp resolved — server is up');
    process.off('unhandledRejection', onStartupRejection);
    process.off('uncaughtException', onStartupException);
  })
  .catch((error: unknown) => {
    // The framework does not log this itself: an awaited step that throws
    // before `listen` rejects this promise and nothing else prints it.
    console.error('[boot] startApp rejected:', error);
    process.exit(1);
  });
