import { ipcMain, type WebContents } from 'electron';

/**
 * Listens on an IPC channel for a boolean from one known page. Messages from any other page, or
 * carrying anything but a boolean, are dropped: pages are untrusted input to the main process.
 */
export function onBooleanFrom(channel: string, sender: WebContents, listener: (value: boolean) => void) {
  ipcMain.on(channel, (event, value: unknown) => {
    if (event.sender === sender && typeof value === 'boolean') listener(value);
  });
}
