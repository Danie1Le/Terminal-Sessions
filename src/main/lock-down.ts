import type { BrowserWindow, WebContents } from 'electron';

/** Page settings every window of the app gets: no Node, isolated and sandboxed. */
export const SANDBOXED = { contextIsolation: true, sandbox: true, nodeIntegration: false } as const;

/** For the app's own local, static pages: they never open or navigate anywhere. */
export function lockDownLocalPage(contents: WebContents) {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => event.preventDefault());
}

/**
 * Tells whether an IPC sender is the page of a window: the one check every channel of an app page
 * runs first. `getWindow` returns the window now, or null when it isn't open (Settings opens and
 * closes; the Peek lives for the whole run).
 */
export const isPageOf =
  (getWindow: () => BrowserWindow | null) =>
  (sender: WebContents): boolean => {
    const win = getWindow();
    return win !== null && !win.isDestroyed() && sender === win.webContents;
  };
