'use client';

/**
 * What you owe.
 *
 * Kept in its own section rather than as red rows in the holdings list, for the
 * reason recorded on `dbLiabilities`: a quantity you own and a quantity you owe
 * read identically at a glance, and every column above would start meaning two
 * things at once. Here the sign is carried by the section, not by a minus the
 * eye can skip.
 *
 * Two kinds of row share it. A **synced** debt is read off chain and cannot be
 * touched — the next sync would undo it. A **manual** debt is a mortgage or a
 * car loan the user typed, which nothing reconciles, which is exactly why it
 * carries a date and an edit button. The difference is visible rather than
 * discovered on failure: only manual rows are clickable.
 */

import { useCallback, useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createQueryKey, modelenceMutation } from '@modelence/react-query';
import { Landmark, Pencil, Plus, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { Button } from '@/client/components/ui/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/client/components/ui/Dialog';
import { Input } from '@/client/components/ui/Input';
import { Label } from '@/client/components/ui/Label';
import { useMoney } from '@/client/lib/currency';
import { formatDay, formatQuantity, monthsSince, toDateInput, today } from '@/client/lib/format';
import { cn } from '@/client/lib/utils';
import type { PricedLiability } from '@/shared/portfolio';

/** Past this, a hand-entered balance reads as a caution rather than a fact. */
const STALE_MONTHS = 6;

function useInvalidate() {
  const queryClient = useQueryClient();
  return useCallback(() => {
    queryClient.invalidateQueries({ queryKey: createQueryKey('portfolio.getPortfolio', {}) });
    queryClient.invalidateQueries({ queryKey: ['portfolio.getHistory'] });
  }, [queryClient]);
}

export function DebtsSection({ debts }: { debts: PricedLiability[] }) {
  const money = useMoney();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<PricedLiability | null>(null);

  const total = debts.reduce((sum, debt) => sum + (debt.value ?? 0), 0);

  return (
    <section className="animate-rise stagger-3 rounded-xl border border-line bg-navy p-5 sm:p-6">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold text-bone">Owed</h2>
        <div className="flex items-center gap-3">
          <p className="text-xs text-mute">
            {debts.length > 0
              ? `${money(total)} subtracted from net worth above.`
              : 'Subtracted from net worth above.'}
          </p>
          <Button
            size="sm"
            variant="ghost"
            leftIcon={<Plus className="size-3.5" />}
            onClick={() => setAdding(true)}
          >
            Add debt
          </Button>
        </div>
      </div>

      {debts.length === 0 ? (
        <p className="rounded-md border border-dashed border-line px-4 py-6 text-center text-sm text-mute">
          Nothing owed. A mortgage or a loan recorded here nets off your total —
          it is the difference between what you hold and what is actually yours.
        </p>
      ) : (
        <ul className="divide-y divide-line">
          {debts.map((debt) => (
            <DebtRow key={debt.id} debt={debt} onEdit={() => setEditing(debt)} />
          ))}
        </ul>
      )}

      <DebtDialog open={adding} onOpenChange={setAdding} debt={null} />
      <DebtDialog
        open={editing !== null}
        onOpenChange={(next) => !next && setEditing(null)}
        debt={editing}
      />
    </section>
  );
}

function DebtRow({ debt, onEdit }: { debt: PricedLiability; onEdit: () => void }) {
  const money = useMoney();
  const manual = debt.origin === 'manual';
  const months = monthsSince(debt.valuedAt);
  const stale = manual && (months === null || months >= STALE_MONTHS);

  /*
   * The second line answers "how much do I trust this number", and the answer
   * differs entirely by origin. A chain debt is vouched for by the chain, so
   * it says what and where. A typed one is vouched for by nobody, so it says
   * when it was last true — or admits that it does not know.
   */
  const detail = manual
    ? debt.valuedAt
      ? `${debt.protocol} · balance as of ${formatDay(debt.valuedAt)}`
      : `${debt.protocol} · no balance date`
    : `${formatQuantity(debt.quantity)} ${debt.symbol} · ${debt.walletLabel}`;

  return (
    <li className="group flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0">
      <div className="flex min-w-0 items-center gap-3">
        {manual && (
          <span className="grid size-8 shrink-0 place-items-center rounded-md border border-line bg-navy-light text-mute">
            <Landmark className="size-4" aria-hidden="true" />
          </span>
        )}
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-bone">
            {manual ? debt.name : debt.symbol}
            {!manual && (
              <span className="ml-2 text-xs font-normal text-faint">{debt.protocol}</span>
            )}
          </p>
          <p className={cn('mt-0.5 truncate text-xs', stale ? 'text-mute' : 'text-faint')}>
            {detail}
          </p>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <div className="text-right">
          <p className="num text-sm font-semibold text-loss">
            {debt.value === null ? '—' : `−${money(debt.value)}`}
          </p>
          {debt.priceNote && <p className="mt-0.5 text-[11px] text-faint">{debt.priceNote}</p>}
        </div>
        {manual && (
          <button
            type="button"
            onClick={onEdit}
            aria-label={`Edit ${debt.name}`}
            className="rounded-md p-1.5 text-faint opacity-0 transition-colors duration-[--duration-control] hover:bg-navy-light hover:text-gold focus-visible:opacity-100 group-hover:opacity-100"
          >
            <Pencil className="size-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
    </li>
  );
}

/**
 * One form for both adding and correcting, because they ask the same four
 * questions. A second dialog would be the same fields with different defaults
 * and one more place for the copy to drift.
 */
function DebtDialog({
  open,
  onOpenChange,
  debt,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  debt: PricedLiability | null;
}) {
  const invalidate = useInvalidate();
  const editing = debt !== null;

  // Remount the form when the dialog is pointed at a different debt, so the
  // uncontrolled inputs pick up the new defaults instead of keeping the last
  // row's figures.
  const [formKey, setFormKey] = useState(0);
  useEffect(() => setFormKey((n) => n + 1), [debt?.id, open]);

  const { mutate: save, isPending: isSaving } = useMutation({
    ...modelenceMutation(editing ? 'portfolio.updateLiability' : 'portfolio.addLiability'),
    onSuccess: () => {
      invalidate();
      toast.success(editing ? 'Debt updated' : 'Debt added');
      onOpenChange(false);
    },
    onError: (error: unknown) => toast.error((error as Error).message || 'Could not save'),
  });

  const { mutate: remove, isPending: isRemoving } = useMutation({
    ...modelenceMutation('portfolio.removeLiability'),
    onSuccess: () => {
      invalidate();
      toast.success('Debt removed');
      onOpenChange(false);
    },
    onError: (error: unknown) => toast.error((error as Error).message || 'Could not remove'),
  });

  const handleSubmit = useCallback(
    (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);

      const name = String(data.get('name') ?? '').trim();
      // Tested as a raw string first: `Number('')` is 0, and a debt of zero
      // saved from a blank box would quietly change a net worth.
      const rawAmount = String(data.get('amount') ?? '').trim();
      const lender = String(data.get('lender') ?? '').trim();
      const valuedAt = String(data.get('valuedAt') ?? '').trim();

      if (!name) return toast.error('Give it a name');
      if (rawAmount === '' || !Number.isFinite(Number(rawAmount)) || Number(rawAmount) <= 0) {
        return toast.error('Enter an amount above 0');
      }

      if (editing && debt) {
        save({
          id: debt.id,
          name,
          amount: Number(rawAmount),
          lender,
          // Null clears; the server treats null and omitted differently.
          valuedAt: valuedAt === '' ? null : valuedAt,
        });
      } else {
        save({
          name,
          amount: Number(rawAmount),
          lender: lender || undefined,
          valuedAt: valuedAt === '' ? undefined : valuedAt,
        });
      }
    },
    [debt, editing, save]
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="font-display text-xl">
            {editing ? 'Edit debt' : 'Add a debt'}
          </DialogTitle>
          <DialogDescription>
            A mortgage or loan this app cannot read for itself. It subtracts from your net
            worth and appears nowhere else — a debt is not a slice of what you own.
          </DialogDescription>
        </DialogHeader>

        <form key={formKey} className="space-y-4" onSubmit={handleSubmit}>
          <div className="space-y-2">
            <Label htmlFor="debt-name">What it is</Label>
            <Input
              id="debt-name"
              name="name"
              defaultValue={debt?.name ?? ''}
              placeholder="Maple Street mortgage"
              autoComplete="off"
              required
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="debt-amount">Balance owed (USD)</Label>
            <Input
              id="debt-amount"
              name="amount"
              type="number"
              step="any"
              min="0"
              className="num"
              defaultValue={debt?.value ?? ''}
              placeholder="312500"
              required
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="debt-lender">
              Lender <span className="text-faint">(optional)</span>
            </Label>
            <Input
              id="debt-lender"
              name="lender"
              defaultValue={debt && debt.protocol !== 'Owed' ? debt.protocol : ''}
              placeholder="Barclays"
              autoComplete="off"
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="debt-valuedAt">
              Balance as of {editing && <span className="text-faint">(blank to clear)</span>}
            </Label>
            <Input
              id="debt-valuedAt"
              name="valuedAt"
              type="date"
              className="num"
              defaultValue={editing ? toDateInput(debt?.valuedAt ?? null) : today()}
              max={today()}
            />
            <p className="text-xs text-mute">
              A loan balance is wrong within a month of being typed. The date is shown
              beside it so you can see how far out of date it has drifted.
            </p>
          </div>

          <DialogFooter className="flex items-center justify-between gap-2">
            {editing && debt ? (
              <Button
                type="button"
                variant="ghost"
                color="destructive"
                leftIcon={<Trash2 className="size-4" />}
                loading={isRemoving}
                onClick={() => remove({ id: debt.id })}
              >
                Remove
              </Button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" color="primary" loading={isSaving}>
                {editing ? 'Save changes' : 'Add debt'}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
