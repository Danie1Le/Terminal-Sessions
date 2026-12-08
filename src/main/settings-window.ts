import path from 'node:path';
import { BrowserWindow, type WebContents } from 'electron';
import { SANDBOXED, lockDownLocalPage } from './lock-down';

/**
 * The Settings window, opened from the tray (#5): a small ordinary window where the hotkey is
 * changed. Unlike the overlay it takes focus and may be Alt-Tabbed to while open, since the user
 * is typing into it. One at a time: opening it again brings the open one forward. `onClosed` runs
 * each time it closes, e.g. to end a recording the page never got to end.
 */
export function createSettingsWindow(onClosed: () => void) {
  let win: BrowserWindow | null = null;

  function open() {
    if (win && !win.isDestroyed()) return win.focus();
    win = new BrowserWindow({
      width: 400,
      height: 240,
      show: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      autoHideMenuBar: true,
      // tokens.css --ts-surface-opaque, so no white flash before the page paints.
      backgroundColor: '#161618',
      title: 'Terminal-Sessions Settings',
      webPreferences: {
        preload: path.join(__dirname, 'settings-preload.js'),
        ...SANDBOXED,
      },
    });
    win.removeMenu();
    lockDownLocalPage(win.webContents);
    win.once('ready-to-show', () => win?.show());
    win.on('closed', () => {
      win = null;
      onClosed();
    });
    void win.loadFile(path.join(__dirname, 'renderer', 'settings.html'));
  }

  /** Whether `contents` is the open Settings page, the only page allowed to change the hotkey. */
  const isPage = (contents: WebContents) => win !== null && !win.isDestroyed() && contents === win.webContents;

  return { open, isPage };
}
