import { describe, expect, it } from 'vitest';
import { fitWindow, placement } from './placement';

// A 1920 x 1080 primary display with a 40 px taskbar, placed right of a second monitor.
const workArea = { x: 1920, y: 0, width: 1920, height: 1040 };

describe('placement on the left edge', () => {
  const left = placement('left', workArea);

  it('puts the Indicator window, with room for the Done card, against the left edge, full height', () => {
    expect(left.indicatorWindow).toEqual({ x: 1920, y: 0, width: 320, height: 1040 });
  });

  it('makes the 4 px strip at the left edge the hot zone', () => {
    expect(left.hotZone).toEqual({ x: 1920, y: 0, width: 4, height: 1040 });
  });

  it('opens a half-width, nearly full-height Peek just right of the Indicator, vertically centred', () => {
    expect(left.peek).toEqual({ x: 1944, y: 16, width: 960, height: 1008 });
  });
});

describe('placement on the right edge', () => {
  const right = placement('right', workArea);

  it('puts the Indicator window, with room for the Done card, against the right edge, full height', () => {
    expect(right.indicatorWindow).toEqual({ x: 3520, y: 0, width: 320, height: 1040 });
  });

  it('makes the 4 px strip at the right edge the hot zone', () => {
    expect(right.hotZone).toEqual({ x: 3836, y: 0, width: 4, height: 1040 });
  });

  it('opens a half-width, nearly full-height Peek just left of the Indicator, toward the screen centre', () => {
    // 50% of 1920 = 960; 1040 - 16 top - 16 bottom = 1008; 3840 - 24 (Indicator) - 960 = 2856.
    expect(right.peek).toEqual({ x: 2856, y: 16, width: 960, height: 1008 });
  });
});

describe('placement', () => {
  it('records the edge it placed for', () => {
    expect(placement('left', workArea).edge).toBe('left');
    expect(placement('right', workArea).edge).toBe('right');
  });

  it('follows a work area that does not start at the top, like one below a macOS menu bar', () => {
    const below = { x: 0, y: 25, width: 1440, height: 875 };

    expect(placement('right', below).indicatorWindow).toEqual({ x: 1120, y: 25, width: 320, height: 875 });
    // 50% of 1440 = 720; 875 - 32 = 843, starting 16 below the menu bar; 1440 - 24 - 720 = 696.
    expect(placement('right', below).peek).toEqual({ x: 696, y: 41, width: 720, height: 843 });
  });

  it('follows a work area left of and above the main one (negative origin)', () => {
    const upperLeft = { x: -1280, y: -200, width: 1280, height: 1000 };

    expect(placement('left', upperLeft).peek).toEqual({ x: -1256, y: -184, width: 640, height: 968 });
    expect(placement('right', upperLeft).peek).toEqual({ x: -664, y: -184, width: 640, height: 968 });
  });

  it('keeps the Peek at least 420 wide when half the work area is less', () => {
    expect(placement('right', { x: 0, y: 0, width: 800, height: 600 }).peek).toEqual({ x: 356, y: 16, width: 420, height: 568 });
  });

  it('caps the Peek at 960 wide on a very wide work area', () => {
    expect(placement('right', { x: 0, y: 0, width: 3840, height: 2120 }).peek).toEqual({ x: 2856, y: 16, width: 960, height: 2088 });
  });

  it('shrinks the Peek to fit beside the Indicator on a tiny work area, never covering it or spilling off', () => {
    const tiny = { x: 100, y: 50, width: 400, height: 300 };

    // 400 - 24 = 376 is all the room beside the Indicator, under the 420 minimum.
    expect(placement('left', tiny).peek).toEqual({ x: 124, y: 66, width: 376, height: 268 });
    expect(placement('right', tiny).peek).toEqual({ x: 100, y: 66, width: 376, height: 268 });
  });

  it('rounds the Peek to whole pixels when the work area width is odd', () => {
    expect(placement('right', { x: 0, y: 0, width: 1001, height: 700 }).peek).toEqual({ x: 476, y: 16, width: 501, height: 668 });
  });
});

describe('fitWindow (Settings, hooks consent)', () => {
  it('shrinks a window taller than a 1366x768 display to its work area, less a margin each side', () => {
    expect(fitWindow({ width: 520, height: 800 }, { x: 0, y: 0, width: 1366, height: 728 })).toEqual({ width: 520, height: 696 });
  });

  it('keeps a window that fits as it is', () => {
    expect(fitWindow({ width: 520, height: 800 }, { x: 0, y: 0, width: 1920, height: 1040 })).toEqual({ width: 520, height: 800 });
  });

  it('keeps exactly the size when it fits with the margin to spare', () => {
    expect(fitWindow({ width: 520, height: 800 }, { x: 0, y: 0, width: 552, height: 832 })).toEqual({ width: 520, height: 800 });
  });

  it('shrinks the width too on a narrow work area', () => {
    expect(fitWindow({ width: 520, height: 800 }, { x: 0, y: 0, width: 400, height: 300 })).toEqual({ width: 368, height: 268 });
  });
});
