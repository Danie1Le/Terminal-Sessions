import { ipcMain, type WebContents } from 'electron';
import { MAX_REPLY_CHARS, type NewSession, type PageRect, type Reply } from '../shared/ipc';
import { isObject } from '../shared/is-object';
import { isSessionId } from '../shared/session-id';

/**
 * Listens on an IPC channel for values from one known page. Messages from any other page, or that
 * `isValid` rejects, are dropped: pages are untrusted input to the main process.
 */
export function onValidFrom<T>(channel: string, sender: WebContents, isValid: (value: unknown) => value is T, listener: (value: T) => void) {
  ipcMain.on(channel, (event, value: unknown) => {
    if (event.sender === sender && isValid(value)) listener(value);
  });
}

/** True for a boolean, the shape of a page's yes/no messages. */
export const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';

/** True for no value, the shape of a page's requests that take no argument. */
export const isUndefined = (value: unknown): value is undefined => value === undefined;

/** True for a message to send: text that isn't blank, at most MAX_REPLY_CHARS long. */
const isMessage = (text: unknown) => typeof text === 'string' && text.trim() !== '' && text.length <= MAX_REPLY_CHARS;

/** True for a Reply (#62): a session id, and text that isn't blank, at most MAX_REPLY_CHARS long, and nothing else. */
export function isReply(value: unknown): value is Reply {
  return isObject(value) && Object.keys(value).length === 2 && isSessionId(value.id) && isMessage(value.text);
}

/**
 * True for a NewSession (#64): a first message as isReply takes one, and nothing else. Never a
 * folder: the session starts where the folder dialog, run by main, last said.
 */
export function isNewSession(value: unknown): value is NewSession {
  return isObject(value) && Object.keys(value).length === 1 && isMessage(value.text);
}

/** True for a plain `{x, y, width, height}` of finite numbers with no negative size. */
export function isPageRect(value: unknown): value is PageRect {
  if (!isObject(value)) return false;
  const { x, y, width, height } = value;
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

/** Listens for a PageRect from one known page; passes on only its four numbers. */
export function onRectFrom(channel: string, sender: WebContents, listener: (rect: PageRect) => void) {
  onValidFrom(channel, sender, isPageRect, ({ x, y, width, height }) => listener({ x, y, width, height }));
}
