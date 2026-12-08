import { describe, expect, it } from 'vitest';
import { pointerEvents, pointerRegions, type PointerLayout } from './pointer-regions';

const layout: PointerLayout = {
  workArea: { x: 0, y: 0, width: 1920, height: 1040 },
  indicator: { x: 0, y: 490, width: 24, height: 60 },
  peek: { x: 24, y: 280, width: 360, height: 480 },
};
const nowhere = { inHotZone: false, onIndicator: false, inPeek: false };

describe('pointer regions', () => {
  it('counts the thin strip at the left edge as the hot zone, top to bottom', () => {
    expect(pointerRegions({ x: 0, y: 0 }, layout, false)).toEqual({ ...nowhere, inHotZone: true });
    expect(pointerRegions({ x: 3, y: 1039 }, layout, false)).toEqual({ ...nowhere, inHotZone: true });
    expect(pointerRegions({ x: 4, y: 100 }, layout, false)).toEqual(nowhere);
  });

  it('counts the visible Indicator as both the Indicator and the hot zone', () => {
    expect(pointerRegions({ x: 12, y: 520 }, layout, true)).toEqual({ ...nowhere, inHotZone: true, onIndicator: true });
  });

  it('ignores the hidden Indicator: the dots are not there to rest on', () => {
    expect(pointerRegions({ x: 12, y: 520 }, layout, false)).toEqual(nowhere);
  });

  it('knows the Indicator ends where the Peek begins', () => {
    expect(pointerRegions({ x: 23, y: 520 }, layout, true).onIndicator).toBe(true);
    expect(pointerRegions({ x: 24, y: 520 }, layout, true)).toEqual({ ...nowhere, inPeek: true });
  });

  it('reports nothing before the Indicator page has reported where its dots are', () => {
    expect(pointerRegions({ x: 12, y: 520 }, { ...layout, indicator: null }, true)).toEqual(nowhere);
  });
});

describe('pointer events', () => {
  it('reports nothing while the pointer stays where it was', () => {
    expect(pointerEvents(nowhere, nowhere)).toEqual([]);
  });

  it('reports entering the edge, then resting on the Indicator', () => {
    const onEdge = { ...nowhere, inHotZone: true };
    expect(pointerEvents(nowhere, onEdge)).toEqual([{ type: 'hotZoneEntered' }]);
    expect(pointerEvents(onEdge, { ...onEdge, onIndicator: true })).toEqual([{ type: 'indicatorEntered' }]);
  });

  it('reports arriving in the Peek before leaving the Indicator, so the Peek is never left unheld', () => {
    const onIndicator = { inHotZone: true, onIndicator: true, inPeek: false };
    expect(pointerEvents(onIndicator, { ...nowhere, inPeek: true })).toEqual([
      { type: 'peekEntered' },
      { type: 'hotZoneLeft' },
      { type: 'indicatorLeft' },
    ]);
  });
});
