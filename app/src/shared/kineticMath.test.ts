import { describe, expect, it } from 'vitest';

import { countKineticMarkets, kineticNetUsd, priceFlareFootprint } from './portfolio';
import type { FlareFootprint, KineticOverview } from './portfolio';

function overview(positions: unknown[]): KineticOverview {
  return { positions } as unknown as KineticOverview;
}

describe('kineticNetUsd', () => {
  it('nets borrowings off deposits, because the borrowed tokens are in the wallet', () => {
    /* Borrow 40 against 100 supplied and you have 100 lent out plus 40 sitting
       in the wallet — which the chain sweep already counts. Only the 60 belongs
       to lending, or the same 40 is claimed twice. */
    expect(kineticNetUsd(overview([{ suppliedUsd: 100, borrowedUsd: 40 }]))).toBe(60);
  });

  it('sums across addresses', () => {
    expect(
      kineticNetUsd(
        overview([
          { suppliedUsd: 100, borrowedUsd: 0 },
          { suppliedUsd: 250, borrowedUsd: 50 },
        ])
      )
    ).toBe(300);
  });

  it('is zero when lending was not read, rather than throwing', () => {
    expect(kineticNetUsd(null)).toBe(0);
    expect(kineticNetUsd(undefined)).toBe(0);
  });

  it('can go negative, and says so', () => {
    /* Only reachable if a borrow outruns its collateral's value — a position
       that is already liquidatable. Clamping it to zero would hide exactly the
       case worth seeing. */
    expect(kineticNetUsd(overview([{ suppliedUsd: 10, borrowedUsd: 25 }]))).toBe(-15);
  });
});

describe('countKineticMarkets', () => {
  it('counts distinct kTokens, so two wallets in one market are one market', () => {
    const data = overview([
      { groups: [{ rows: [{ kToken: '0xa' }, { kToken: '0xb' }] }] },
      { groups: [{ rows: [{ kToken: '0xa' }] }] },
    ]);
    expect(countKineticMarkets(data)).toBe(2);
  });

  it('counts across isolated market groups', () => {
    const data = overview([
      { groups: [{ rows: [{ kToken: '0xa' }] }, { rows: [{ kToken: '0xc' }] }] },
    ]);
    expect(countKineticMarkets(data)).toBe(2);
  });

  it('is zero when lending was not read', () => {
    expect(countKineticMarkets(null)).toBe(0);
  });
});

describe('priceFlareFootprint with lending', () => {
  const footprint = { flr: 1000, poolFlr: 0, rflr: 0, fxrp: 0 } as FlareFootprint;

  it('adds lending dollars straight on, because they arrive priced', () => {
    expect(priceFlareFootprint(footprint, 0.02, null, 250)).toBe(270);
  });

  it('defaults to no lending, so callers that predate it are unchanged', () => {
    expect(priceFlareFootprint(footprint, 0.02, null)).toBe(20);
  });

  it('still refuses a total when FLR has no price, lending or not', () => {
    /* A total that silently omits one asset is worse than no total: nothing on
       screen would say it was short. */
    expect(priceFlareFootprint(footprint, null, null, 250)).toBeNull();
  });
});
