/**
 * Idle capital spotlight — radar contacts, not advertisements.
 *
 * The distinction is the whole design. An ad has a headline, a superlative and a
 * call to action; a radar contact has a bearing, a range and a classification.
 * So each card states three facts and nothing else: the exact position and the
 * form it is sitting in, the venue it would earn in, and what moving it is
 * projected to be worth at the owner's own measured rate. No "maximise", no
 * "unlock", no "put your money to work" — the reader is watching an instrument,
 * and instruments do not sell.
 *
 * ## Why the projected figure is not green
 *
 * `deltaClass` green means a gain that *happened*. This number is arithmetic on a
 * measured rate applied to capital that has not moved yet, so it takes the same
 * treatment the forecast river gives its projected half: dimmer, lighter,
 * prefixed with `≈`. Gold is spent only on the link out — the one thing here that
 * is actually interactive.
 *
 * When nothing clears the thresholds in `shared/idleCapital.ts`, this renders
 * `null`. A container announcing that it has no opportunities is an ad for
 * itself.
 */

import { ArrowUpRight, Radar } from 'lucide-react';
import { Link } from 'react-router-dom';
import { formatQuantity } from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import type { IdleContact, IdleSpotlight } from '@/shared/idleCapital';

export default function IdleCapitalSpotlight({ spotlight }: { spotlight: IdleSpotlight }) {
  if (spotlight.contacts.length === 0) return null;

  return (
    <section className="animate-rise stagger-1 rounded-xl border border-line bg-navy p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex items-center gap-2.5">
          {/* Steel, not gold: this tile is a label, and gold would read as a
              button. */}
          <span className="flex size-8 items-center justify-center rounded-lg border border-line-bright bg-navy-light text-bone-dim">
            <Radar className="size-4" aria-hidden="true" />
          </span>
          <div>
            <h2 className="text-base font-semibold text-bone">Idle capital</h2>
            <p className="text-xs text-mute">
              {spotlight.contacts.length === 1
                ? 'One position is earning nothing.'
                : `${spotlight.contacts.length} positions are earning nothing.`}
            </p>
          </div>
        </div>
        {spotlight.asOf && (
          <p className="num text-[11px] text-faint">reading of {spotlight.asOf}</p>
        )}
      </div>

      <div className="mt-5 grid gap-3 sm:grid-cols-2">
        {spotlight.contacts.map((contact, index) => (
          <ContactCard
            key={contact.id}
            contact={contact}
            horizonDays={spotlight.horizonDays}
            index={index}
          />
        ))}
      </div>

      {spotlight.basis && (
        <p className="mt-4 border-t border-line pt-4 text-xs text-faint">
          {spotlight.basis} Not an advertised yield — Hawkfolio does not publish those. Projections
          assume the rate holds and that the move itself is free.
        </p>
      )}
    </section>
  );
}

function ContactCard({
  contact,
  horizonDays,
  index,
}: {
  contact: IdleContact;
  horizonDays: number;
  index: number;
}) {
  const money = useMoney();
  return (
    /* Entrance is staggered by contact, which is honest here in a way it would
       not be on the allocation ring: these arrived as an ordered list, biggest
       first, so drawing them in that order restates the ranking. */
    <div
      className="animate-rise rounded-lg border border-line bg-navy-light p-4 transition-colors duration-200 hover:border-line-bright"
      style={{ animationDelay: `${120 + index * 70}ms` }}
    >
      <div className="flex items-baseline justify-between gap-3">
        <p className="num text-sm font-semibold text-bone">
          {formatQuantity(contact.quantity)} {contact.asset}
        </p>
        <p className="num text-xs text-mute">{money(contact.usdValue, { compact: true })}</p>
      </div>

      <p className="mt-1 text-xs text-bone-dim">
        {contact.form} — earning nothing in this form
      </p>

      <div className="mt-3 border-t border-line pt-3">
        <p className="text-sm text-bone-dim">{contact.action}</p>
        <p className="mt-0.5 text-xs text-faint">{contact.venue}</p>
      </div>

      {contact.projectedUsd !== null ? (
        <p className="num mt-3 text-sm text-bone-dim">
          ≈ {money(contact.projectedUsd)}{' '}
          <span className="text-xs text-mute">projected over {horizonDays} days</span>
        </p>
      ) : (
        /* Stated rather than hidden: the absence of a number is itself the
           useful fact, and a card that quietly dropped the line would look like
           it was still loading. */
        <p className="mt-3 text-xs text-mute">
          No rate measured yet — a few more recorded days and this will carry a figure.
        </p>
      )}

      <Link
        to={contact.to}
        className="mt-3 inline-flex items-center gap-1.5 text-xs text-gold transition-opacity duration-200 hover:opacity-80"
      >
        Open the numbers
        <ArrowUpRight className="size-3.5" aria-hidden="true" />
      </Link>
    </div>
  );
}
