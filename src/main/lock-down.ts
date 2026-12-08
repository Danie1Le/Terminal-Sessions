import type { WebContents } from 'electron';

/** Page settings every window of the app gets: no Node, isolated and sandboxed. */
export const SANDBOXED = { contextIsolation: true, sandbox: true, nodeIntegration: false } as const;

/** For the app's own local, static pages: they never open or navigate anywhere. */
export function lockDownLocalPage(contents: WebContents) {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => event.preventDefault());
}
