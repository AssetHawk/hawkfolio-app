/**
 * The XPR footprint — the form split and the ring, as one section of the page.
 *
 * This is the first section on the page, and it earns that spot by answering the
 * question the rest of the page can only answer in pieces: of all the XPR you
 * own, how much could you spend this minute? Everything below it is a detail of
 * one row up here.
 *
 * ## Why this used to be two sections, and why it is one
 *
 * The ring and the stacked bar were drawing the same slices: the ring was the
 * bar sorted and bent round, plus one extra arc for dollars lent in tokens that
 * are not XPR. Two pictures of one split, one above the other, is a reader
 * checking whether they disagree rather than reading either.
 *
 * They were not interchangeable, though, which is why this is a merge and not a
 * deletion. The ring carries a label, a quantity and a share — it has nowhere to
 * put a form's detail line, the `XPR-equivalent` caveat, the omissions block, or
 * the borrowed-XPR note. And the ring refuses to draw at all when any form is
 * unpriced, which is precisely the moment those are the only honest things on
 * screen. So the ring is the picture when it can be drawn, the bar is the
 * picture when it cannot, and the list underneath is the same either way.
 *
 * ## One hue, nine forms
 *
 * The bar is a single teal at descending opacity rather than nine colours.
 * These are not nine asset classes competing for attention — they are one asset
 * in nine states, and the design system's asset-class hues are functional, not
 * decorative. Ordering by size means the opacity ladder and the reading order
 * agree, so the legend needs no colour key at all.
 *
 * ## The total can refuse
 *
 * When any form could not be measured, the server sends `totalXpr: null` and
 * says what is missing. This renders that as a real state — the omissions, in
 * words — rather than printing a smaller number in the same slot. A total that
 * silently drops a position is the one outcome worse than no total.
 *
 * ## Nothing here is new money
 *
 * Every figure is already inside the dashboard's net worth. The section says so
 * plainly, because a breakdown that looks like an addition is how a portfolio app
 * loses a user's trust.
 */

import { Coins, Info } from 'lucide-react';
import { FootprintRing, type RingSegment } from '@/client/components/portfolio/FootprintRing';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/client/components/ui/Tooltip';
import { formatQuantity } from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import type { XprFormSlice, XprFormSplit } from '@/shared/portfolio';

/** Asset-class teal, used functionally: this whole section is one crypto asset. */
const FORM_TONE = 'var(--color-class-crypto)';

/**
 * Opacity by rank, not by form. The largest slice is solid and each one after it
 * steps back, which is the same thing the sort order already says — so the bar
 * reinforces the list instead of introducing a second language.
 */
function rankOpacity(index: number, count: number): number {
  if (count <= 1) return 1;
  return 1 - (index / (count - 1)) * 0.62;
}

