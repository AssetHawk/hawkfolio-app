/**
 * Issued tokens on your trust lines — the liquidity screen, as a page section.
 *
 * This section spends most of its space saying no, and that is the point. A
 * visible XRPL address collects tokens it never asked for; a busy account can have
 * hundreds of them, and the honest thing to show is not a list of balances but a list of
 * verdicts with the measurement attached.
 *
 * ## Why refusals are grouped and valued rows are not
 *
 * The tokens worth pricing are few enough to list one per line. The refused ones
 * are not — a hundred and seventy rows of "pool too shallow" is noise, and
 * paginating it would imply the user should be reading it. So the refusals
 * collapse into counts by reason, with the deepest-pool examples shown, since
 * those are the only ones anywhere near the threshold.
 *
 * ## What is counted, stated rather than implied
 *
 * Slice 77 shipped this display-only and led the footnote with "not in your net
 * worth". Slice 80 made the priced rows count, so the footnote now leads with
 * *which* rows — the priced ones, and only as of the last sync. Two figures on
 * this card answer two different questions and must not be collapsed into one:
 * the headline "priceable value" is withheld while any token is unmeasured,
 * while net worth carries whatever was measured. The footnote says so.
 */

import { Coins, Info } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/client/components/ui/Tooltip';
import { formatQuantity } from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import type { XrpTokenHolding, XrpTokenScreen, XrpTokenStatus } from '@/shared/portfolio';

/** How many near-miss refusals to show by name. */
const EXAMPLE_LIMIT = 6;

/**
 * How many priced tokens get a row of their own.
 *
 * A real account clears the guards on twenty-odd tokens, and the tail of that
 * list is worth fractions of an XRP. Those are still counted — the remainder is
 * summed on one line — they just do not each deserve three lines of layout.
 */
const VALUED_ROW_LIMIT = 12;

const STATUS_LABEL: Record<XrpTokenStatus, string> = {
  valued: 'Priced',
  oversized: 'Larger than its pool can absorb',
  thin: 'Pool too shallow to price',
  'no-pool': 'No XRP pool',
  frozen: 'Frozen by its issuer',
  unmeasured: 'Not measured yet',
};

/** The refusal reasons, in the order they are worth reading. */
const REFUSAL_ORDER: XrpTokenStatus[] = ['oversized', 'thin', 'no-pool', 'frozen', 'unmeasured'];

/** A ratio can be 2e-7 XRP per token, which no fixed decimal count survives. */
function formatRatio(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—';
  if (value >= 0.001) return value.toPrecision(4).replace(/0+$/, '').replace(/\.$/, '');
  return value.toExponential(2);
}

function shortIssuer(issuer: string): string {
  return issuer.length > 12 ? `${issuer.slice(0, 5)}…${issuer.slice(-4)}` : issuer;
}

