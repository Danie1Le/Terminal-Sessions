/**
 * The hook installer's rules (#7): what Terminal-Sessions adds to the user's global Claude Code
 * settings and how it takes it out again, as pure functions from the file's text to its new text.
 * Writing the file is hook-settings-file.ts. Nothing here ever turns a file it can't parse into a
 * new one: that would drop whatever it couldn't read, so it reports `unreadable` instead.
 *
 * Each entry is a command hook that runs the forwarder (#65, ADR 0003). Earlier versions added http
 * hooks to a fixed loopback port; those are turned into the command hook in place.
 */
import { join } from 'node:path';
import { claudeConfigDir } from '../providers/claude-code';
import type { HookEntries } from '../shared/ipc';
import { APPROVAL_NOTIFICATION, INSTALLED_HOOK_EVENTS, type InstalledHookEvent } from './hook-adapter';
import { HOOK_FLAG, type ForwarderCommand } from './hook-forwarder';
import { APPROVAL_HOOK_TIMEOUT_S } from '../shared/approval';
import { isObject } from '../shared/is-object';

/** Notification fires for more than Approvals; only the Approval ones are sent (#6). */
const MATCHERS: Partial<Record<InstalledHookEvent, string>> = { Notification: APPROVAL_NOTIFICATION };

/** How long Claude Code (or Codex, #149) lets the forwarder run; it is done in well under a second. */
export const TIMEOUT_S = 5;
/** Except while it waits for the Peek's answer to an Approval (#63). */
const TIMEOUTS: Partial<Record<InstalledHookEvent, number>> = { PermissionRequest: APPROVAL_HOOK_TIMEOUT_S };

/**
 * An http hook of an earlier version (#6-#8) went to the endpoint's path on a loopback port: the
 * default one (#7 and an earlier README's hand-made setup), or any port with the Remote Control header #8
 * added. Another program's http hook on another port, even at /hooks, is not ours to replace.
 */
const OLD_URL = /^http:\/\/127\.0\.0\.1:(\d+)\/hooks$/;
const OLD_PORT = '47615';
const OLD_HEADER = 'x-claude-bridge-session';

/** A JSON object as parsed from a hooks file: a handler, a group or the whole file. */
export type Json = Record<string, unknown>;
type Group = Json & { hooks?: unknown };

/** What a change to the settings text came to. */
export type SettingsChange =
  | { kind: 'changed'; text: string }
  | { kind: 'unchanged' }
  /** The file isn't plain JSON settings (comments, a typo, an odd shape): left exactly as it is. */
  | { kind: 'unreadable'; reason: string };

