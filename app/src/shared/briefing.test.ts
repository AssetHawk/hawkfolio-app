import { describe, expect, it } from 'vitest';

import { buildBriefing } from './briefing';
import type { CompositionEvent } from './portfolioEvents';

const SINCE = '2026-03-01T00:00:00.000Z';

function event(overrides: Partial<CompositionEvent> = {}): CompositionEvent {
  return {
    id: 'e1',
    kind: 'holding_added',
    value: 100,
    positions: 1,
    at: '2026-03-02T00:00:00.000Z',
    ...overrides,
  };
}

function line(events: CompositionEvent[]): string | null {
  return buildBriefing(events, SINCE)?.line ?? null;
}

describe('buildBriefing — composition only, never the market', () => {
  it('says nothing when nothing happened', () => {
    expect(buildBriefing([], SINCE)).toBeNull();
  });

  it('counts positions, not events', () => {
    /* One wallet connection that brought in eleven tokens is one row and
       eleven things the owner now holds. The second number is the fact. */
    expect(line([event({ kind: 'wallet_connected', positions: 11, value: 4200 })])).toBe(
      '11 positions arrived, a net +$4,200.'
    );
  });

  it('uses the singular for one position', () => {
    expect(line([event({ positions: 1, value: 250 })])).toBe('one position arrived, a net +$250.00.');
  });

  it('reports arrivals and departures in one clause each', () => {
    const result = line([
      event({ id: 'a', kind: 'holding_added', positions: 2, value: 500 }),
      event({ id: 'b', kind: 'holding_removed', positions: 1, value: -200 }),
    ]);
    expect(result).toBe('2 positions arrived and one position left, a net +$300.00.');
  });

  it('shows a negative net without inventing a plus sign', () => {
    const result = line([event({ kind: 'holding_removed', positions: 3, value: -900 })]);
    expect(result).toBe('3 positions left, a net -$900.00.');
  });

  it('drops the money entirely when any event is unpriced', () => {
    /* Null-propagating, not null-skipping: quoting the sum of the two that
       could be priced would be an undercount presented as a measurement. */
    const result = line([
      event({ id: 'a', positions: 1, value: 500 }),
      event({ id: 'b', positions: 1, value: null }),
    ]);
    expect(result).toBe('2 positions arrived.');
  });

  it('drops a sub-dollar net rather than rounding it to zero', () => {
    const result = line([
      event({ id: 'a', kind: 'holding_added', positions: 1, value: 100 }),
      event({ id: 'b', kind: 'holding_removed', positions: 1, value: -99.7 }),
    ]);
    expect(result).toBe('one position arrived and one position left.');
  });

  it('describes a pure quantity correction in its own words', () => {
    /* `positions: 0` by construction for a hand-edited quantity. Saying "0
       positions arrived" would be a sentence with a hole in it. */
    expect(line([event({ kind: 'holding_edited', positions: 0, value: 40 })])).toBe(
      'one holding was corrected, a net +$40.00.'
    );
  });

  it('pluralises corrections', () => {
    const result = line([
      event({ id: 'a', kind: 'holding_edited', positions: 0, value: 40 }),
      event({ id: 'b', kind: 'holding_edited', positions: 0, value: 60 }),
    ]);
    expect(result).toBe('2 holdings were corrected, a net +$100.00.');
  });

  it('prefers the position count over the correction wording when both happened', () => {
    const result = line([
      event({ id: 'a', kind: 'holding_added', positions: 1, value: 100 }),
      event({ id: 'b', kind: 'holding_edited', positions: 0, value: 40 }),
    ]);
    /* The correction's value is still in the net — it is a real change to what
       is held — but "one position arrived" is the headline fact. */
    expect(result).toBe('one position arrived, a net +$140.00.');
  });

  it('ignores a discovery sync that found nothing', () => {
    /* `positions_discovered` with zero means a sync lost tokens and gained
       none, or re-read the same ones. It is not an arrival. */
    expect(line([event({ kind: 'positions_discovered', positions: 0, value: null })])).toBe(
      'one holding was corrected.'
    );
  });

  it('starts lower-case and ends in a stop, because it follows a prefix', () => {
    const result = line([event()]);
    expect(result?.[0]).toBe(result?.[0]?.toLowerCase());
    expect(result?.endsWith('.')).toBe(true);
  });

  it('carries the marker it was built from, for the confirm round-trip', () => {
    expect(buildBriefing([event()], SINCE)?.sinceIso).toBe(SINCE);
  });
});
