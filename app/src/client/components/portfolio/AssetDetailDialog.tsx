'use client';

/**
 * Everything about one position, and the only place it can be corrected.
 *
 * Two rules shape this panel:
 *
 * 1. **The chart loads on open, never before.** History is ~30 KB per asset and
 *    nobody reads thirteen of them at once, so `getAssetChart` is gated on the
 *    dialog actually being open. Closing and reopening hits a 5-minute server
 *    cache rather than the upstream feed.
 *
 * 2. **What a sync owns, the user cannot edit.** A wallet row's quantity comes
 *    off chain and is rewritten on every sync, so the field is disabled and says
 *    why. Showing an editable box that silently reverts twenty minutes later
 *    would be worse than showing none.
 */

import { useCallback, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createQueryKey, modelenceMutation, modelenceQuery } from '@modelence/react-query';
import { AlertTriangle, Radio, ShieldCheck, Trash2, Wallet } from 'lucide-react';
import toast from 'react-hot-toast';
import { AssetChart, AssetChartSkeleton } from '@/client/components/portfolio/AssetChart';
import { AssetLogo } from '@/client/components/portfolio/AssetLogo';
import { Button } from '@/client/components/ui/Button';
import { Dialog, DialogContent, DialogTitle } from '@/client/components/ui/Dialog';
import { Input } from '@/client/components/ui/Input';
import { Label } from '@/client/components/ui/Label';
import { Switch } from '@/client/components/ui/Switch';
import { ASSET_CLASS_META } from '@/client/lib/assetClasses';
import {
  deltaClass,
  formatDay,
  formatPct,
  formatQuantity,
  toDateInput,
  today,
} from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import { cn } from '@/client/lib/utils';
import { isLumpSumClass } from '@/shared/portfolio';
import type { AssetChartResult, PricedHolding } from '@/shared/portfolio';

function Stat({
  label,
  value,
  tone,
}: {
  label: string;
  value: React.ReactNode;
  tone?: string;
}) {
  return (
    <div className="rounded-md border border-line bg-navy-light px-3 py-2">
      <div className="text-xs text-faint">{label}</div>
      <div className={cn('num mt-0.5 text-sm text-bone', tone)}>{value}</div>
    </div>
  );
}

