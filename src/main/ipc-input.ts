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

/** True for a boolean, the shape of a page's yes/no messages. */
export const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';

/** True for no value, the shape of a page's requests that take no argument. */
export const isUndefined = (value: unknown): value is undefined => value === undefined;

/**
 * True for what a Provider's session id looks like (Claude Code: a UUID): 1-128 letters, digits,
 * `_` or `-`. Providers match it against the sessions they listed, never make it a path; this only
 * keeps anything else a page could send out of them.
 */
export const isSessionId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);

/** True for a plain `{x, y, width, height}` of finite numbers with no negative size. */
export function isPageRect(value: unknown): value is PageRect {
  if (typeof value !== 'object' || value === null) return false;
  const { x, y, width, height } = value as Record<string, unknown>;
  const finite = [x, y, width, height].every((n) => typeof n === 'number' && Number.isFinite(n));
  return finite && (width as number) >= 0 && (height as number) >= 0;
}

/**
 * Answers `invoke`s on `channel` from the page `isSender` accepts, with a value `isValid` accepts.
 * Any other call is refused (the page's promise rejects) without reaching `handler`.
 */
export function handleFrom<T, R>(
  channel: string,
  isSender: (sender: WebContents) => boolean,
  isValid: (value: unknown) => value is T,
  handler: (value: T) => R,
) {
  ipcMain.handle(channel, (event, value: unknown) => {
    if (!isSender(event.sender) || !isValid(value)) throw new Error(`refused ${channel}`);
    return handler(value);
  });
}

/** Listens for a message with no value from one known page, such as a key it reports. */
export function onSignalFrom(channel: string, sender: WebContents, listener: () => void) {
  onValidFrom(channel, sender, isUndefined, () => listener());
}

/** Listens for a boolean from one known page. */
export function onBooleanFrom(channel: string, sender: WebContents, listener: (value: boolean) => void) {
  onValidFrom(channel, sender, isBoolean, listener);
}

/** Listens for a PageRect from one known page; passes on only its four numbers. */
export function onRectFrom(channel: string, sender: WebContents, listener: (rect: PageRect) => void) {
  onValidFrom(channel, sender, isPageRect, ({ x, y, width, height }) => listener({ x, y, width, height }));
}
