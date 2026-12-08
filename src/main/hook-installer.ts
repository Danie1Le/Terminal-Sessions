/**
 * The hook installer's rules (#7): what Terminal-Sessions adds to the user's global Claude Code
 * settings and how it takes it out again, as pure functions from the file's text to its new text.
 * Writing the file is hook-settings-file.ts. Nothing here ever turns a file it can't parse into a
 * new one: that would drop whatever it couldn't read, so it reports `unreadable` instead.
 */
import { join } from 'node:path';
import { claudeConfigDir } from '../providers/claude-code';
import type { HookEntries } from '../shared/ipc';
import { APPROVAL_NOTIFICATION, HTTP_HOOK_EVENTS } from './hook-adapter';
import { BRIDGE_SESSION_HEADER, BRIDGE_SESSION_HEADER_LOWER, HOOK_PATH } from './hook-server';
import { isObject } from '../shared/is-object';

/** Notification fires for more than Approvals; only the Approval ones are sent (#6). */
const MATCHERS: Partial<Record<(typeof HTTP_HOOK_EVENTS)[number], string>> = { Notification: APPROVAL_NOTIFICATION };

/**
 * How a hook of ours is told apart from the user's: an http hook to our endpoint on any port, so a
 * port change or the README's hand-made setup is updated in place rather than added again.
 */
const OUR_URL = new RegExp(String.raw`^http://127\.0\.0\.1:\d+` + `${HOOK_PATH}$`);

/**
 * The Claude Code environment variable that holds a Code session's Remote Control id while
 * Remote Control is connected (code.claude.com/docs/en/env-vars, v2.1.199+): what our header sends.
 */
const BRIDGE_SESSION_ENV = 'CLAUDE_CODE_BRIDGE_SESSION_ID';

/**
 * What each hook of ours sends besides the payload (#8): the Code session's Remote Control id, so the
 * Peek can open its own page. Claude Code fills the header from its environment, which holds the id
 * only while Remote Control is on (empty otherwise); it interpolates only variables listed here.
 */
const BRIDGE = { headers: { [BRIDGE_SESSION_HEADER]: `$${BRIDGE_SESSION_ENV}` }, allowedEnvVars: [BRIDGE_SESSION_ENV] };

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
      const handler = { type: 'http' as const, url: urlFor(port), timeout: 5, ...BRIDGE };
      return [event, [{ ...(matcher && { matcher }), hooks: [handler] }]];
    }),
  );
}

/**
 * Where Claude Code keeps the user's global settings: settings.json in its config folder
 * (claudeConfigDir), the seam that keeps tests and smoke away from the real file.
 */
export function claudeSettingsFile(env: NodeJS.ProcessEnv, home: string): string {
  return join(claudeConfigDir(env, home), 'settings.json');
}

const urlFor = (port: number) => `http://127.0.0.1:${port}${HOOK_PATH}`;
const isOurs = (handler: unknown): handler is Json => isObject(handler) && handler.type === 'http' && typeof handler.url === 'string' && OUR_URL.test(handler.url);
const holdsOurs = (group: unknown) => isObject(group) && Array.isArray(group.hooks) && group.hooks.some(isOurs);

/**
 * Adds our hooks for `port` to the settings `text` (null: no file), keeping everything else.
 * Idempotent. An event that already holds one of ours keeps it where it is, as the user may have
 * tuned it (timeout, headers, matcher, a group shared with their own hooks); it is only brought up
 * to date (updatedTo).
 */
export function addHooks(text: string | null, port: number): SettingsChange {
  return change(text, (settings, hooks) => {
    for (const [event, [wanted]] of Object.entries(hookEntries(port))) {
      const groups = hooks[event] ?? [];
      if (!Array.isArray(groups)) return `hooks.${event} is not a list`;
      hooks[event] = groups.some(holdsOurs) ? updatedTo(groups, port) : [...groups, wanted];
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
 * Brings our hooks, where the settings `text` has them, up to date at start (updatedTo): moved to
 * `port` (#7: a changed `hookPort`) and carrying the Remote Control id (#8, entries #7 installed),
 * in place. Entries the user took out by hand stay out (only the consent screen and Settings add
 * them), and the ones left keep the user's tweaks.
 */
export function updateHooks(text: string | null, port: number): SettingsChange {
  if (text === null) return { kind: 'unchanged' };
  return change(text, (settings, hooks) => {
    let ours = false;
    for (const [event, groups] of Object.entries(hooks)) {
      if (!Array.isArray(groups) || !groups.some(holdsOurs)) continue;
      hooks[event] = updatedTo(groups, port);
      ours = true;
    }
    if (ours) settings.hooks = hooks;
  });
}

/**
 * `groups` with each handler of ours brought up to date: pointed at `port`, with our header and its
 * env var added beside any the user set. Nothing else changes, so a current one stays as it is
 * (its headers too, whatever their order or spelling: see sendsOurs).
 */
function updatedTo(groups: Group[], port: number): Group[] {
  const upgrade = (handler: Json) => {
    const allowed = Array.isArray(handler.allowedEnvVars) ? handler.allowedEnvVars : [];
    return {
      ...handler,
      url: urlFor(port),
      headers: sendsOurs(handler.headers) ? handler.headers : { ...otherHeaders(handler.headers), ...BRIDGE.headers },
      allowedEnvVars: allowed.includes(BRIDGE_SESSION_ENV) ? allowed : [...allowed, BRIDGE_SESSION_ENV],
    };
  };
  return groups.map((group) => (holdsOurs(group) ? { ...group, hooks: (group.hooks as unknown[]).map((h) => (isOurs(h) ? upgrade(h) : h)) } : group));
}

/**
 * Whether `headers` already send our header as they should: exactly one header of that name (any
 * letter case) whose value is the env var, as `$VAR` or `${VAR}`. Such a handler is current, so it
 * is left as the user wrote it instead of being rebuilt with ours last.
 */
function sendsOurs(headers: unknown): boolean {
  if (!isObject(headers)) return false;
  const named = Object.entries(headers).filter(([name]) => name.toLowerCase() === BRIDGE_SESSION_HEADER_LOWER);
  return named.length === 1 && [`$${BRIDGE_SESSION_ENV}`, `\${${BRIDGE_SESSION_ENV}}`].includes(String(named[0][1]));
}

/**
 * The user's own headers on a handler of ours: all but ours, in any letter case (HTTP header names
 * are case-blind, and two would reach the endpoint joined into one bad value).
 */
function otherHeaders(headers: unknown): Json {
  if (!isObject(headers)) return {};
  return Object.fromEntries(Object.entries(headers).filter(([name]) => name.toLowerCase() !== BRIDGE_SESSION_HEADER_LOWER));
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
