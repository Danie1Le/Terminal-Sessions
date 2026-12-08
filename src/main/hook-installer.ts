/**
 * The hook installer's rules (#7): what Terminal-Sessions adds to the user's global Claude Code
 * settings and how it takes it out again, as pure functions from the file's text to its new text.
 * Writing the file is hook-settings-file.ts. Nothing here ever turns a file it can't parse into a
 * new one: that would drop whatever it couldn't read, so it reports `unreadable` instead.
 */
import { join } from 'node:path';
import type { HookEntries } from '../shared/ipc';
import { APPROVAL_NOTIFICATION, HTTP_HOOK_EVENTS } from './hook-adapter';
import { HOOK_PATH } from './hook-server';
import { isObject } from './is-object';

/** Notification fires for more than Approvals; only the Approval ones are sent (#6). */
const MATCHERS: Partial<Record<(typeof HTTP_HOOK_EVENTS)[number], string>> = { Notification: APPROVAL_NOTIFICATION };

/**
 * How a hook of ours is told apart from the user's: an http hook to our endpoint on any port, so a
 * port change or the README's hand-made setup is updated in place rather than added again.
 */
const OUR_URL = new RegExp(String.raw`^http://127\.0\.0\.1:\d+` + `${HOOK_PATH}$`);

type Json = Record<string, unknown>;
type Group = Json & { hooks?: unknown };

/** What a change to the settings text came to. */
export type SettingsChange =
  | { kind: 'changed'; text: string }
  | { kind: 'unchanged' }
  /** The file isn't plain JSON settings (comments, a typo, an odd shape): left exactly as it is. */
  | { kind: 'unreadable'; reason: string };

/** The hook entries for `port`, by event: exactly what install adds, and what the consent screen shows. */
export function hookEntries(port: number): HookEntries {
  return Object.fromEntries(
    HTTP_HOOK_EVENTS.map((event) => {
      const matcher = MATCHERS[event];
      const handler = { type: 'http' as const, url: urlFor(port), timeout: 5 };
      return [event, [{ ...(matcher && { matcher }), hooks: [handler] }]];
    }),
  );
}

/**
 * Where Claude Code keeps the user's global settings: settings.json in CLAUDE_CONFIG_DIR if set,
 * else in ~/.claude. Also the seam that keeps tests and smoke away from the real file.
 */
export function claudeSettingsFile(env: NodeJS.ProcessEnv, home: string): string {
  return join(env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'settings.json');
}

const urlFor = (port: number) => `http://127.0.0.1:${port}${HOOK_PATH}`;
const isOurs = (handler: unknown): handler is Json => isObject(handler) && handler.type === 'http' && typeof handler.url === 'string' && OUR_URL.test(handler.url);
const holdsOurs = (group: unknown) => isObject(group) && Array.isArray(group.hooks) && group.hooks.some(isOurs);

/**
 * Adds our hooks for `port` to the settings `text` (null: no file), keeping everything else.
 * Idempotent. An event that already holds one of ours keeps it where it is, as the user may have
 * tuned it (timeout, headers, matcher, a group shared with their own hooks); only its port is set.
 */
export function addHooks(text: string | null, port: number): SettingsChange {
  return change(text, (settings, hooks) => {
    for (const [event, [wanted]] of Object.entries(hookEntries(port))) {
      const groups = hooks[event] ?? [];
      if (!Array.isArray(groups)) return `hooks.${event} is not a list`;
      hooks[event] = groups.some(holdsOurs) ? pointedAt(groups, port) : [...groups, wanted];
    }
    settings.hooks = hooks;
  });
}

/** Takes our hooks, at any port, out of the settings `text`, and nothing else. */
export function removeHooks(text: string | null): SettingsChange {
  if (text === null) return { kind: 'unchanged' };
  return change(text, (settings, hooks) => {
    let removed = false;
    for (const [event, groups] of Object.entries(hooks)) {
      if (!Array.isArray(groups) || !groups.some(holdsOurs)) continue; // Nothing of ours in it.
      const others = withoutOurs(groups);
      if (others.length) hooks[event] = others;
      else delete hooks[event]; // Install made it, or emptied it of everything but ours.
      removed = true;
    }
    if (!removed) return;
    // Likewise the hooks object, once the last of ours goes; one that was already empty stays.
    if (Object.keys(hooks).length) settings.hooks = hooks;
    else delete settings.hooks;
  });
}

