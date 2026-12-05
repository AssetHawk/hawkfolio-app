'use client';

/**
 * The overview list: one line per asset, whatever it is held in.
 *
 * Deliberately four things wide — mark, ticker, balance, worth. The old table
 * carried price, 24h, gain and a delete control as well, and with six FLR rows
 * in it the screen was a wall of numbers that still didn't answer "how much FLR
 * do I have". Everything that was dropped reappears on the asset page, one
 * asset at a time, where there is room to be precise about it.
 *
 * The 24h move stays, tucked under the value rather than in a column of its
 * own: it is the one figure people read at a glance, and at this size it reads
 * as part of the money instead of as another column.
 *
 * **Two columns, not four.** The balance sits under the ticker rather than in a
 * column of its own, because a column of its own can't shrink: at 375px the
 * fixed parts of the row (logo, value, chevron, gaps) leave ~95px for the
 * ticker and the balance together, and `200,000.00 FLR` alone wants more than
 * that — so the ticker, the single most important label on the row, was the
 * thing getting squeezed out. Stacking them means the only flexible column is
 * the one that can truncate harmlessly.
 *
 * There is no delete here on purpose. A row is now an aggregate, and "remove"
 * on an aggregate has no honest meaning when five of its six positions are
 * owned by a sync that would restore them. Removal lives on the individual
 * position, on the asset page.
 */

import { AlertTriangle, ChevronRight, Radio } from 'lucide-react';
import { Link } from 'react-router-dom';
import { AssetLogo } from '@/client/components/portfolio/AssetLogo';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/client/components/ui/Tooltip';
import { deltaClass, formatDay, formatPct, formatQuantity, monthsSince } from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import { cn } from '@/client/lib/utils';
import type { AssetGroup } from '@/shared/assetGroups';
import { isLumpSumClass } from '@/shared/portfolio';

/**
 * How old a hand-entered valuation is — the balance line's replacement on the
 * off-chain classes.
 *
 * Nothing refreshes a house price on its own, so the figure to its right is
 * only as true as the day it was typed. Printing the value with no date beside
 * it would quietly present a number from an unknown point in the past as
 * today's, which is the one thing this app does not do.
 *
 * Six months is where it starts reading as a caution rather than a fact. That
 * threshold is a judgement, not a rule from anywhere — but a number with no
 * date at all is worse than any late one, so a missing date gets the same
 * treatment.
 *
 * Takes the *oldest* date in the group: if two positions are collapsed into
 * one row, the row can only honestly claim the age of its weakest part.
 */
function ValuationAge({ group }: { group: AssetGroup }) {
  const dates = group.sources.map((source) => source.valuedAt).filter((v): v is string => !!v);
  const oldest = dates.length === group.sources.length ? dates.sort()[0] : null;
  const months = monthsSince(oldest);
  const stale = months === null || months >= 6;

  return (
    <div className={cn('mt-0.5 truncate text-xs', stale ? 'text-mute' : 'text-faint')}>
      {oldest ? `Valued ${formatDay(oldest)}` : 'No valuation date'}
      {stale && oldest && <span className="ml-1.5 text-mute">· worth a re-check</span>}
    </div>
  );
}

export function AssetList({ groups }: { groups: AssetGroup[] }) {
  const money = useMoney();
  return (
    <ul className="divide-y divide-line/70">
      {groups.map((group, index) => (
        <li
          key={group.key}
          className="animate-rise"
          style={{ animationDelay: `${Math.min(index, 10) * 40}ms` }}
        >
          <Link
            to={`/asset/${encodeURIComponent(group.key)}`}
            aria-label={`${group.symbol} — see where it is held`}
            className={cn(
              'group flex items-center gap-3 rounded-md px-2 py-3 transition-colors sm:gap-4',
              'hover:bg-navy-light/60 focus-visible:bg-navy-light/60 focus-visible:outline-none'
            )}
          >
            <AssetLogo assetClass={group.assetClass} logoUrl={group.logoUrl} />

            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="num shrink-0 text-sm font-medium text-bone">{group.symbol}</span>
                {group.priceSource === 'live' && (
                  <Radio
                    role="img"
                    aria-label="Live price"
                    className="size-3 shrink-0 animate-breathe text-gold"
                  />
                )}
                {group.unpricedQuantity > 0 && (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <span className="inline-flex shrink-0 cursor-help">
                          <AlertTriangle
                            role="img"
                            aria-label="Part of this balance is unpriced"
                            className="size-3 text-loss"
                          />
                        </span>
                      }
                    />
                    <TooltipContent>
                      {formatQuantity(group.unpricedQuantity)} {group.symbol} has no price
                      {group.priceNote ? ` — ${group.priceNote}` : ''}, so it is not in the value
                      shown.
                    </TooltipContent>
                  </Tooltip>
                )}
                {group.name !== group.symbol && (
                  <span className="truncate text-xs text-mute">{group.name}</span>
                )}
              </div>

              {/* The balance the whole refactor exists to show — except on the
                  off-chain classes, where "1" is not a balance and the only
                  fact worth this line is how old the valuation is. */}
              {isLumpSumClass(group.assetClass) ? (
                <ValuationAge group={group} />
              ) : (
                <div className="num mt-0.5 truncate text-sm text-bone-dim">
                  {formatQuantity(group.quantity)}
                  <span className="ml-1 text-xs text-faint">{group.symbol}</span>
                  {group.sources.length > 1 && (
                    <span className="ml-1.5 text-xs text-faint">
                      · {group.sources.length} places
                    </span>
                  )}
                </div>
              )}
            </div>

            <div className="w-20 shrink-0 text-right sm:w-28">
              <div className="num text-sm font-medium text-bone">
                {money(group.value, { compact: true })}
              </div>
              {group.change24hPct !== null && (
                <div className={cn('num text-xs', deltaClass(group.change24hPct))}>
                  {formatPct(group.change24hPct, { signed: true })}
                </div>
              )}
            </div>

            <ChevronRight
              className="size-4 shrink-0 text-faint transition-all group-hover:translate-x-0.5 group-hover:text-gold"
              aria-hidden="true"
            />
          </Link>
        </li>
      ))}
    </ul>
  );
}
