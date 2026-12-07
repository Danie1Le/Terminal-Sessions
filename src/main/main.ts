import { performance } from 'node:perf_hooks';
import { app, ipcMain, type Tray } from 'electron';
import { createOverlay } from '../overlay/overlay';
import { IPC } from '../shared/ipc';
import { createIndicatorWindow } from './indicator-window';
import { createTray } from './tray';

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
  let wakeTimer: NodeJS.Timeout | undefined;

  /** Sends the current view and arms one timer for the next time-driven change. */
  function render() {
    indicator.webContents.send(IPC.view, overlay.view());
    clearTimeout(wakeTimer);
    const wakeAt = overlay.nextWakeAt();
    if (wakeAt === null) return;
    wakeTimer = setTimeout(() => {
      overlay.dispatch({ type: 'tick' });
      render();
    }, wakeAt - clock.now());
  }

  // Views sent before the page loads are dropped, so draw again once it has.
  indicator.webContents.on('did-finish-load', render);

  ipcMain.on(IPC.pointerInHotZone, (event, inside: unknown) => {
    if (event.sender !== indicator.webContents || typeof inside !== 'boolean') return;
    indicator.setInteractive(inside);
    overlay.dispatch({ type: inside ? 'hotZoneEntered' : 'hotZoneLeft' });
    render();
  });
});