export default function XrpTokensSection({
  tokens,
  delay = 0,
}: {
  tokens: XrpTokenScreen;
  delay?: number;
}) {
  const money = useMoney();
  // An account with no trust lines at all is common and is not worth a card.
  if (tokens.tokenCount === 0 && !tokens.error) return null;

  const valued = tokens.holdings.filter((holding) => holding.status === 'valued');
  const refused = tokens.holdings.filter((holding) => holding.status !== 'valued');
  const examples = refused
    .filter((holding) => holding.poolXrp !== null)
    .slice(0, EXAMPLE_LIMIT);

  return (
    <section
      className="animate-rise flex flex-col gap-5 rounded-xl border border-line bg-navy p-5 sm:p-6"
      style={{ animationDelay: `${delay}ms` }}
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold text-bone">
            <Coins className="size-4 text-mute" aria-hidden="true" />
            Issued tokens on your trust lines
          </h2>
          <p className="mt-1.5 max-w-xl text-sm leading-relaxed text-mute">
            {tokens.tokenCount === 1
              ? 'One issued token sits on a trust line of your accounts.'
              : `${tokens.tokenCount} issued tokens sit on the trust lines of your accounts.`}{' '}
            Each one is checked against its XRP pool, and priced only if that pool could actually
            absorb the position.
          </p>
        </div>

        <div className="text-right">
          <p className="text-xs text-faint">Priceable value</p>
          {tokens.totalXrpEquivalent === null ? (
            <>
              <p className="num mt-1 text-xl font-semibold text-mute">&mdash;</p>
              <p className="mt-1 max-w-[16rem] text-xs leading-relaxed text-faint">
                Withheld while {tokens.unmeasuredCount} token
                {tokens.unmeasuredCount === 1 ? ' is' : 's are'} still unmeasured
              </p>
            </>
          ) : (
            <>
              <p className="num mt-1 text-xl font-semibold text-bone">
                {tokens.totalUsd === null ? '—' : money(tokens.totalUsd)}
              </p>
              <p className="num mt-1 text-xs text-faint">
                {formatQuantity(tokens.totalXrpEquivalent)} XRP-equivalent
              </p>
            </>
          )}
        </div>
      </div>

      {tokens.error && (
        <div className="rounded-lg border border-loss-deep bg-loss/10 px-3.5 py-2.5 text-xs text-loss">
          {tokens.error}
        </div>
      )}

      {valued.length > 0 && (
        <div className="flex flex-col">
          {valued.slice(0, VALUED_ROW_LIMIT).map((holding) => (
            <ValuedRow key={`${holding.currency}.${holding.issuer}`} holding={holding} />
          ))}
          {valued.length > VALUED_ROW_LIMIT && <Remainder rest={valued.slice(VALUED_ROW_LIMIT)} />}
        </div>
      )}

      {refused.length > 0 && <Refusals tokens={tokens} refused={refused} examples={examples} />}

      <div className="flex gap-3 rounded-lg border border-line bg-navy-light px-3.5 py-2.5">
        <Info className="mt-0.5 size-3.5 shrink-0 text-faint" aria-hidden="true" />
        <p className="text-xs leading-relaxed text-mute">
          <span className="font-semibold text-bone-dim">
            {tokens.countedInNetWorth
              ? 'The priced tokens are in your net worth, as of the last sync.'
              : 'Not in your net worth.'}
          </span>{' '}
          {tokens.countedInNetWorth ? (
            <>
              They arrive as one XRP-equivalent line per account, valued at their pools&rsquo; own
              ratios rather than at any listed price. A token that failed either guard adds nothing
              to that line: the balance is real, the dollars are not.
              {tokens.unmeasuredCount > 0 && (
                <>
                  {' '}
                  {tokens.unmeasuredCount === 1
                    ? 'One token has not been measured yet, so it is left out'
                    : `${tokens.unmeasuredCount} tokens have not been measured yet, so they are left out`}{' '}
                  of both figures until a later read reaches them — which is why the total above is
                  withheld while the net-worth line still carries what was measured.
                </>
              )}
            </>
          ) : (
            <>
              These tokens are screened and shown here only. Your wallet still reports them as
              assets it does not value, and nothing on this card is added to any total elsewhere in
              the dashboard.
            </>
          )}
        </p>
      </div>
    </section>
  );
}

function ValuedRow({ holding }: { holding: XrpTokenHolding }) {
  const money = useMoney();
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-line py-3 first:border-t-0 first:pt-0 last:pb-0">
      <div className="min-w-[9rem] flex-1">
        <p className="flex flex-wrap items-baseline gap-2 text-sm font-medium text-bone">
          {holding.symbol}
          <Tooltip>
            <TooltipTrigger
              render={
                <span className="num rounded-pill bg-navy-lift px-2 py-0.5 text-xs font-normal text-bone-dim">
                  {shortIssuer(holding.issuer)}
                </span>
              }
            />
            <TooltipContent>
              Issued by {holding.issuer}. The name is a string the issuer chose, so the issuer is
              the identity.
            </TooltipContent>
          </Tooltip>
        </p>
        <p className="num mt-0.5 text-xs leading-relaxed text-faint">
          {formatQuantity(holding.balance)} at {formatRatio(holding.xrpPerToken ?? 0)} XRP each
          {holding.poolXrp !== null && (
            <span className="ml-2">
              &middot; pool holds {formatQuantity(holding.poolXrp)} XRP
            </span>
          )}
        </p>
      </div>
      <div className="text-right">
        <p className="num text-sm font-semibold text-bone">
          {formatQuantity(holding.xrpEquivalent ?? 0)} XRP
        </p>
        <p className="num mt-0.5 text-xs text-faint">
          {holding.valueUsd === null ? 'unpriced' : money(holding.valueUsd)}
        </p>
      </div>
    </div>
  );
}

