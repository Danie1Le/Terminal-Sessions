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
import type { Rect } from './placement';

/** A screen position in DIP, as `screen.getCursorScreenPoint()` reports it. */
export interface Point {
  x: number;
  y: number;
}

/** Screen rectangles the pointer is tested against; the hot zone and Peek come from `placement`. */
export interface PointerLayout {
  /** The strip along the chosen edge that brings the hidden Indicator back. */
  hotZone: Rect;
  /** The Indicator's hit area, or null until the Indicator page has reported it. */
  indicator: Rect | null;
  /**
   * The open Peek window's bounds, or null while it is closed: a Peek that opens under a pointer
   * that hasn't moved (a click on the Done card, which it covers) is then entered at once (#60).
   */
  peek: Rect | null;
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
  const onIndicator = indicatorVisible && layout.indicator !== null && contains(layout.indicator, p);
  return { inHotZone: contains(layout.hotZone, p) || onIndicator, onIndicator, inPeek: layout.peek !== null && contains(layout.peek, p) };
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

/**
 * Whether the Indicator window should start (true) or stop (false) catching clicks, or null while that
 * stays the same. It catches them only over the shown Indicator: the hot zone is hover-only, so the
 * edge strip never takes clicks meant for a maximized app's close button or scrollbar (#18 review).
 */
export function clickCaptureChange(before: PointerRegions, after: PointerRegions): boolean | null {
  return before.onIndicator === after.onIndicator ? null : after.onIndicator;
}
