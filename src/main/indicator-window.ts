import path from 'node:path';
import { BrowserWindow } from 'electron';
import { IPC } from '../shared/ipc';
import { themeArgs, type Theme } from '../shared/themes';
import { SANDBOXED, lockDownLocalPage } from './lock-down';
import type { Placement } from './placement';

/**
 * Creates the Indicator window: a frameless, transparent, always-on-top strip along the chosen edge
 * of the primary display that never takes focus. It starts fully click-through; `setInteractive`
 * turns pointer capture on only while the pointer is over the shown Indicator. The hot zone stays
 * click-through, since hover comes from the cursor poll (#18 review, narrowing spec #1 "Window shell").
 * `place` moves it to an edge and tells the page which one (#18). Its page starts in `theme` (#59).
 */
export function createIndicatorWindow(initial: Placement, theme: Theme) {
  const win = new BrowserWindow({
    ...initial.indicatorWindow,
    frame: false,
    transparent: true,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    // A tool window on Windows: never in Alt-Tab (#10); skipTaskbar alone only keeps it off the taskbar.
    ...(process.platform === 'win32' && { type: 'toolbar' }),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      additionalArguments: themeArgs(theme),
      ...SANDBOXED,
    },
  });

  /**
   * Captures clicks while true; passes them through to apps underneath while false. No mouse-move
   * forwarding: hover is hit-tested from the cursor position in the main process, because switching
   * this with forwarding on made Windows fire spurious mouseleaves (#4).
   */
  function setInteractive(interactive: boolean) {
    win.setIgnoreMouseEvents(!interactive);
  }

  // Above full-screen apps and the taskbar, not just normal windows.
  win.setAlwaysOnTop(true, 'screen-saver');
  // macOS: on every Space, full-screen apps' too (#11); a window floats only on its own Space otherwise.
  if (process.platform === 'darwin') win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  setInteractive(false);
  lockDownLocalPage(win.webContents);
  win.once('ready-to-show', () => win.showInactive());
  void win.loadFile(path.join(__dirname, 'renderer', 'indicator.html'));

  /** Moves the window to `placement`'s edge; the page draws the Indicator against that side. */
  function place(placement: Placement) {
    if (win.isDestroyed()) return;
    win.setBounds(placement.indicatorWindow);
    win.webContents.send(IPC.edge, placement.edge);
  }

  return { webContents: win.webContents, setInteractive, place };
}
