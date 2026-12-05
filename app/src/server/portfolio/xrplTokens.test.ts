import { describe, expect, it } from 'vitest';

import {
  MAX_POOL_FRACTION,
  MIN_POOL_XRP,
  mergeTokenLines,
  poolFromAmmInfo,
  screenLine,
  summarizeScreen,
  tokenWalletRows,
  type XrpTokenLine,
  type XrpTokenMeasurement,
} from './xrplTokens';

const SOLO = '534F4C4F00000000000000000000000000000000';
const ISSUER = 'rSoLoDrZuUYgY19N4kf6bZR6nkJcHrQhZ4';

function line(overrides: Partial<XrpTokenLine> = {}): XrpTokenLine {
  return { currency: SOLO, issuer: ISSUER, balance: 1_000, frozen: false, ...overrides };
}

/** A pool comfortably past both guards for a 1,000-token holding. */
const DEEP: XrpTokenMeasurement = { xrp: 50_000, token: 1_000_000 };

describe('poolFromAmmInfo', () => {
  it('reads the XRP side from the drops string, either way round', () => {
    expect(poolFromAmmInfo({ amount: '50000000000', amount2: { value: '1000000' } })).toEqual({
      xrp: 50_000,
      token: 1_000_000,
    });
    expect(poolFromAmmInfo({ amount: { value: '1000000' }, amount2: '50000000000' })).toEqual({
      xrp: 50_000,
      token: 1_000_000,
    });
  });

  it('refuses a pool with no XRP side rather than picking one', () => {
    expect(
      poolFromAmmInfo({ amount: { value: '10' }, amount2: { value: '20' } })
    ).toBeNull();
  });

  it('refuses an empty or malformed result', () => {
    expect(poolFromAmmInfo(undefined)).toBeNull();
    expect(poolFromAmmInfo({ amount: '50000000000', amount2: { value: '0' } })).toBeNull();
    expect(poolFromAmmInfo({ amount: '0', amount2: { value: '100' } })).toBeNull();
  });
});

describe('screenLine', () => {
  it('values a holding from the pool ratio, with no price feed involved', () => {
    const holding = screenLine(line({ balance: 1_000 }), DEEP, 2);
    expect(holding.status).toBe('valued');
    expect(holding.reason).toBeNull();
    expect(holding.xrpPerToken).toBeCloseTo(0.05, 10);
    expect(holding.xrpEquivalent).toBeCloseTo(50, 10);
    expect(holding.valueUsd).toBeCloseTo(100, 10);
  });

  it('names the token from its currency code and keeps the issuer', () => {
    const holding = screenLine(line(), DEEP, null);
    expect(holding.symbol).toBe('SOLO');
    expect(holding.issuer).toBe(ISSUER);
    expect(holding.currency).toBe(SOLO);
  });

  it('keeps the quantity and drops only the dollars with no XRP quote', () => {
    const holding = screenLine(line(), DEEP, null);
    expect(holding.status).toBe('valued');
    expect(holding.xrpEquivalent).toBeCloseTo(50, 10);
    expect(holding.valueUsd).toBeNull();
  });

  it('refuses a pool below the depth floor and says how deep it is', () => {
    const holding = screenLine(line(), { xrp: 41, token: 700_000_000 }, 2);
    expect(holding.status).toBe('thin');
    expect(holding.reason).toContain('41 XRP');
    expect(holding.reason).toContain(`${MIN_POOL_XRP.toLocaleString('en-US')} XRP`);
    // The measurement survives the refusal: the ratio is shown, the value is not.
    expect(holding.xrpPerToken).toBeGreaterThan(0);
    expect(holding.xrpEquivalent).toBeNull();
    expect(holding.valueUsd).toBeNull();
  });

  it('refuses a holding that is too large a share of a deep pool', () => {
    const holding = screenLine(line({ balance: 500_000 }), DEEP, 2);
    expect(holding.status).toBe('oversized');
    expect(holding.reason).toContain('50%');
    expect(holding.valueUsd).toBeNull();
  });

  it('accepts a holding exactly at the size limit', () => {
    const atLimit = 1_000_000 * MAX_POOL_FRACTION;
    expect(screenLine(line({ balance: atLimit }), DEEP, 2).status).toBe('valued');
    expect(screenLine(line({ balance: atLimit * 1.001 }), DEEP, 2).status).toBe('oversized');
  });

  it('refuses a token with no XRP pool at all', () => {
    const holding = screenLine(line(), null, 2);
    expect(holding.status).toBe('no-pool');
    expect(holding.reason).toContain('No AMM');
    expect(holding.poolXrp).toBeNull();
  });

  it('refuses a frozen line without consulting a pool', () => {
    const holding = screenLine(line({ frozen: true }), DEEP, 2);
    expect(holding.status).toBe('frozen');
    expect(holding.reason).toContain('frozen');
    expect(holding.poolXrp).toBeNull();
    expect(holding.valueUsd).toBeNull();
  });

  it('reports an unmeasured token as unknown rather than as worthless', () => {
    const holding = screenLine(line(), 'unmeasured', 2);
    expect(holding.status).toBe('unmeasured');
    expect(holding.reason).toContain('Not measured');
    expect(holding.balance).toBe(1_000);
    expect(holding.valueUsd).toBeNull();
  });

  it('falls back to the raw code when a currency is not text', () => {
    const holding = screenLine(line({ currency: '01'.repeat(20) }), null, 2);
    expect(holding.symbol).toContain('…');
  });
});