export default function XprFormsSection({
  forms,
  footprint,
  delay = 0,
}: {
  forms: XprFormSplit;
  /**
   * The ring, when every form could be priced. Null is a real and frequent
   * state — a share is meaningless unless every part is in it — and the bar
   * takes over, because the bar is drawn against what is on screen rather than
   * against a total it is claiming to be complete.
   */
  footprint?: { segments: RingSegment[]; total: number } | null;
  delay?: number;
}) {
  const money = useMoney();
  // Nothing to split. Not an error state — an owner can hold a lending position
  // in XUSDC and no XPR at all.
  if (forms.forms.length === 0 && forms.omissions.length === 0) return null;

  const shown = forms.forms;
  /*
   * The one arc that is not an XPR form: dollars lent on Proton Loan in
   * something that is not XPR. The form split walks only each position's XPR
   * market, so this exists nowhere else on the page — it is the whole reason
   * the ring is not just the bar drawn round. Listed as a row of its own so the
   * picture and the list are counting the same things.
   */
  const otherLending = footprint?.segments.find((segment) => segment.key === 'other-lending');
  // The bar is drawn against what is on screen, so the segments always fill it
  // even when the *total* is being withheld. The number and the picture are
  // answering slightly different questions and the copy below says which.
  const barTotal = shown.reduce((total, form) => total + form.xpr, 0);

  return (
    <section
      className="animate-rise flex flex-col gap-5 rounded-xl border border-line bg-navy p-5 sm:p-6"
      style={{ animationDelay: `${delay}ms` }}
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold text-bone">
            <Coins className="size-4 text-mute" aria-hidden="true" />
            XPR footprint
          </h2>
          <p className="mt-1.5 max-w-xl text-sm leading-relaxed text-mute">
            The same XPR, in every form it is currently held in. Four of these arrive in your
            portfolio as a single balance, so this is the one place they come apart.
            {otherLending &&
              ' Dollars lent in other tokens sit alongside them — different assets in different quantities, so dollars are the only measure on which they can be set side by side.'}
          </p>
        </div>

        <div className="text-right">
          {forms.totalXpr === null ? (
            <>
              <p className="text-xs text-faint">Total</p>
              <p className="num mt-1 text-xl font-semibold text-mute">&mdash;</p>
              <p className="mt-1 max-w-[16rem] text-xs leading-relaxed text-faint">
                Withheld while something is missing
              </p>
            </>
          ) : (
            <>
              <p className="text-xs text-faint">Total</p>
              <p className="num mt-1 text-xl font-semibold text-bone">
                {forms.totalUsd === null ? '—' : money(forms.totalUsd)}
              </p>
              <p className="num mt-1 text-xs text-faint">
                {formatQuantity(forms.totalXpr)} XPR
              </p>
            </>
          )}
        </div>
      </div>

      {/*
       * One picture, not two. The ring when every form is priced; the bar when
       * one is not and a share would be a fiction. They never appear together —
       * that was the redundancy this section was merged to remove.
       */}
      {footprint ? (
        <FootprintRing
          segments={footprint.segments}
          hubLabel={`${footprint.segments.length} position types`}
          scopeLabel="XPR network"
          sweepKey="xpr"
          caption="Each position counted once, the same set your net worth counts. Borrowings are netted off what they were borrowed against rather than shown as a slice — the borrowed tokens are already in your wallet balance, and drawing them here as well would count the same money twice."
        />
      ) : (
        shown.length > 0 && (
          <div className="flex h-2.5 gap-px overflow-hidden rounded-pill bg-navy-lift">
            {shown.map((form, index) => (
              <Tooltip key={form.key}>
                <TooltipTrigger
                  render={
                    <div
                      className="h-full transition-[flex-grow] duration-500 ease-out"
                      style={{
                        flexGrow: barTotal > 0 ? form.xpr / barTotal : 1,
                        backgroundColor: FORM_TONE,
                        opacity: rankOpacity(index, shown.length),
                      }}
                    />
                  }
                />
                <TooltipContent>
                  {form.label} — {formatQuantity(form.xpr)} XPR
                </TooltipContent>
              </Tooltip>
            ))}
          </div>
        )
      )}

      {shown.length > 0 && (
        <div className="flex flex-col">
          {shown.map((form, index) => (
            <FormRow
              key={form.key}
              form={form}
              share={barTotal > 0 ? form.xpr / barTotal : 0}
              opacity={rankOpacity(index, shown.length)}
            />
          ))}
          {/* Last, and in its own hue: every row above it is XPR measured in
              XPR, and this one is dollars measured in dollars. The break in
              colour is what says the list changed units. */}
          {otherLending && (
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-line py-3 last:pb-0">
              <span
                className="mt-1.5 size-2 shrink-0 rounded-pill"
                style={{ backgroundColor: otherLending.tone }}
                aria-hidden="true"
              />
              <div className="min-w-[9rem] flex-1">
                <p className="text-sm font-medium text-bone">{otherLending.label}</p>
                <p className="mt-0.5 text-xs leading-relaxed text-faint">
                  {otherLending.sublabel}
                </p>
              </div>
              <div className="text-right">
                <p className="num text-sm font-semibold text-bone">
                  {money(otherLending.value)}
                </p>
                <p className="num mt-0.5 text-xs text-faint">not XPR</p>
              </div>
            </div>
          )}
        </div>
      )}

      {forms.omissions.length > 0 && (
        <div className="rounded-lg border border-line bg-navy-light px-3.5 py-3">
          <p className="text-xs font-semibold text-bone-dim">
            Not included, so there is no total
          </p>
          <ul className="mt-1.5 flex flex-col gap-1">
            {forms.omissions.map((omission) => (
              <li key={omission} className="text-xs leading-relaxed text-mute">
                {omission}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs leading-relaxed text-faint">
            The forms above are complete and correct on their own. Adding them up would produce a
            figure that reads as all of your XPR while being some of it.
          </p>
        </div>
      )}

      <Provenance borrowedXpr={forms.borrowedXpr} />
    </section>
  );
}

function FormRow({
  form,
  share,
  opacity,
}: {
  form: XprFormSlice;
  share: number;
  opacity: number;
}) {
  const money = useMoney();
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-line py-3 first:border-t-0 first:pt-0 last:pb-0">
      <span
        className="mt-1.5 size-2 shrink-0 rounded-pill"
        style={{ backgroundColor: FORM_TONE, opacity }}
        aria-hidden="true"
      />
      <div className="min-w-[9rem] flex-1">
        <p className="flex flex-wrap items-baseline gap-2 text-sm font-medium text-bone">
          {form.label}
          {form.derived && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span className="rounded-pill bg-navy-lift px-2 py-0.5 text-xs font-normal text-bone-dim">
                    XPR-equivalent
                  </span>
                }
              />
              <TooltipContent>
                Not XPR itself. Converted at a measured on-chain ratio, so it moves with a second
                price as well as XPR&rsquo;s.
              </TooltipContent>
            </Tooltip>
          )}
        </p>
        <p className="mt-0.5 text-xs leading-relaxed text-faint">{form.detail}</p>
      </div>
      <div className="text-right">
        <p className="num text-sm font-semibold text-bone">{formatQuantity(form.xpr)} XPR</p>
        <p className="num mt-0.5 text-xs text-faint">
          {form.valueUsd === null ? 'unpriced' : money(form.valueUsd)}
          {share > 0 && <span className="ml-2">{(share * 100).toFixed(1)}%</span>}
        </p>
      </div>
    </div>
  );
}

function Provenance({ borrowedXpr }: { borrowedXpr: number }) {
  return (
    <div className="flex gap-3 rounded-lg border border-line bg-navy-light px-3.5 py-2.5">
      <Info className="mt-0.5 size-3.5 shrink-0 text-faint" aria-hidden="true" />
      <p className="text-xs leading-relaxed text-mute">
        <span className="font-semibold text-bone-dim">Already in your net worth.</span> This is a
        breakdown, not an addition — each form is held by a different contract, which is what makes
        them safe to add together, and none of them is counted twice.
        {borrowedXpr > 0 && (
          <>
            {' '}
            You have also borrowed{' '}
            <span className="num text-bone-dim">{formatQuantity(borrowedXpr)} XPR</span> against
            your collateral. That XPR is spendable, so it is already inside{' '}
            <span className="text-bone-dim">Liquid</span> above — and it is owed back, so it sits in
            your portfolio as a debt rather than as a form of holding.
          </>
        )}
      </p>
    </div>
  );
}