/** The hook entries that run `forwarder`, by event: exactly what install adds, and what the consent screen shows. */
export function hookEntries(forwarder: ForwarderCommand): HookEntries {
  return Object.fromEntries(
    INSTALLED_HOOK_EVENTS.map((event) => {
      const matcher = MATCHERS[event];
      return [event, [{ ...(matcher && { matcher }), hooks: [handlerFor(forwarder, TIMEOUTS[event])] }]];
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

/** Our handler: the command hook that runs `forwarder`, both as install adds it and as an upgrade leaves it. */
const handlerFor = (forwarder: ForwarderCommand, timeout = TIMEOUT_S) => ({ type: 'command' as const, ...forwarder, timeout });

/** A command hook that runs our forwarder, wherever the app was when it was added. */
const isCurrent = (handler: Json) => handler.type === 'command' && Array.isArray(handler.args) && handler.args.includes(HOOK_FLAG);
/** An http hook an earlier version added (OLD_URL). */
function isOld(handler: Json): boolean {
  const port = handler.type === 'http' && typeof handler.url === 'string' ? OLD_URL.exec(handler.url)?.[1] : undefined;
  if (!port) return false;
  return port === OLD_PORT || (isObject(handler.headers) && Object.keys(handler.headers).some((name) => name.toLowerCase() === OLD_HEADER));
}
const isOurs = (handler: unknown): handler is Json => isObject(handler) && (isCurrent(handler) || isOld(handler));
const isOldHandler = (handler: unknown): handler is Json => isObject(handler) && isOld(handler);
/** Whether hook group `group` holds a handler `which` picks. */
const holds = (group: unknown, which: (handler: unknown) => boolean) => isObject(group) && Array.isArray(group.hooks) && group.hooks.some(which);

/**
 * One Provider's hooks as an installer sees them (#149): what install adds and which handlers in its
 * hooks file are ours. Claude Code's (claudeHooks) and Codex's (codex-hooks.ts) share every rule
 * here: add, bring up to date and take out exactly ours, leaving everyone else's as they were.
 */
export interface OurHooks {
  /** What install adds, by event, in order. */
  entries: Record<string, Group[]>;
  /** A handler of ours, of this version or an earlier one, wherever the app was when it was added. */
  isOurs(handler: unknown): handler is Json;
  /** Handler `handler` of ours running the forwarder where the app is now, keeping what the user set on it. */
  upgrade(handler: Json): Json;
}

/**
 * Adds `ours` to the hooks file `text` (null: no file), keeping everything else. Idempotent. An
 * event that already holds one of ours keeps it where it is, as the user may have tuned it
 * (timeout, matcher, a group shared with their own hooks); it is only brought up to date
 * (updatedTo). Only the `events` given, if any: a newer version adds just the events the user
 * agreed to since (#62), and leaves the rest as they are.
 */
export function addOurs(text: string | null, ours: OurHooks, events: readonly string[] = Object.keys(ours.entries)): SettingsChange {
  return change(text, (settings, hooks) => {
    for (const [event, wanted] of Object.entries(ours.entries)) {
      if (!events.includes(event)) continue;
      const groups = hooks[event] ?? [];
      if (!Array.isArray(groups)) return `hooks.${event} is not a list`;
      hooks[event] = groups.some((group) => holds(group, ours.isOurs)) ? updatedTo(groups, ours) : [...groups, ...wanted];
    }
    settings.hooks = hooks;
  });
}

/**
 * Brings `ours`, where the hooks file `text` has them, up to date in place (OurHooks.upgrade): the
 * app may have moved. Entries the user took out by hand stay out (#7: only the consent screen and
 * Settings add them), and the ones left keep the user's tweaks.
 */
export function updateOurs(text: string | null, ours: OurHooks): SettingsChange {
  if (text === null) return { kind: 'unchanged' };
  return change(text, (settings, hooks) => {
    let found = false;
    for (const [event, groups] of Object.entries(hooks)) {
      if (!Array.isArray(groups) || !groups.some((group) => holds(group, ours.isOurs))) continue;
      hooks[event] = updatedTo(groups, ours);
      found = true;
    }
    if (found) settings.hooks = hooks;
  });
}

/** Claude Code's hooks running `forwarder` (#7, #65): command hooks in exec form, and an earlier version's http hooks turned into them. */
function claudeHooks(forwarder: ForwarderCommand): OurHooks {
  return {
    entries: hookEntries(forwarder),
    isOurs,
    // A command hook of ours keeps everything else the user set on it. An earlier version's http hook
    // becomes the command hook, keeping its timeout; its url, headers and env vars meant nothing to a command.
    upgrade: (handler) => (isCurrent(handler) ? { ...handler, ...forwarder } : handlerFor(forwarder, typeof handler.timeout === 'number' ? handler.timeout : TIMEOUT_S)),
  };
}

/** Adds our Claude Code hooks for `forwarder` to the settings `text` (addOurs). */
export function addHooks(text: string | null, forwarder: ForwarderCommand, events: readonly string[] = INSTALLED_HOOK_EVENTS): SettingsChange {
  return addOurs(text, claudeHooks(forwarder), events);
}

/**
 * Whether the settings `text` (null: no file) runs our forwarder on `event`, as install or an
 * upgrade leaves it. False for anything that isn't settings JSON. The Peek replies only while our
 * SessionStart hook is there (#62): without it, a session opened again would go unheard.
 */
export function hasOurHook(text: string | null, event: string): boolean {
  return holdsOn(text, event, (handler) => isObject(handler) && isCurrent(handler));
}

/** Whether the hooks file `text` (null: no file) has a handler `which` picks on `event`. False for anything that isn't hooks JSON. */
export function holdsOn(text: string | null, event: string, which: (handler: unknown) => boolean): boolean {
  try {
    const settings: unknown = JSON.parse(text?.replace(/^﻿/, '') ?? 'null');
    const groups = isObject(settings) && isObject(settings.hooks) ? settings.hooks[event] : null;
    return Array.isArray(groups) && groups.some((group) => holds(group, which));
  } catch {
    return false;
  }
}

/**
 * What the hook choice (hook-choice.ts) does to one Provider's hooks file, for the forwarder where
 * the app is now (#149): Claude Code's settings.json (claudeInstaller) or Codex's hooks.json
 * (codex-hooks.ts). Each takes the file's text (null: no file) and never touches anyone else's hooks.
 */
export interface HookInstaller {
  /** The events install adds, in order. */
  events: readonly string[];
  /** Exactly what install adds, as the consent screen shows it. */
  entries: HookEntries;
  /** Adds ours (addOurs), only on `events` if given. */
  add(text: string | null, events?: readonly string[]): SettingsChange;
  /** Brings ours up to date in place (updateOurs). */
  update(text: string | null): SettingsChange;
  /** Takes out ours, of this version or an earlier one. */
  remove(text: string | null): SettingsChange;
  /** Takes out only an earlier version's hooks, which go even while hooks are off (#65). */
  removeOld(text: string | null): SettingsChange;
  /** Whether ours, as this version adds them, run on `event`. */
  has(text: string | null, event: string): boolean;
}

/** The Claude Code hooks in its settings.json, running `forwarder` (#7). */
export function claudeInstaller(forwarder: ForwarderCommand): HookInstaller {
  const ours = claudeHooks(forwarder);
  return {
    events: INSTALLED_HOOK_EVENTS,
    entries: ours.entries as HookEntries,
    add: (text, events = INSTALLED_HOOK_EVENTS) => addOurs(text, ours, events),
    update: (text) => updateOurs(text, ours),
    remove: removeHooks,
    removeOld: removeOldHooks,
    has: hasOurHook,
  };
}

/** Takes our hooks, of this version or an earlier one, out of the settings `text`, and nothing else. */
export function removeHooks(text: string | null): SettingsChange {
  return removeWhere(text, isOurs);
}

/**
 * Takes only an earlier version's http hooks out of the settings `text` (#65): what start-up does
 * while hooks are off or not chosen yet. They post every payload to a port nothing listens on any
 * more, which any account could take. Nothing is added in their place.
 */
export function removeOldHooks(text: string | null): SettingsChange {
  return removeWhere(text, isOldHandler);
}

/** Takes the handlers `which` picks out of the hooks file `text`, and nothing else. */
export function removeWhere(text: string | null, which: (handler: unknown) => handler is Json): SettingsChange {
  if (text === null) return { kind: 'unchanged' };
  return change(text, (settings, hooks) => {
    let removed = false;
    for (const [event, groups] of Object.entries(hooks)) {
      if (!Array.isArray(groups) || !groups.some((group) => holds(group, which))) continue; // Nothing of ours in it.
      const others = withoutOurs(groups, which);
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
 * Brings our Claude Code hooks, where the settings `text` has them, up to date at start (updateOurs):
 * running `forwarder` (the app may have moved), and an earlier version's http hooks turned into it (#65).
 */
export function updateHooks(text: string | null, forwarder: ForwarderCommand): SettingsChange {
  return updateOurs(text, claudeHooks(forwarder));
}

/** `groups` with each handler of `ours` brought up to date (OurHooks.upgrade), everyone else's as they are. */
function updatedTo(groups: Group[], ours: OurHooks): Group[] {
  return groups.map((group) => (holds(group, ours.isOurs) ? { ...group, hooks: (group.hooks as unknown[]).map((h) => (ours.isOurs(h) ? ours.upgrade(h) : h)) } : group));
}

/** `groups` with the handlers `which` picks taken out, and any group left with none dropped. Others are kept as they are. */
function withoutOurs(groups: Group[], which: (handler: unknown) => boolean): Group[] {
  return groups.flatMap((group) => {
    if (!holds(group, which)) return [group];
    const kept = (group.hooks as unknown[]).filter((handler) => !which(handler));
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
