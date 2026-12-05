'use client';

/**
 * Life cover — what your policies pay out, which is not what you own.
 *
 * This section exists because the death benefit is the single easiest number in
 * a portfolio to double-count. A whole-life policy has two figures on it: the
 * cash surrender value, which you can borrow against today and which is already
 * a holding, and the payout, which goes to your beneficiaries after you are
 * gone. Adding the second to net worth would overstate what you can spend by
 * six figures while looking perfectly reasonable on screen.
 *
 * So it gets a section of its own, below the debts, and the copy says outright
 * that it is outside the total. Nothing here is summed into `totals` anywhere
 * on the server — this is the only place in the app the figure appears.
 *
 * Renders nothing at all when no policy carries a benefit, which for almost
 * everybody is always.
 */

import { ShieldCheck } from 'lucide-react';
import { ASSET_CLASS_META } from '@/client/lib/assetClasses';
import { useMoney } from '@/client/lib/currency';
import type { PricedHolding } from '@/shared/portfolio';

export function CoverSection({ holdings }: { holdings: PricedHolding[] }) {
  const money = useMoney();

  const policies = holdings.filter(
    (h) => h.assetClass === 'insurance' && h.deathBenefit !== null,
  );
  if (policies.length === 0) return null;

  // Summed only for display, and only across policies that recorded a figure.
  // A policy with no benefit entered contributes nothing rather than a zero.
  const total = policies.reduce((sum, h) => sum + (h.deathBenefit ?? 0), 0);
  const hue = ASSET_CLASS_META.insurance.hex;

  return (
    <section className="animate-rise stagger-4 rounded-xl border border-line bg-navy p-5 sm:p-6">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-semibold text-bone">
          <ShieldCheck className="size-4" style={{ color: hue }} aria-hidden="true" />
          Cover
        </h2>
        <p className="text-xs text-mute">
          {money(total)} payable to your beneficiaries — outside net worth.
        </p>
      </div>

      <ul className="divide-y divide-line">
        {policies.map((policy) => (
          <li
            key={policy.id}
            className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
          >
            <div className="min-w-0">
              <p className="truncate text-sm text-bone">{policy.name}</p>
              <p className="truncate text-xs text-mute">
                {/* The two figures side by side, named, so the difference
                    between them is never something to work out. */}
                {policy.value === null
                  ? 'No surrender value recorded'
                  : `${money(policy.value)} surrender value, counted above`}
              </p>
            </div>
            <p className="num shrink-0 text-sm text-bone-dim">{money(policy.deathBenefit)}</p>
          </li>
        ))}
      </ul>

      <p className="mt-3 text-xs text-faint">
        A payout is not a balance. It is what your estate receives, so it is tracked here and
        never added to the total above.
      </p>
    </section>
  );
}
