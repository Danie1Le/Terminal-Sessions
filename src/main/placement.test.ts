import { describe, expect, it } from 'vitest';
import { placement } from './placement';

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

  it('opens the 360 x 480 Peek just right of the Indicator, vertically centred', () => {
    expect(left.peek).toEqual({ x: 1944, y: 280, width: 360, height: 480 });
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

  it('opens the Peek just left of the Indicator, toward the screen centre', () => {
    expect(right.peek).toEqual({ x: 3456, y: 280, width: 360, height: 480 });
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
    expect(placement('right', below).peek).toEqual({ x: 1056, y: 223, width: 360, height: 480 });
  });

  it('rounds the Peek to whole pixels when the work area height is odd', () => {
    expect(placement('left', { x: 0, y: 0, width: 1920, height: 1041 }).peek.y).toBe(281);
  });
});