describe('summarizeScreen', () => {
  const valued = (balance: number) => screenLine(line({ balance }), DEEP, 2);

  it('totals the valued holdings once every token has been measured', () => {
    const screen = summarizeScreen([valued(1_000), valued(2_000)], 2);
    expect(screen.valuedCount).toBe(2);
    expect(screen.unmeasuredCount).toBe(0);
    expect(screen.totalXrpEquivalent).toBeCloseTo(150, 10);
    expect(screen.totalUsd).toBeCloseTo(300, 10);
  });

  it('excludes refused holdings from the total while still listing them', () => {
    const screen = summarizeScreen(
      [valued(1_000), screenLine(line({ balance: 9e8 }), { xrp: 41, token: 7e8 }, 2)],
      2
    );
    expect(screen.tokenCount).toBe(2);
    expect(screen.valuedCount).toBe(1);
    expect(screen.totalXrpEquivalent).toBeCloseTo(50, 10);
  });

  it('withholds the total while any token is unmeasured', () => {
    const screen = summarizeScreen([valued(1_000), screenLine(line(), 'unmeasured', 2)], 2);
    expect(screen.unmeasuredCount).toBe(1);
    expect(screen.totalXrpEquivalent).toBeNull();
    expect(screen.totalUsd).toBeNull();
    // The measurable row is still shown in full.
    expect(screen.holdings[0].xrpEquivalent).toBeCloseTo(50, 10);
  });

  it('puts valued holdings first, largest first, then refusals by pool depth', () => {
    const screen = summarizeScreen(
      [
        screenLine(line({ balance: 5e8 }), { xrp: 40, token: 7e8 }, 2),
        screenLine(line(), 'unmeasured', 2),
        valued(1_000),
        screenLine(line({ balance: 5e8 }), { xrp: 4_000, token: 7e8 }, 2),
        valued(3_000),
      ],
      2
    );
    expect(screen.holdings.map((holding) => holding.status)).toEqual([
      'valued',
      'valued',
      'thin',
      'thin',
      'unmeasured',
    ]);
    expect(screen.holdings[0].balance).toBe(3_000);
    expect(screen.holdings[2].poolXrp).toBe(4_000);
  });

  it('reports the guards it applied so the page can state them', () => {
    const screen = summarizeScreen([], 2);
    expect(screen.minPoolXrp).toBe(MIN_POOL_XRP);
    expect(screen.maxPoolFractionPct).toBeCloseTo(MAX_POOL_FRACTION * 100, 10);
  });

  it('states that the priced tokens are in net worth', () => {
    expect(summarizeScreen([valued(1_000)], 2).countedInNetWorth).toBe(true);
  });

  it('carries a read failure without inventing an empty inventory', () => {
    const screen = summarizeScreen([], 2, 'XRP Ledger did not answer');
    expect(screen.error).toBe('XRP Ledger did not answer');
    expect(screen.tokenCount).toBe(0);
    expect(screen.totalXrpEquivalent).toBe(0);
  });
});