/** The priced tail, on one line, so the total still adds up on screen. */
function Remainder({ rest }: { rest: XrpTokenHolding[] }) {
  const money = useMoney();
  const xrp = rest.reduce((total, holding) => total + (holding.xrpEquivalent ?? 0), 0);
  const usd = rest.every((holding) => holding.valueUsd === null)
    ? null
    : rest.reduce((total, holding) => total + (holding.valueUsd ?? 0), 0);

  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-line py-3 last:pb-0">
      <div className="min-w-[9rem] flex-1">
        <p className="text-sm font-medium text-bone-dim">
          {rest.length} smaller priced token{rest.length === 1 ? '' : 's'}
        </p>
        <p className="mt-0.5 text-xs leading-relaxed text-faint">
          {rest
            .slice(0, 6)
            .map((holding) => holding.symbol)
            .join(', ')}
          {rest.length > 6 && ' and others'}
        </p>
      </div>
      <div className="text-right">
        <p className="num text-sm font-semibold text-bone-dim">{formatQuantity(xrp)} XRP</p>
        <p className="num mt-0.5 text-xs text-faint">{usd === null ? 'unpriced' : money(usd)}</p>
      </div>
    </div>
  );
}

function Refusals({
  tokens,
  refused,
  examples,
}: {
  tokens: XrpTokenScreen;
  refused: XrpTokenHolding[];
  examples: XrpTokenHolding[];
}) {
  const counts = REFUSAL_ORDER.map((status) => ({
    status,
    count: refused.filter((holding) => holding.status === status).length,
  })).filter((entry) => entry.count > 0);

  return (
    <div className="rounded-lg border border-line bg-navy-light px-3.5 py-3">
      <p className="text-xs font-semibold text-bone-dim">
        {refused.length === 1 ? 'One token was not priced' : `${refused.length} tokens were not priced`}
      </p>

      <ul className="mt-2 flex flex-col gap-1">
        {counts.map((entry) => (
          <li key={entry.status} className="flex items-baseline gap-2 text-xs text-mute">
            <span className="num min-w-[2.5rem] text-right text-bone-dim">{entry.count}</span>
            <span>{STATUS_LABEL[entry.status]}</span>
          </li>
        ))}
      </ul>

      <p className="mt-3 text-xs leading-relaxed text-faint">
        A pool ratio only becomes a price when someone could trade at it. A pool must hold at least{' '}
        <span className="num text-bone-dim">{formatQuantity(tokens.minPoolXrp)} XRP</span>, and a
        holding may be no more than{' '}
        <span className="num text-bone-dim">{tokens.maxPoolFractionPct}%</span> of the token side —
        past that, selling moves the very ratio being used to value it.
      </p>

      {examples.length > 0 && (
        <div className="mt-3 flex flex-col gap-1.5 border-t border-line pt-3">
          <p className="text-xs text-faint">The closest to clearing that bar:</p>
          {examples.map((holding) => (
            <div
              key={`${holding.currency}.${holding.issuer}`}
              className="flex flex-wrap items-baseline gap-x-2 text-xs"
            >
              <span className="font-medium text-bone-dim">{holding.symbol}</span>
              <span className="text-faint">{holding.reason}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