/**
 * Whether the settings `text` (null: no file) holds any of our hooks, at any port: exactly what
 * removeHooks would take out. Null when it can't be read as settings.
 */
export function hasHooks(text: string | null): boolean | null {
  const result = removeHooks(text);
  return result.kind === 'unreadable' ? null : result.kind === 'changed';
}

/**
 * Moves our hooks, where the settings `text` has them, to `port` (#7: a changed `hookPort`, at
 * start): only their URL changes, in place. Entries the user took out by hand stay out (only the
 * consent screen and Settings add them), and the ones left keep the user's tweaks.
 */
export function moveHooks(text: string | null, port: number): SettingsChange {
  if (text === null) return { kind: 'unchanged' };
  return change(text, (settings, hooks) => {
    let ours = false;
    for (const [event, groups] of Object.entries(hooks)) {
      if (!Array.isArray(groups) || !groups.some(holdsOurs)) continue;
      hooks[event] = pointedAt(groups, port);
      ours = true;
    }
    if (ours) settings.hooks = hooks;
  });
}

/** `groups` with each handler of ours pointed at `port`, and nothing else changed. */
function pointedAt(groups: Group[], port: number): Group[] {
  const url = urlFor(port);
  return groups.map((group) =>
    holdsOurs(group) ? { ...group, hooks: (group.hooks as unknown[]).map((handler) => (isOurs(handler) ? { ...handler, url } : handler)) } : group,
  );
}

/** `groups` with our handlers taken out, and any group left with none dropped. Others are kept as they are. */
function withoutOurs(groups: Group[]): Group[] {
  return groups.flatMap((group) => {
    if (!holdsOurs(group)) return [group];
    const kept = (group.hooks as unknown[]).filter((handler) => !isOurs(handler));
    return kept.length ? [{ ...group, hooks: kept }] : [];
  });
}

/** A UTF-8 byte order mark, as Windows PowerShell 5.1 and some editors start a file with. */
const BOM = '\uFEFF';

/**
 * Parses `text`, lets `edit` change the settings and their `hooks` object (a copy), and writes it
 * back in the file's own indentation, line endings and byte order mark. `edit` returns a reason to
 * refuse instead.
 */
function change(file: string | null, edit: (settings: Json, hooks: Record<string, Group[]>) => string | void): SettingsChange {
  const bom = file?.startsWith(BOM) ? BOM : '';
  const text = file && file.slice(bom.length);
  let settings: unknown;
  try {
    settings = text === null || text.trim() === '' ? {} : JSON.parse(text);
  } catch {
    return { kind: 'unreadable', reason: 'it is not plain JSON (comments, trailing commas or a typo)' };
  }
  if (!isObject(settings)) return { kind: 'unreadable', reason: 'it does not hold a JSON object' };
  const hooks = settings.hooks ?? {};
  if (!isObject(hooks)) return { kind: 'unreadable', reason: '"hooks" is not an object' };

  try {
    const before = JSON.stringify(settings);
    const refused = edit(settings, { ...hooks } as Record<string, Group[]>);
    if (refused) return { kind: 'unreadable', reason: refused };
    if (JSON.stringify(settings) === before) return { kind: 'unchanged' };

    const indent = text?.match(/\n([ \t]+)\S/)?.[1] ?? '  ';
    const newline = text?.includes('\r\n') ? '\r\n' : '\n';
    const final = text === null || /\n\s*$/.test(text) ? newline : '';
    return { kind: 'changed', text: bom + JSON.stringify(settings, null, indent).replace(/\n/g, newline) + final };
  } catch (error) {
    // JSON.parse reads any depth, but JSON.stringify recurses and runs out of stack.
    if (error instanceof RangeError) return { kind: 'unreadable', reason: 'it is nested too deeply' };
    throw error;
  }
}