describe('tokenWalletRows', () => {
  const valued = (balance: number) => screenLine(line({ balance }), DEEP, 2);

  it('emits one XRP-equivalent row summing only the valued tokens', () => {
    const rows = tokenWalletRows(summarizeScreen([valued(1_000), valued(2_000)], 2));
    expect(rows).toHaveLength(1);
    expect(rows[0].chainAsset).toBe('xrpl:tokens');
    expect(rows[0].symbol).toBe('XRP');
    expect(rows[0].coinId).toBe('ripple');
    expect(rows[0].quantity).toBeCloseTo(150, 10);
  });

  it('adds nothing for a token that failed a guard', () => {
    const refused = summarizeScreen(
      [
        valued(1_000),
        screenLine(line({ balance: 9e8 }), { xrp: 41, token: 7e8 }, 2),
        screenLine(line({ balance: 500_000 }), DEEP, 2),
        screenLine(line(), null, 2),
        screenLine(line({ frozen: true }), DEEP, 2),
      ],
      2
    );
    expect(tokenWalletRows(refused)[0].quantity).toBeCloseTo(50, 10);
  });

  it('ships the measured part while tokens remain unmeasured', () => {
    // The load-bearing rule: withholding the row would delete real value from net
    // worth on the first sync after a restart, when the pool cache is cold.
    const partial = summarizeScreen([valued(1_000), screenLine(line(), 'unmeasured', 2)], 2);
    expect(partial.totalXrpEquivalent).toBeNull();
    const rows = tokenWalletRows(partial);
    expect(rows).toHaveLength(1);
    expect(rows[0].quantity).toBeCloseTo(50, 10);
  });

  it('emits nothing when the read itself failed, rather than a zero', () => {
    expect(tokenWalletRows(summarizeScreen([], 2, 'XRP Ledger did not answer'))).toEqual([]);
  });

  it('emits nothing when no token could be valued', () => {
    expect(tokenWalletRows(summarizeScreen([screenLine(line(), null, 2)], 2))).toEqual([]);
    expect(tokenWalletRows(summarizeScreen([], 2))).toEqual([]);
  });

  it('drops a dust total rather than clutter the holdings table', () => {
    expect(tokenWalletRows(summarizeScreen([valued(1e-9)], 2))).toEqual([]);
  });
});

describe('mergeTokenLines', () => {
  it('sums the same token held by two accounts, so the size guard sees one position', () => {
    const merged = mergeTokenLines([line({ balance: 10_000 }), line({ balance: 15_000 })]);
    expect(merged).toHaveLength(1);
    expect(merged[0].balance).toBe(25_000);
  });

  it('keeps the same code from different issuers apart', () => {
    const merged = mergeTokenLines([line(), line({ issuer: 'rOther9999999999999999999999999' })]);
    expect(merged).toHaveLength(2);
  });

  it('treats a position as frozen when any of its lines is', () => {
    const merged = mergeTokenLines([line(), line({ frozen: true })]);
    expect(merged[0].frozen).toBe(true);
  });

  it('does not mutate the lines it was given', () => {
    const original = line({ balance: 10_000 });
    mergeTokenLines([original, line({ balance: 5_000 })]);
    expect(original.balance).toBe(10_000);
  });
});
