import { describe, expect, it } from 'vitest';
import { placement, type Edge } from './placement';
import { clickCaptureChange, pointerEvents, pointerRegions, type PointerLayout } from './pointer-regions';

const workArea = { x: 0, y: 0, width: 1920, height: 1040 };

/** The layout main.ts builds: hot zone and Peek from placement, the Indicator's hit area as its page reports it. */
function layoutOn(edge: Edge, indicatorX: number): PointerLayout {
  const { hotZone, peek } = placement(edge, workArea);
  return { hotZone, peek, indicator: { x: indicatorX, y: 490, width: 24, height: 60 } };
}

const layout = layoutOn('left', 0);
const nowhere = { inHotZone: false, onIndicator: false, inPeek: false };

describe('pointer regions on the right edge', () => {
  const right = layoutOn('right', 1896);

  it('counts the thin strip at the right edge as the hot zone, top to bottom', () => {
    expect(pointerRegions({ x: 1919, y: 0 }, right, false)).toEqual({ ...nowhere, inHotZone: true });
    expect(pointerRegions({ x: 1916, y: 1039 }, right, false)).toEqual({ ...nowhere, inHotZone: true });
    expect(pointerRegions({ x: 1915, y: 100 }, right, false)).toEqual(nowhere);
  });

  it('no longer counts the left edge once the Indicator has moved right', () => {
    expect(pointerRegions({ x: 0, y: 100 }, right, false)).toEqual(nowhere);
  });

  it('knows the Indicator ends where the Peek begins, to its left', () => {
    expect(pointerRegions({ x: 1896, y: 520 }, right, true)).toEqual({ ...nowhere, inHotZone: true, onIndicator: true });
    expect(pointerRegions({ x: 1895, y: 520 }, right, true)).toEqual({ ...nowhere, inPeek: true });
  });

  it('counts the whole large Peek, half the screen wide and nearly full height, and nothing past it (#29)', () => {
    // The Peek spans x 936-1895 and y 16-1023: 960 wide, 1008 tall with a 16 px margin above and below.
    for (const corner of [{ x: 936, y: 16 }, { x: 1895, y: 16 }, { x: 936, y: 1023 }, { x: 1895, y: 1023 }]) {
      expect(pointerRegions(corner, right, false).inPeek).toBe(true);
    }
    for (const past of [{ x: 935, y: 520 }, { x: 1000, y: 15 }, { x: 1000, y: 1024 }]) {
      expect(pointerRegions(past, right, false).inPeek).toBe(false);
    }
  });
});

describe('pointer regions on the left edge', () => {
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

describe('click capture', () => {
  const right = layoutOn('right', 1896);
  const at = (x: number, y: number, indicatorVisible: boolean) => pointerRegions({ x, y }, right, indicatorVisible);

  it('leaves the hot zone click-through, so the corner close button and scrollbars under it still get clicks', () => {
    expect(clickCaptureChange(nowhere, at(1919, 0, false))).toBeNull();
    expect(clickCaptureChange(nowhere, at(1919, 0, true))).toBeNull();
    expect(clickCaptureChange(at(1919, 0, true), at(1917, 300, true))).toBeNull();
  });

  it('catches clicks over the shown Indicator, and lets them through again once the pointer leaves it', () => {
    const onIndicator = at(1906, 520, true);
    expect(clickCaptureChange(at(1919, 100, true), onIndicator)).toBe(true);
    expect(clickCaptureChange(onIndicator, at(1919, 100, true))).toBe(false);
    expect(clickCaptureChange(onIndicator, at(1800, 520, true))).toBe(false);
  });

  it('lets clicks through where the hidden Indicator would be, and once it hides under the pointer', () => {
    expect(clickCaptureChange(nowhere, at(1906, 520, false))).toBeNull();
    expect(clickCaptureChange(at(1906, 520, true), at(1906, 520, false))).toBe(false);
  });

  it('reports nothing while the pointer rests on the Indicator, so the window is not switched every sample', () => {
    expect(clickCaptureChange(at(1906, 520, true), at(1910, 530, true))).toBeNull();
  });
});
