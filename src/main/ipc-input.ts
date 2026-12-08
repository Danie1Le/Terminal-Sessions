import { ipcMain, type WebContents } from 'electron';
import type { PageRect } from '../shared/ipc';

/**
 * Listens on an IPC channel for values from one known page. Messages from any other page, or that
 * `isValid` rejects, are dropped: pages are untrusted input to the main process.
 */
function onValidFrom<T>(channel: string, sender: WebContents, isValid: (value: unknown) => value is T, listener: (value: T) => void) {
  ipcMain.on(channel, (event, value: unknown) => {
    if (event.sender === sender && isValid(value)) listener(value);
  });
}

const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';

/** True for a plain `{x, y, width, height}` of finite numbers with no negative size. */
export function isPageRect(value: unknown): value is PageRect {
  if (typeof value !== 'object' || value === null) return false;
  const { x, y, width, height } = value as Record<string, unknown>;
  const finite = [x, y, width, height].every((n) => typeof n === 'number' && Number.isFinite(n));
  return finite && (width as number) >= 0 && (height as number) >= 0;
}

/** Listens for a boolean from one known page. */
export function onBooleanFrom(channel: string, sender: WebContents, listener: (value: boolean) => void) {
  onValidFrom(channel, sender, isBoolean, listener);
}

/** Listens for a PageRect from one known page; passes on only its four numbers. */
export function onRectFrom(channel: string, sender: WebContents, listener: (rect: PageRect) => void) {
  onValidFrom(channel, sender, isPageRect, ({ x, y, width, height }) => listener({ x, y, width, height }));
}
