import type { OverlayView } from '../overlay/overlay';

/** IPC channels between the main process and the Indicator window. */
export const IPC = {
  /** main -> renderer: the latest OverlayView to draw. */
  view: 'overlay:view',
  /** renderer -> main: `true` when the pointer enters the hot zone (edge strip or visible Indicator), `false` when it leaves. */
  pointerInHotZone: 'overlay:pointer-in-hot-zone',
} as const;

/** What the Indicator window's preload exposes to its page as `window.indicator`. */
export interface IndicatorApi {
  onView(listener: (view: OverlayView) => void): void;
  setPointerInHotZone(inside: boolean): void;
}
