import { describe, expect, it } from 'vitest';

import { arcDash, arcTransition, RING_EASE, SWEEP_MS, TWEEN_MS } from '@/client/lib/ringMotion';

const R = 100;
const CIRC = 2 * Math.PI * R;

describe('arcDash', () => {
  it('reports the circle it was measured against', () => {
    expect(arcDash(R, 0, 0.5).circumference).toBeCloseTo(CIRC);
  });

  it('takes the gap out of the arc, never out of the offset', () => {
    /* The whole point: a segment starting a quarter of the way round is offset by
       exactly a quarter of the circumference, regardless of how the gap shortens
       its stroke. Otherwise gaps would accumulate and the angles would lie. */
    const dash = arcDash(R, 0.25, 0.5);
    expect(dash.dashoffset).toBeCloseTo(-CIRC * 0.25);
    expect(dash.length).toBeCloseTo(CIRC * 0.5 - 5);
  });

  it('caps the gap at 5 units for a wide arc', () => {
    expect(arcDash(R, 0, 1).length).toBeCloseTo(CIRC - 5);
  });

  it('scales the gap down rather than eating a narrow arc', () => {
    // 2% of the circle is ~12.6 units; a flat 5 would swallow 40% of it.
    const dash = arcDash(R, 0, 0.02);
    const full = CIRC * 0.02;
    expect(dash.length).toBeCloseTo(full * 0.7);
  });

  it('keeps a hairline for a vanishingly small arc instead of inverting', () => {
    const dash = arcDash(R, 0, 0);
    expect(dash.length).toBe(0.8);
    expect(dash.dasharray).toBe(`0.8 ${CIRC - 0.8}`);
  });

  it('offers a zero-length state to sweep out of', () => {
    expect(arcDash(R, 0.3, 0.4).emptyDasharray).toBe(`0 ${CIRC}`);
  });

  it('never emits a negative remainder', () => {
    // A span of 1 with a tiny radius: the gap floor could overshoot.
    expect(arcDash(0.1, 0, 1).dasharray.split(' ')[1]).toBe('0');
  });
});

describe('arcTransition', () => {
  it('staggers the entrance sweep', () => {
    const css = arcTransition({ phase: 'sweep', reduced: false, delay: 240 });
    expect(css).toContain(`stroke-dasharray ${SWEEP_MS}ms ${RING_EASE} 240ms`);
  });

  it('does not move the leading edge during an entrance', () => {
    // The offset is already final while sweeping; only the length grows.
    expect(arcTransition({ phase: 'sweep', reduced: false })).not.toContain('stroke-dashoffset');
  });

  it('tweens both length and leading edge once live', () => {
    const css = arcTransition({ phase: 'live', reduced: false });
    expect(css).toContain(`stroke-dasharray ${TWEEN_MS}ms ${RING_EASE}`);
    expect(css).toContain(`stroke-dashoffset ${TWEEN_MS}ms ${RING_EASE}`);
  });

  it('drops the stagger once live, so a change moves every arc together', () => {
    const css = arcTransition({ phase: 'live', reduced: false, delay: 600 });
    expect(css).not.toContain('600ms');
  });

  it('snaps geometry under reduced motion', () => {
    const css = arcTransition({ phase: 'live', reduced: true, delay: 300 });
    expect(css).not.toContain('stroke-dasharray');
    expect(css).not.toContain('stroke-dashoffset');
  });

  it('keeps hover feedback under reduced motion', () => {
    // A response to the reader's own pointer is not unsolicited motion.
    const css = arcTransition({ phase: 'live', reduced: true });
    expect(css).toContain('stroke-width');
    expect(css).toContain('opacity');
  });
});
