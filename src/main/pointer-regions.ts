/**
 * Where the pointer is, in overlay terms, worked out from the cursor's screen position.
 *
 * Why not DOM mouseenter/mouseleave: the Indicator window switches between click-through and
 * clickable as the pointer comes and goes, and on Windows each switch can fire a mouseleave while
 * the pointer hasn't moved, which cancelled the Peek's 300 ms hover (#4 hands-on test). The claude.ai
 * view swallows DOM pointer events too. So the main process polls the cursor and hit-tests it here.
 * Pure, so it is tested apart from Electron.
 */
import type { OverlayEvent } from '../overlay/overlay';

/** A screen position in DIP, as `screen.getCursorScreenPoint()` reports it. */
export interface Point {
  x: number;
  y: number;
}

/** A screen rectangle in DIP; `x`/`y` is its top-left corner. */
export interface Rect extends Point {
  width: number;
  height: number;
}

/** Width of the strip at the screen's left edge that brings the hidden Indicator back. */
export const EDGE_STRIP_WIDTH = 4;

/** Screen rectangles the pointer is tested against. */
export interface PointerLayout {
  /** The primary display's work area: the edge strip runs down its left side. */
  workArea: Rect;
  /** The Indicator's hit area, or null until the Indicator page has reported it. */
  indicator: Rect | null;
  /** The Peek window's bounds (Peek events are ignored while it is closed). */
  peek: Rect;
}

/** Which overlay regions the pointer is in at one sample. */
export interface PointerRegions {
  /** On the edge strip, or on the visible Indicator. */
  inHotZone: boolean;
  /** On the Indicator's hit area while the Indicator is visible. */
  onIndicator: boolean;
  /** Inside the Peek window's bounds. */
  inPeek: boolean;
}

function contains(rect: Rect, p: Point): boolean {
  return p.x >= rect.x && p.x < rect.x + rect.width && p.y >= rect.y && p.y < rect.y + rect.height;
}

/** Which overlay regions the pointer is in. The Indicator only counts while it is visible. */
export function pointerRegions(p: Point, layout: PointerLayout, indicatorVisible: boolean): PointerRegions {
  const edgeStrip = { ...layout.workArea, width: EDGE_STRIP_WIDTH };
  const onIndicator = indicatorVisible && layout.indicator !== null && contains(layout.indicator, p);
  return { inHotZone: contains(edgeStrip, p) || onIndicator, onIndicator, inPeek: contains(layout.peek, p) };
}

/** The Overlay events a pointer move can produce; none of them carries data beyond its type. */
export type PointerOverlayEvent = Extract<
  OverlayEvent,
  { type: 'hotZoneEntered' | 'hotZoneLeft' | 'indicatorEntered' | 'indicatorLeft' | 'peekEntered' | 'peekLeft' }
>;

/**
 * The Overlay events for a move between two samples. Arrivals come before departures, so moving
 * from the Indicator into the Peek never leaves the Peek momentarily unheld.
 */
export function pointerEvents(before: PointerRegions, after: PointerRegions): PointerOverlayEvent[] {
  const changes: [boolean, boolean, PointerOverlayEvent['type'], PointerOverlayEvent['type']][] = [
    [before.inPeek, after.inPeek, 'peekEntered', 'peekLeft'],
    [before.inHotZone, after.inHotZone, 'hotZoneEntered', 'hotZoneLeft'],
    [before.onIndicator, after.onIndicator, 'indicatorEntered', 'indicatorLeft'],
  ];
  const entered = changes.filter(([was, is]) => !was && is).map(([, , enter]) => enter);
  const left = changes.filter(([was, is]) => was && !is).map(([, , , leave]) => leave);
  return [...entered, ...left].map((type) => ({ type }));
}
