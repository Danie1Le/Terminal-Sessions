import type { Edge } from '../main/placement';
import type { OverlayView } from '../overlay/overlay';

/** A rectangle in CSS pixels, relative to the page's window. */
export interface PageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** IPC channels between the main process and the overlay's pages. */
export const IPC = {
  /** main -> Indicator page: the latest OverlayView to draw. */
  view: 'overlay:view',
  /** main -> Indicator page: which screen edge ('left' | 'right') to draw the Indicator against (#18). */
  edge: 'overlay:edge',
  /**
   * Indicator page -> main: where the Indicator's hit area is (a PageRect), whenever its layout
   * changes. The main process hit-tests the cursor against it (main/pointer-regions.ts).
   */
  indicatorRect: 'overlay:indicator-rect',
  /** claude.ai preload in the Peek -> main: `true` when the text box holds no unsent text. */
  draftEmpty: 'peek:draft-empty',
} as const;

/** What the Indicator window's preload exposes to its page as `window.indicator`. */
export interface IndicatorApi {
  onView(listener: (view: OverlayView) => void): void;
  onEdge(listener: (edge: Edge) => void): void;
  setIndicatorRect(rect: PageRect): void;
}
