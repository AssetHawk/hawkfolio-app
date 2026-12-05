import { useCallback, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { modelenceMutation, createQueryKey } from '@modelence/react-query';
import { Plus } from 'lucide-react';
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
import { Switch } from '@/client/components/ui/Switch';
import { ASSET_CLASS_META } from '@/client/lib/assetClasses';
import { today } from '@/client/lib/format';
import { cn } from '@/client/lib/utils';
import { ASSET_CLASSES, isLumpSumClass, type AssetClass } from '@/shared/portfolio';

/** Live feeds exist for these classes only; the rest are manual-priced. */
const LIVE_CAPABLE: AssetClass[] = ['crypto', 'stock'];

export function AddHoldingDialog() {
  const [open, setOpen] = useState(false);
  const [assetClass, setAssetClass] = useState<AssetClass>('crypto');
  const [live, setLive] = useState(true);
  const queryClient = useQueryClient();

  const liveAllowed = LIVE_CAPABLE.includes(assetClass);
  const useLive = liveAllowed && live;
  /*
   * A house has no quantity and no price per unit — it has a value. This flag
   * is the only difference between the two versions of this form, and it
   * changes labels and hides one field rather than branching into a second
   * dialog: the submitted row is exactly the same shape either way.
   */
  const lumpSum = isLumpSumClass(assetClass);

  const { mutate: addHolding, isPending } = useMutation({
    ...modelenceMutation('portfolio.addHolding'),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: createQueryKey('portfolio.getPortfolio', {}) });
      queryClient.invalidateQueries({ queryKey: createQueryKey('portfolio.getGallery', {}) });
      queryClient.invalidateQueries({ queryKey: ['portfolio.getHistory'] });
      toast.success('Holding added');
      setOpen(false);
    },
    onError: (error: unknown) => {
      toast.error((error as Error).message || 'Could not add holding');
    },
  });

  const selectClass = useCallback((next: AssetClass) => {
    setAssetClass(next);
    setLive(LIVE_CAPABLE.includes(next));
  }, []);

  const handleSubmit = useCallback(
    (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);

      const symbol = String(data.get('symbol') ?? '').trim();
      // Pinned to 1 for a lump sum, so value = quantity x price still holds and
      // nothing downstream has to know this row is different.
      const quantity = lumpSum ? 1 : Number(data.get('quantity'));
      const rawUnitCost = String(data.get('unitCost') ?? '').trim();
      const rawManualPrice = String(data.get('manualPrice') ?? '').trim();
      const valuedAt = String(data.get('valuedAt') ?? '').trim();
      const rawDeathBenefit = String(data.get('deathBenefit') ?? '').trim();

      if (!symbol) return toast.error(lumpSum ? 'Give it a name' : 'Enter a ticker or collection');
      if (!Number.isFinite(quantity) || quantity <= 0) return toast.error('Enter a quantity above 0');
      if (!useLive && !Number.isFinite(Number(rawManualPrice))) {
        return toast.error(lumpSum ? 'Enter what it is worth' : 'Enter a price per unit');
      }

      addHolding({
        assetClass,
        symbol,
        name: String(data.get('name') ?? '').trim() || undefined,
        quantity,
        unitCost: rawUnitCost === '' ? undefined : Number(rawUnitCost),
        priceMode: useLive ? 'live' : 'manual',
        manualPrice: useLive ? undefined : Number(rawManualPrice),
        valuedAt: useLive || valuedAt === '' ? undefined : valuedAt,
        deathBenefit: rawDeathBenefit === '' ? undefined : Number(rawDeathBenefit),
      });
    },
    [addHolding, assetClass, lumpSum, useLive]
  );

  const meta = ASSET_CLASS_META[assetClass];

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button color="primary" leftIcon={<Plus className="size-4" />} onClick={() => setOpen(true)}>
        Add holding
      </Button>

      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="font-display text-xl">Add a holding</DialogTitle>
          <DialogDescription>
            Every asset class lands in the same ledger — that's what makes the totals mean
            something.
          </DialogDescription>
        </DialogHeader>

        <form className="space-y-4" onSubmit={handleSubmit}>
          <div className="space-y-2">
            <Label>Asset class</Label>
            {/* Four across on anything but the narrowest phone; seven classes
                wrap to two rows, which keeps each target finger-sized rather
                than shrinking them all to fit one line. */}
            <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
              {ASSET_CLASSES.map((option) => {
                const optionMeta = ASSET_CLASS_META[option];
                const Icon = optionMeta.icon;
                const active = option === assetClass;
                return (
                  <button
                    key={option}
                    type="button"
                    onClick={() => selectClass(option)}
                    aria-pressed={active}
                    className={cn(
                      'flex cursor-pointer flex-col items-center gap-1.5 rounded-md border px-2 py-2.5 text-xs transition-all duration-200',
                      active
                        ? 'border-line-bright bg-navy-lift text-bone'
                        : 'border-line bg-navy-light text-mute hover:border-line-bright hover:text-bone-dim'
                    )}
                    style={active ? { borderColor: optionMeta.hex } : undefined}
                  >
                    <Icon
                      className="size-4"
                      style={{ color: active ? optionMeta.hex : undefined }}
                      aria-hidden="true"
                    />
                    {optionMeta.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className={cn('grid gap-3', lumpSum ? 'grid-cols-1' : 'grid-cols-2')}>
            <div className="space-y-2">
              <Label htmlFor="symbol">{meta.symbolLabel}</Label>
              {/*
                The brand kit's no-ALL-CAPS rule governs *copy*. A ticker is
                data — BTC and AAPL are uppercase by convention, not styling —
                so this input keeps `uppercase` to mirror how it's stored. A
                property's name is copy, so it does not.
              */}
              <Input
                id="symbol"
                name="symbol"
                className={cn('num', !lumpSum && 'uppercase')}
                placeholder={meta.symbolHint}
                autoComplete="off"
                required
              />
            </div>
            {/* No quantity for a lump sum. Asking "how many houses" and taking
                1 as the answer is a question with no information in it. */}
            {!lumpSum && (
              <div className="space-y-2">
                <Label htmlFor="quantity">Quantity</Label>
                <Input
                  id="quantity"
                  name="quantity"
                  type="number"
                  step="any"
                  min="0"
                  className="num"
                  placeholder="1.5"
                  required
                />
              </div>
            )}
          </div>

          {!lumpSum && (
            <div className="space-y-2">
              <Label htmlFor="name">
                Name <span className="text-faint">(optional)</span>
              </Label>
              <Input id="name" name="name" placeholder="Ethereum" autoComplete="off" />
            </div>
          )}

          <div className="rounded-md border border-line bg-navy-light p-3">
            {/* The live/manual switch is meaningless where no feed could ever
                exist. For the off-chain classes the panel is just the value
                fields, with no toggle implying a feed is coming. */}
            {!lumpSum && (
              <div className="flex items-center justify-between gap-3">
                <div>
                  <Label htmlFor="live-price" className="text-bone">
                    Live price
                  </Label>
                  <p className="mt-0.5 text-xs text-mute">
                    {liveAllowed
                      ? assetClass === 'crypto'
                        ? 'Pulled from CoinGecko on each refresh.'
                        : 'Pulled from Twelve Data (needs an API key).'
                      : `No live feed for ${meta.label.toLowerCase()} yet — set a price manually.`}
                  </p>
                </div>
                <Switch
                  id="live-price"
                  checked={useLive}
                  disabled={!liveAllowed}
                  onCheckedChange={(checked: boolean) => setLive(checked)}
                />
              </div>
            )}

            {!useLive && (
              <div className={cn('space-y-2 animate-fade-in', !lumpSum && 'mt-3')}>
                <Label htmlFor="manualPrice">
                  {/* Named exactly on a policy: the surrender value is the part
                      you own and can borrow against, and it is nothing like the
                      payout. Calling it "what it is worth" would invite someone
                      to type the cover here and inflate their net worth. */}
                  {assetClass === 'insurance'
                    ? 'Cash surrender value (USD)'
                    : lumpSum
                      ? 'What it is worth now (USD)'
                      : 'Price per unit (USD)'}
                </Label>
                <Input
                  id="manualPrice"
                  name="manualPrice"
                  type="number"
                  step="any"
                  min="0"
                  className="num"
                  placeholder={lumpSum ? '450000' : '1200'}
                />

                {/*
                  The date is the whole reason a hand-valued asset can be
                  trusted. Nothing here refreshes on its own, so without it the
                  app would show a figure from an unknown point in the past as
                  if it were today's — which is exactly the kind of invented
                  number it refuses to print anywhere else. Defaulted to today,
                  since that is true for most people entering one.
                */}
                <div className="pt-1">
                  <Label htmlFor="valuedAt">Valued on</Label>
                  <Input
                    id="valuedAt"
                    name="valuedAt"
                    type="date"
                    className="num mt-2"
                    defaultValue={today()}
                    max={today()}
                  />
                  <p className="mt-1.5 text-xs text-mute">
                    Shown beside the value, so you can tell at a glance when it was last a real
                    number.
                  </p>
                </div>
              </div>
            )}
          </div>

          {/*
            Its own panel, outside the value box, because it is not a value.
            The payout goes to whoever you named, after you are gone — it is
            not money you hold, so it is kept visually apart from the figure
            that feeds net worth rather than sitting one field below it.
          */}
          {assetClass === 'insurance' && (
            <div className="animate-fade-in space-y-2 rounded-md border border-line bg-navy-light p-3">
              <Label htmlFor="deathBenefit">
                Death benefit <span className="text-faint">(optional)</span>
              </Label>
              <Input
                id="deathBenefit"
                name="deathBenefit"
                type="number"
                step="any"
                min="0"
                className="num"
                placeholder="500000"
              />
              <p className="text-xs text-mute">
                Paid to your beneficiaries, not to you. Tracked separately and never added to
                net worth.
              </p>
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor="unitCost">
              {lumpSum ? 'What you paid' : 'Cost per unit'}{' '}
              <span className="text-faint">(optional — enables gain/loss)</span>
            </Label>
            <Input
              id="unitCost"
              name="unitCost"
              type="number"
              step="any"
              min="0"
              className="num"
              placeholder="1800"
            />
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" color="primary" loading={isPending}>
              Add holding
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
