import { describe, expect, it } from 'vitest';

import { chipCopy } from './compositionChip';
import type { CompositionEvent, CompositionKind } from '@/shared/portfolioEvents';

function event(
  kind: CompositionKind,
  value: number | null,
  positions: number
): CompositionEvent {
  return { id: 'a'.repeat(24), kind, value, positions, at: new Date().toISOString() };
}

describe('chipCopy', () => {
  it('names an arrival as added, in gain', () => {
    expect(chipCopy(event('holding_added', 2340, 1))).toEqual({
      text: '+$2,340 added',
      tone: 'gain',
    });
  });

  it('names a departure as removed, in loss, without a double negative', () => {
    const copy = chipCopy(event('wallet_disconnected', -1120, 3));
    expect(copy).toEqual({ text: '$1,120 removed', tone: 'loss' });
    expect(copy?.text).not.toContain('-');
  });

  it('names a hand-edit as corrected rather than added', () => {
    expect(chipCopy(event('holding_edited', 40, 0))?.text).toBe('+$40.00 corrected');
  });

  it('names a downward hand-edit as corrected too', () => {
    expect(chipCopy(event('holding_edited', -40, 0))).toEqual({
      text: '$40.00 corrected',
      tone: 'loss',
    });
  });

  it('counts positions when nothing could be priced', () => {
    expect(chipCopy(event('positions_discovered', null, 2))?.text).toBe('2 positions added');
  });

  it('uses the singular for one unpriced position', () => {
    expect(chipCopy(event('positions_discovered', null, 1))?.text).toBe('1 position added');
  });

  it('counts positions rather than claiming zero dollars', () => {
    expect(chipCopy(event('positions_discovered', 0, 2))?.text).toBe('2 positions added');
  });

  it('says nothing when there is nothing to say', () => {
    expect(chipCopy(event('positions_discovered', null, 0))).toBeNull();
    expect(chipCopy(event('positions_discovered', 0, 0))).toBeNull();
  });

  it('stays in sentence case', () => {
    for (const kind of ['holding_added', 'exchange_disconnected', 'holding_edited'] as const) {
      const text = chipCopy(event(kind, -50, 1))?.text ?? '';
      expect(text).toBe(text.replace(/\b[A-Z][a-z]/g, (m) => m.toLowerCase()));
    }
  });
});

describe('chipCopy — display currency', () => {
  const eur = { currency: 'EUR' as const, rate: 0.5, fetchedAt: new Date().toISOString() };

  it('converts the amount and carries the symbol', () => {
    expect(chipCopy(event('holding_added', 2340, 1), eur)).toEqual({
      text: '+€1,170 added',
      tone: 'gain',
    });
  });

  it('refuses a broken rate rather than relabelling dollars', () => {
    const broken = { currency: 'EUR' as const, rate: null, fetchedAt: null };
    expect(chipCopy(event('holding_added', 2340, 1), broken)?.text).toBe('+— added');
  });

  it('leaves the copy in dollars when no rate is handed in', () => {
    expect(chipCopy(event('holding_added', 2340, 1))?.text).toBe('+$2,340 added');
  });

  it('still counts positions when there is no money to convert', () => {
    expect(chipCopy(event('positions_discovered', null, 2), eur)?.text).toBe('2 positions added');
  });
});