export function AssetDetailDialog({
  holding,
  open,
  onOpenChange,
}: {
  holding: PricedHolding | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const money = useMoney();
  const queryClient = useQueryClient();
  const isSynced = holding?.origin === 'wallet';
  /*
   * A house is one lump of money, not a number of units at a price. Same flag
   * the add dialog uses, and it does the same job here: relabel the money
   * fields and drop the quantity, which is pinned at 1 and would only invite
   * someone to change it into nonsense.
   */
  const lumpSum = holding ? isLumpSumClass(holding.assetClass) : false;
  const [manualMode, setManualMode] = useState(holding?.priceSource === 'manual');

  // Reset when the panel is pointed at a different position, otherwise the
  // toggle would carry the previous asset's pricing mode over.
  useEffect(() => {
    setManualMode(holding?.priceSource === 'manual');
  }, [holding?.id, holding?.priceSource]);

  const { data: chartData, isLoading: chartLoading } = useQuery({
    ...modelenceQuery<AssetChartResult>('portfolio.getAssetChart', { id: holding?.id ?? '' }),
    enabled: open && Boolean(holding),
    staleTime: 5 * 60_000,
  });

  const invalidate = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: createQueryKey('portfolio.getPortfolio', {}) });
    queryClient.invalidateQueries({ queryKey: createQueryKey('portfolio.getGallery', {}) });
    queryClient.invalidateQueries({ queryKey: ['portfolio.getHistory'] });
  }, [queryClient]);

  const { mutate: updateHolding, isPending: isSaving } = useMutation({
    ...modelenceMutation('portfolio.updateHolding'),
    onSuccess: () => {
      invalidate();
      toast.success('Holding updated');
      onOpenChange(false);
    },
    onError: (error: unknown) => toast.error((error as Error).message || 'Could not save changes'),
  });

  const { mutate: removeHolding, isPending: isRemoving } = useMutation({
    ...modelenceMutation('portfolio.removeHolding'),
    onSuccess: () => {
      invalidate();
      toast.success('Holding removed');
      onOpenChange(false);
    },
    onError: (error: unknown) => toast.error((error as Error).message || 'Could not remove holding'),
  });

  const handleSubmit = useCallback(
    (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!holding) return;
      const data = new FormData(event.currentTarget);

      // Lump-sum rows have no quantity field to read; the value lives entirely
      // in the price, and the quantity stays pinned at 1 so `qty × price` is
      // still the money.
      const quantity = lumpSum ? 1 : Number(data.get('quantity'));
      const rawUnitCost = String(data.get('unitCost') ?? '').trim();
      const rawManualPrice = String(data.get('manualPrice') ?? '').trim();
      const valuedAt = String(data.get('valuedAt') ?? '').trim();
      const rawDeathBenefit = String(data.get('deathBenefit') ?? '').trim();

      if (!isSynced && (!Number.isFinite(quantity) || quantity <= 0)) {
        return toast.error('Enter a quantity above 0');
      }
      // An empty numeric field reads as `Number('') === 0`, which would pass a
      // naive finite check and silently save a zero. Both fields test the raw
      // string first so blank means blank, not zero.
      if (manualMode && (rawManualPrice === '' || !Number.isFinite(Number(rawManualPrice)))) {
        return toast.error(lumpSum ? 'Enter what it is worth' : 'Enter a price per unit');
      }
      if (rawUnitCost !== '' && !Number.isFinite(Number(rawUnitCost))) {
        return toast.error(lumpSum ? 'What you paid must be a number' : 'Cost per unit must be a number');
      }

      updateHolding({
        id: holding.id,
        name: String(data.get('name') ?? '').trim() || undefined,
        // Omitted for synced rows: the server rejects a quantity change there,
        // and sending the unchanged value would be a lie about intent.
        quantity: isSynced ? undefined : quantity,
        // Empty clears the basis; the server treats null and omitted differently.
        unitCost: rawUnitCost === '' ? null : Number(rawUnitCost),
        priceMode: isSynced ? undefined : manualMode ? 'manual' : 'live',
        manualPrice: manualMode ? Number(rawManualPrice) : undefined,
        // Cleared rather than omitted when blank, so someone who no longer
        // stands behind the date can take it off and see the row say so.
        valuedAt: manualMode ? (valuedAt === '' ? null : valuedAt) : undefined,
        // Only sent where the field exists. Blank clears it, so a lapsed policy
        // can drop its cover without the row being deleted.
        deathBenefit:
          holding.assetClass === 'insurance'
            ? rawDeathBenefit === ''
              ? null
              : Number(rawDeathBenefit)
            : undefined,
      });
    },
    [holding, isSynced, lumpSum, manualMode, updateHolding]
  );

  if (!holding) return null;

  const meta = ASSET_CLASS_META[holding.assetClass];
  const chart = chartData?.chart ?? null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] max-w-2xl overflow-y-auto">
        <div className="flex items-start gap-3 pr-8">
          <AssetLogo assetClass={holding.assetClass} logoUrl={holding.logoUrl} size="lg" />
          <div className="min-w-0 flex-1">
            <DialogTitle className="flex items-center gap-2 font-display text-xl">
              <span className="num">{holding.symbol}</span>
              {holding.priceSource === 'live' && (
                <Radio className="size-3.5 animate-breathe text-gold" aria-label="Live price" />
              )}
            </DialogTitle>
            <p className="truncate text-sm text-mute">{holding.name}</p>
          </div>
          <div className="text-right">
            <div className="num text-lg font-medium text-bone">{money(holding.price)}</div>
            <div className={cn('num text-sm', deltaClass(holding.change24hPct))}>
              {formatPct(holding.change24hPct, { signed: true })}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span
            className="rounded border px-1.5 py-px"
            style={{
              borderColor: `${meta.hex}55`,
              backgroundColor: `${meta.hex}14`,
              color: meta.hex,
            }}
          >
            {meta.label}
          </span>
          {isSynced && (
            <span className="inline-flex items-center gap-1 rounded border border-line bg-navy-light px-1.5 py-px text-mute">
              <Wallet className="size-2.5" aria-hidden="true" />
              {holding.walletLabel}
            </span>
          )}
          {holding.priceSource === 'unavailable' && (
            <span className="inline-flex items-center gap-1 rounded border border-loss/40 bg-loss/10 px-1.5 py-px text-loss">
              <AlertTriangle className="size-2.5" aria-hidden="true" />
              {holding.priceNote ?? 'Price unavailable'}
            </span>
          )}
        </div>

        {/* ------------------------------------------------------------ chart */}
        <div>
          {chartLoading && <AssetChartSkeleton />}
          {!chartLoading && chart && <AssetChart chart={chart} />}
          {!chartLoading && !chart && (
            <div className="flex h-[120px] items-center justify-center rounded-lg border border-dashed border-line px-6 text-center text-sm text-mute">
              {chartData?.note ?? 'No price history available.'}
            </div>
          )}
        </div>

        {/* ------------------------------------------------------------ stats */}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {/* A lump-sum row's quantity is always 1 and says nothing. The
              question that matters for a house is when the figure was last
              true, so that takes the slot. */}
          {lumpSum ? (
            <Stat
              label="Valued"
              value={formatDay(holding.valuedAt) ?? 'Date not recorded'}
              tone={holding.valuedAt ? undefined : 'text-mute'}
            />
          ) : (
            <Stat label="Quantity" value={formatQuantity(holding.quantity)} />
          )}
          <Stat label="Value" value={money(holding.value)} />
          <Stat label="Cost basis" value={money(holding.cost)} />
          <Stat
            label="Gain"
            value={
              holding.gain === null ? (
                '—'
              ) : (
                <>
                  {money(holding.gain)}
                  {holding.gainPct !== null && (
                    <span className="ml-1 text-xs">
                      ({formatPct(holding.gainPct, { signed: true })})
                    </span>
                  )}
                </>
              )
            }
            tone={deltaClass(holding.gain)}
          />
        </div>

        {/*
          Deliberately below the totals grid rather than inside it. Every cell
          above is money you hold; this is money your estate receives, and the
          sentence under it is the whole point of showing them apart.
        */}
        {holding.assetClass === 'insurance' && holding.deathBenefit !== null && (
          <div className="flex items-center gap-3 rounded-md border border-line bg-navy-light px-3.5 py-3">
            <ShieldCheck
              className="size-4 shrink-0"
              style={{ color: meta.hex }}
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1">
              <p className="text-xs text-mute">Death benefit</p>
              <p className="num text-base text-bone-dim">{money(holding.deathBenefit)}</p>
            </div>
            <p className="max-w-[46%] text-right text-xs text-faint">
              Paid to your beneficiaries. Not counted in the value above, or in net worth.
            </p>
          </div>
        )}

        {/* ------------------------------------------------------------- edit */}
        <form className="space-y-4 border-t border-line pt-4" onSubmit={handleSubmit}>
          <div className={cn('grid gap-3', !lumpSum && 'grid-cols-2')}>
            {!lumpSum && (
              <div className="space-y-2">
                <Label htmlFor="edit-quantity">Quantity</Label>
                <Input
                  id="edit-quantity"
                  name="quantity"
                  type="number"
                  step="any"
                  min="0"
                  className="num"
                  defaultValue={holding.quantity}
                  disabled={isSynced}
                  required={!isSynced}
                />
                {isSynced && (
                  <p className="text-xs text-faint">
                    Read from {holding.walletLabel} on chain — the next sync would undo an edit here.
                  </p>
                )}
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="edit-unitCost">
                {lumpSum ? 'What you paid' : 'Cost per unit'}{' '}
                <span className="text-faint">(blank to clear)</span>
              </Label>
              <Input
                id="edit-unitCost"
                name="unitCost"
                type="number"
                step="any"
                min="0"
                className="num"
                defaultValue={holding.unitCost ?? ''}
                placeholder="—"
              />
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="edit-name">Name</Label>
            <Input id="edit-name" name="name" defaultValue={holding.name} autoComplete="off" />
          </div>

          {!isSynced && (
            <div className="rounded-md border border-line bg-navy-light p-3">
              {/* No switch on a house: there is no feed to turn on, and an
                  always-disabled control is just furniture. */}
              {!lumpSum && (
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <Label htmlFor="edit-live" className="text-bone">
                      Live price
                    </Label>
                    <p className="mt-0.5 text-xs text-mute">
                      {holding.assetClass === 'crypto' || holding.assetClass === 'stock'
                        ? 'Pulled from the price feed on every refresh.'
                        : `No live feed for ${meta.label.toLowerCase()} yet — set a price manually.`}
                    </p>
                  </div>
                  <Switch
                    id="edit-live"
                    checked={!manualMode}
                    disabled={holding.assetClass !== 'crypto' && holding.assetClass !== 'stock'}
                    onCheckedChange={(checked: boolean) => setManualMode(!checked)}
                  />
                </div>
              )}

              {manualMode && (
                <div className={cn('space-y-2 animate-fade-in', !lumpSum && 'mt-3')}>
                  <Label htmlFor="edit-manualPrice">
                    {/* Named exactly on a policy, matching the add dialog: the
                        surrender value is what you own, and it is not the
                        payout. */}
                    {holding.assetClass === 'insurance'
                      ? 'Cash surrender value (USD)'
                      : lumpSum
                        ? 'What it is worth now (USD)'
                        : 'Price per unit (USD)'}
                  </Label>
                  <Input
                    id="edit-manualPrice"
                    name="manualPrice"
                    type="number"
                    step="any"
                    min="0"
                    className="num"
                    defaultValue={holding.priceSource === 'manual' ? (holding.price ?? '') : ''}
                  />

                  {/*
                   * The date is the point of this slice. A hand-entered value
                   * with no date silently claims to be current, which is the
                   * same failure as inventing a number — so it has to be
                   * changeable alongside the figure it describes, not frozen
                   * at whatever was true the day the row was created.
                   */}
                  <div className="pt-1">
                    <Label htmlFor="edit-valuedAt">
                      Valued on <span className="text-faint">(blank to clear)</span>
                    </Label>
                    <Input
                      id="edit-valuedAt"
                      name="valuedAt"
                      type="date"
                      className="num mt-2"
                      defaultValue={toDateInput(holding.valuedAt)}
                      max={today()}
                    />
                    <p className="mt-1.5 text-xs text-mute">
                      Change this whenever you update the value, so the date keeps meaning
                      what it says.
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Its own panel, outside the value box, for the same reason as in
              the add dialog: it is not a value. */}
          {holding.assetClass === 'insurance' && (
            <div className="space-y-2 rounded-md border border-line bg-navy-light p-3">
              <Label htmlFor="edit-deathBenefit">
                Death benefit <span className="text-faint">(blank to clear)</span>
              </Label>
              <Input
                id="edit-deathBenefit"
                name="deathBenefit"
                type="number"
                step="any"
                min="0"
                className="num"
                defaultValue={holding.deathBenefit ?? ''}
                placeholder="—"
              />
              <p className="text-xs text-mute">
                Tracked beside your portfolio, never inside it.
              </p>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            {/* Wallet rows have no delete: the next sync would restore them. */}
            {holding.origin === 'manual' ? (
              <Button
                type="button"
                variant="ghost"
                color="destructive"
                leftIcon={<Trash2 className="size-4" />}
                loading={isRemoving}
                onClick={() => removeHolding({ id: holding.id })}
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
                Save changes
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
