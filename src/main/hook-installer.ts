/**
 * The hook installer's rules (#7): what Terminal-Sessions adds to the user's global Claude Code
 * settings and how it takes it out again, as pure functions from the file's text to its new text.
 * Writing the file is hook-settings-file.ts. Nothing here ever turns a file it can't parse into a
 * new one: that would drop whatever it couldn't read, so it reports `unreadable` instead.
 */
import { join } from 'node:path';
import type { HookEntries } from '../shared/ipc';
import { HOOK_PATH } from './hook-server';

/** The events the hook endpoint understands (hook-adapter.ts, README "Claude Code hooks"). */
const EVENTS = ['UserPromptSubmit', 'Stop', 'StopFailure', 'Notification', 'PostToolUse', 'SessionEnd'] as const;

/** Notification also fires for idle prompts and sign-in; only an Approval waiting matters (#6). */
const MATCHERS: Partial<Record<(typeof EVENTS)[number], string>> = { Notification: 'permission_prompt' };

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
    EVENTS.map((event) => {
      const matcher = MATCHERS[event];
      const handler = { type: 'http' as const, url: `http://127.0.0.1:${port}${HOOK_PATH}`, timeout: 5 };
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

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const isOurs = (handler: unknown) => isObject(handler) && handler.type === 'http' && typeof handler.url === 'string' && OUR_URL.test(handler.url);
const holdsOurs = (group: unknown) => isObject(group) && Array.isArray(group.hooks) && group.hooks.some(isOurs);

/** Adds our hooks for `port` to the settings `text` (null: no file), keeping everything else. Idempotent. */
export function addHooks(text: string | null, port: number): SettingsChange {
  return change(text, (settings, hooks) => {
    for (const [event, [wanted]] of Object.entries(hookEntries(port))) {
      const groups = hooks[event] ?? [];
      if (!Array.isArray(groups)) return `hooks.${event} is not a list`;
      const at = groups.findIndex(holdsOurs);
      const others = withoutOurs(groups);
      // Where the first group that held ours was (just after it, if the user's hooks kept it), so a
      // port change doesn't reorder anything.
      others.splice(at === -1 ? others.length : withoutOurs(groups.slice(0, at + 1)).length, 0, wanted);
      hooks[event] = others;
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
 * Moves our hooks, where the settings `text` has them, to `port` (#7: a changed `hookPort`, at
 * start). Entries the user took out by hand stay out: only the consent screen and Settings add them.
 */
export function moveHooks(text: string | null, port: number): SettingsChange {
  const removed = removeHooks(text);
  return removed.kind === 'changed' ? addHooks(text, port) : removed;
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

  const before = JSON.stringify(settings);
  const refused = edit(settings, { ...hooks } as Record<string, Group[]>);
  if (refused) return { kind: 'unreadable', reason: refused };
  if (JSON.stringify(settings) === before) return { kind: 'unchanged' };

  const indent = text?.match(/\n([ \t]+)\S/)?.[1] ?? '  ';
  const newline = text?.includes('\r\n') ? '\r\n' : '\n';
  const final = text === null || /\n\s*$/.test(text) ? newline : '';
  return { kind: 'changed', text: bom + JSON.stringify(settings, null, indent).replace(/\n/g, newline) + final };
}
