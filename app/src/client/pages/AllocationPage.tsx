import { useQuery } from '@tanstack/react-query';
import { modelenceQuery } from '@modelence/react-query';
import { Layers, PieChart } from 'lucide-react';
import { Link } from 'react-router-dom';
import Page from '@/client/components/Page';
import { AllocationRing } from '@/client/components/portfolio/AllocationRing';
import { ASSET_CLASS_META } from '@/client/lib/assetClasses';
import { formatShare } from '@/client/lib/format';
import { useMoney } from '@/client/lib/currency';
import type { PortfolioSnapshot } from '@/shared/portfolio';

export default function AllocationPage() {
  const money = useMoney();
  const { data, isLoading, error } = useQuery({
    ...modelenceQuery<PortfolioSnapshot>('portfolio.getPortfolio', {}),
    refetchInterval: 90_000,
  });

  const priced = data?.byClass.filter((slice) => slice.value > 0) ?? [];
  const heaviest = priced.reduce<typeof priced[number] | null>(
    (top, slice) => (top === null || slice.share > top.share ? slice : top),
    null
  );

  return (
    <Page seo={{ title: 'Allocation' }}>
      <div className="flex flex-col gap-6">
        <div className="animate-rise">
          <h1 className="text-2xl font-bold text-bone sm:text-[28px]">Allocation</h1>
          <p className="mt-1 max-w-xl text-sm text-mute">
            One ring for the classes, one for the positions inside them. Sweep is value — open a
            class to give it the whole circle.
          </p>
        </div>

        {error && (
          <div className="animate-fade-in rounded-lg border border-loss-deep bg-loss/10 px-4 py-3 text-sm text-loss">
            {(error as Error).message}
          </div>
        )}

        {isLoading && <div className="h-[520px] animate-pulse rounded-xl border border-line bg-navy" />}

        {data && data.holdings.length === 0 && <NothingTracked />}

        {data && data.holdings.length > 0 && (
          <section className="animate-rise rounded-xl border border-line bg-navy p-5 sm:p-6">
            <div className="mb-5 flex flex-wrap items-end justify-between gap-6 border-b border-line pb-5">
              <div>
                <span className="text-xs font-medium text-faint">
                  Priced value
                </span>
                <p className="num mt-1.5 text-3xl font-semibold leading-none text-bone sm:text-4xl">
                  {money(data.totals.value, { compact: true })}
                </p>
              </div>

              {heaviest && (
                <div className="text-right">
                  <span className="text-xs font-medium text-faint">
                    Largest class
                  </span>
                  <p className="mt-1.5 flex items-center justify-end gap-2 text-bone">
                    <span
                      className="size-2.5 rounded-sm"
                      style={{ backgroundColor: ASSET_CLASS_META[heaviest.assetClass].hex }}
                      aria-hidden="true"
                    />
                    {ASSET_CLASS_META[heaviest.assetClass].label}
                    <span className="num text-bone-dim">{formatShare(heaviest.share)}</span>
                  </p>
                </div>
              )}
            </div>

            <AllocationRing slices={data.byClass} holdings={data.holdings} />
          </section>
        )}
      </div>
    </Page>
  );
}

function NothingTracked() {
  return (
    <section className="animate-rise flex flex-col items-center justify-center rounded-xl border border-dashed border-line bg-navy/60 px-6 py-16 text-center">
      <span className="flex size-12 items-center justify-center rounded-lg border border-gold-deep bg-gold/10 text-gold">
        <PieChart className="size-5" aria-hidden="true" />
      </span>
      <h2 className="mt-5 text-lg font-semibold text-bone">Nothing to sweep</h2>
      <p className="mt-2 max-w-sm text-sm text-mute">
        The ring turns each holding's value into an angle, so it needs at least one position with a
        price.
      </p>
      <Link
        to="/"
        className="mt-6 flex items-center gap-2 rounded-md border border-gold-deep bg-gold/10 px-4 py-2 text-sm text-gold transition-colors hover:bg-gold/20"
      >
        <Layers className="size-4" aria-hidden="true" />
        Add a holding
      </Link>
    </section>
  );
}
