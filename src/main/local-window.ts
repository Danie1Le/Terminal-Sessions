import path from 'node:path';
import { BrowserWindow, app, screen } from 'electron';
import { themeArgs, type Theme } from '../shared/themes';
import { SANDBOXED, isPageOf, lockDownLocalPage } from './lock-down';
import { fitWindow } from './placement';

/** Which of the app's own pages a window shows, and how big. */
export interface LocalWindowSpec {
  /** The page in dist/renderer, e.g. 'settings.html'. */
  page: string;
  /** Its preload in dist, the page's only bridge to the main process. */
  preload: string;
  title: string;
  /** Wanted size; shrunk to fit a smaller display (fitWindow). */
  width: number;
  height: number;
  /** For a themed page (Settings): the Theme it starts in each time it opens (#59). */
  theme?: () => Theme;
}

/**
 * An ordinary window for one of the app's own pages: Settings, opened from the tray (#5), and the
 * first-run hooks consent screen (#7). Unlike the overlay it takes focus and may be Alt-Tabbed to
 * while open, since the user types and chooses in it. One at a time: opening it again brings the
 * open one forward. `onClosed` runs each time it closes, e.g. to end a recording the page never
 * got to end; `quitting` says the app or the OS session closed it (Quit, logoff), not the user.
 */
export function createLocalWindow(spec: LocalWindowSpec, onClosed: (quitting: boolean) => void = () => {}) {
  let win: BrowserWindow | null = null;
  let quitting = false;
  app.on('before-quit', () => (quitting = true));

  function open() {
    if (win && !win.isDestroyed()) return win.focus();
    win = new BrowserWindow({
      ...fitWindow(spec, screen.getPrimaryDisplay().workArea),
      show: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      autoHideMenuBar: true,
      // tokens.css --ts-surface-opaque, so no white flash before the consent page paints; the
      // window shows only once its page is ready, so Settings shows in its Theme's surface (#59).
      backgroundColor: '#161618',
      title: spec.title,
      webPreferences: {
        preload: path.join(__dirname, spec.preload),
        ...(spec.theme && { additionalArguments: themeArgs(spec.theme()) }),
        ...SANDBOXED,
      },
    });
    win.removeMenu();
    lockDownLocalPage(win.webContents);
    win.once('ready-to-show', () => win?.show());
    // Windows: logoff and shutdown end the session without a before-quit.
    win.on('session-end', () => (quitting = true));
    win.on('closed', () => {
      win = null;
      onClosed(quitting);
    });
    void win.loadFile(path.join(__dirname, 'renderer', spec.page));
  }

  function close() {
    if (win && !win.isDestroyed()) win.close();
  }

  /** Whether `contents` is this window's page, the only page allowed on its IPC channels. */
  const isPage = isPageOf(() => win);

  /** Sends to the page while the window is open; nothing when it is closed. */
  function send(channel: string, ...args: unknown[]) {
    if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
  }

  return { open, close, isPage, send };
}
