import path from 'node:path';
import { BrowserWindow, type WebContents } from 'electron';
import { SANDBOXED, lockDownLocalPage } from './lock-down';

/** Which of the app's own pages a window shows, and how big. */
export interface LocalWindowSpec {
  /** The page in dist/renderer, e.g. 'settings.html'. */
  page: string;
  /** Its preload in dist, the page's only bridge to the main process. */
  preload: string;
  title: string;
  width: number;
  height: number;
}

/**
 * An ordinary window for one of the app's own pages: Settings, opened from the tray (#5), and the
 * first-run hooks consent screen (#7). Unlike the overlay it takes focus and may be Alt-Tabbed to
 * while open, since the user types and chooses in it. One at a time: opening it again brings the
 * open one forward. `onClosed` runs each time it closes, e.g. to end a recording the page never
 * got to end.
 */
export function createLocalWindow(spec: LocalWindowSpec, onClosed: () => void = () => {}) {
  let win: BrowserWindow | null = null;

  function open() {
    if (win && !win.isDestroyed()) return win.focus();
    win = new BrowserWindow({
      width: spec.width,
      height: spec.height,
      show: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      autoHideMenuBar: true,
      // tokens.css --ts-surface-opaque, so no white flash before the page paints.
      backgroundColor: '#161618',
      title: spec.title,
      webPreferences: {
        preload: path.join(__dirname, spec.preload),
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
    void win.loadFile(path.join(__dirname, 'renderer', spec.page));
  }

  function close() {
    if (win && !win.isDestroyed()) win.close();
  }

  /** Whether `contents` is this window's page, the only page allowed on its IPC channels. */
  const isPage = (contents: WebContents) => win !== null && !win.isDestroyed() && contents === win.webContents;

  return { open, close, isPage };
}
