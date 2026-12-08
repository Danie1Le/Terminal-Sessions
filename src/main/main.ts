import { performance } from 'node:perf_hooks';
import { app, screen, type Tray } from 'electron';
import { createOverlay, type OverlayEvent } from '../overlay/overlay';
import { IPC, type PageRect } from '../shared/ipc';
import { createIndicatorWindow } from './indicator-window';
import { onRectFrom } from './ipc-input';
import { createPeekWindow } from './peek-window';
import { pointerEvents, pointerRegions, type PointerRegions } from './pointer-regions';
import { createTray } from './tray';

/**
 * How often the cursor is hit-tested against the overlay. Keep it well under PEEK_CLOSE_GRACE_MS
 * (overlay.ts), or moving from the Indicator into the Peek can close it before a sample sees the
 * pointer arrive.
 */
const POINTER_POLL_MS = 50;

// Module scope keeps the tray alive for the app's lifetime.
let tray: Tray | undefined;

app.whenReady().then(() => {
  app.dock?.hide();
  tray = createTray();
  app.on('before-quit', () => tray?.destroy());

  const indicator = createIndicatorWindow();
  // Monotonic, so a system clock change can't stretch or skip the auto-hide.
  const clock = performance;
  const overlay = createOverlay(clock);
  const peek = createPeekWindow(dispatch);
  let wakeTimer: NodeJS.Timeout | undefined;

  /** Feeds one event to the state machine and draws the result. */
  function dispatch(event: OverlayEvent) {
    overlay.dispatch(event);
    render();
  }

  /** Sends the current view and arms one timer for the next time-driven change. */
  function render() {
    const view = overlay.view();
    indicator.webContents.send(IPC.view, view);
    peek.render(view);
    clearTimeout(wakeTimer);
    const wakeAt = overlay.nextWakeAt();
    if (wakeAt === null) return;
    wakeTimer = setTimeout(() => dispatch({ type: 'tick' }), wakeAt - clock.now());
  }

  // Views sent before the page loads are dropped, so draw again once it has.
  indicator.webContents.on('did-finish-load', render);

  let indicatorRect: PageRect | null = null;
  onRectFrom(IPC.indicatorRect, indicator.webContents, (rect) => (indicatorRect = rect));

  /** Where the pointer was at the last sample. */
  let regions: PointerRegions = { inHotZone: false, onIndicator: false, inPeek: false };
  setInterval(() => {
    const origin = indicator.bounds();
    const next = pointerRegions(
      screen.getCursorScreenPoint(),
      {
        workArea: screen.getPrimaryDisplay().workArea,
        // The page reports its rect relative to its window; the cursor is in screen coordinates.
        indicator: indicatorRect && { ...indicatorRect, x: origin.x + indicatorRect.x, y: origin.y + indicatorRect.y },
        peek: peek.bounds,
      },
      overlay.view().indicator === 'visible',
    );
    const events = pointerEvents(regions, next);
    if (next.inHotZone !== regions.inHotZone) indicator.setInteractive(next.inHotZone);
    regions = next;
    events.forEach(dispatch);
  }, POINTER_POLL_MS);
});
