/**
 * Terminal-Sessions' Codex hooks (#149, research 0004 "Live Status: hooks, not `notify`"): what the
 * app adds to `CODEX_HOME/hooks.json` so Codex sessions get live Status, as the Claude Code hooks
 * give Claude Code sessions. Codex has no exec form: it runs a hook's `command` through the user's
 * shell (`$SHELL -lc`, else `/bin/sh`) and, on Windows, `commandWindows` through `cmd.exe /C`, so
 * the forwarder's command line is quoted for each.
 */
import { join } from 'node:path';
import { codexHome } from '../providers/codex';
import type { HookEntries } from '../shared/ipc';
import { isObject } from '../shared/is-object';
import { CODEX } from '../shared/provider-keys';
import { HOOK_FLAG, PROVIDER_FLAG, type ForwarderCommand } from './hook-forwarder';
import { addOurs, holdsOn, removeWhere, TIMEOUT_S, updateOurs, type HookInstaller, type Json, type OurHooks, type SettingsChange } from './hook-installer';

/** A Codex command hook's command line: for `sh`, and for `cmd.exe` on Windows. */
interface CodexCommand {
  command: string;
  commandWindows: string;
}

/** `text` as one `sh` word: single quotes keep everything literal, and a single quote ends one, is escaped, and opens the next. */
const forSh = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
/** `text` as one `cmd.exe` word, which only double quotes keep together; codexCommand refuses what they can't keep literal. */
const forCmd = (text: string) => `"${text}"`;

/**
 * The command lines that run `forwarder` tagged as Codex (PROVIDER_FLAG), or null when a path holds
 * something `cmd.exe` would change even inside double quotes: a `%` (it expands variables there), a
 * `!` (so does delayed expansion, which some users turn on) or a `"`. Windows paths can't hold a
 * `"`; a `%` or `!` is rare but allowed.
 */
export function codexCommand(forwarder: ForwarderCommand): CodexCommand | null {
  const words = [forwarder.command, ...forwarder.args, PROVIDER_FLAG, CODEX];
  if (words.some((word) => /[%!"]/.test(word))) return null;
  return { command: words.map(forSh).join(' '), commandWindows: words.map(forCmd).join(' ') };
}

/** Where Codex reads the user's own hooks: hooks.json in its home folder (codexHome: CODEX_HOME, else ~/.codex). */
export function codexHooksFile(env: NodeJS.ProcessEnv, home: string): string {
  return join(codexHome(env, home), 'hooks.json');
}

/**
 * The Codex events the app hooks, as the ticket names them (#149): a Code session opened, a prompt
 * (Working), an Approval asked (Needs approval: never answered here, so the hook returns at once
 * and Codex's own dialog asks), a reply (Done), the Code session closed, and a turn stopped (Idle).
 */
export const CODEX_HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PermissionRequest', 'Stop', 'SessionEnd', 'Interrupt'] as const;
/** One of CODEX_HOOK_EVENTS. */
export type CodexHookEvent = (typeof CODEX_HOOK_EVENTS)[number];

/** SessionEnd and Interrupt default to 1 s and allow at most 3 (research 0004). */
const SHORT_TIMEOUT_S = 3;
const TIMEOUTS: Partial<Record<CodexHookEvent, number>> = { SessionEnd: SHORT_TIMEOUT_S, Interrupt: SHORT_TIMEOUT_S };

/** Why nothing is added when codexCommand can't quote where the app is. */
const UNQUOTABLE = "the app's path holds a %, a ! or a \", which cmd.exe would read as something else";

/** One quoted word as forSh writes it, and as forCmd does. */
const SH_WORD = String.raw`'(?:[^']|'\\'')*'`;
const CMD_WORD = '"[^"]*"';
/** A whole line codexCommand writes, with the app anywhere: quoted words only, ending in HOOK_FLAG, its folder and the Codex tag (no regex specials in those). */
const lineOf = (word: string, quote: (text: string) => string) => new RegExp(`^${word}(?: ${word})* ${quote(HOOK_FLAG)} ${word} ${quote(PROVIDER_FLAG)} ${quote(CODEX)}$`);
const OUR_COMMAND = lineOf(SH_WORD, forSh);
const OUR_COMMAND_WINDOWS = lineOf(CMD_WORD, forCmd);

/**
 * A command hook that runs our forwarder, wherever the app was when it was added: one of its lines
 * is exactly as codexCommand writes it, so a user's hook that only mentions the flag is never ours.
 */
const isOurs = (handler: unknown): handler is Json =>
  isObject(handler) &&
  handler.type === 'command' &&
  ((typeof handler.command === 'string' && OUR_COMMAND.test(handler.command)) || (typeof handler.commandWindows === 'string' && OUR_COMMAND_WINDOWS.test(handler.commandWindows)));

/** Takes our Codex hooks, wherever the app was when they were added, out of the hooks.json `text`, and nothing else. */
export const removeCodexHooks = (text: string | null): SettingsChange => removeWhere(text, isOurs);

/** Our Codex hooks in its hooks.json, running `forwarder` (#149): add, bring up to date and take out exactly ours. */
export function codexInstaller(forwarder: ForwarderCommand): HookInstaller {
  const lines = codexCommand(forwarder);
  const either = {
    events: CODEX_HOOK_EVENTS,
    remove: removeCodexHooks,
    removeOld: (): SettingsChange => ({ kind: 'unchanged' }), // No earlier version added Codex hooks.
    has: (text: string | null, event: string) => holdsOn(text, event, isOurs),
  };
  if (!lines) {
    // Nothing to add where the app is; ours added from elsewhere can still come out, and only they need an update it can't make.
    const refused = (): SettingsChange => ({ kind: 'unreadable', reason: UNQUOTABLE });
    const holdsOurs = (text: string | null) => CODEX_HOOK_EVENTS.some((event) => either.has(text, event));
    return { ...either, entries: {}, add: refused, update: (text) => (holdsOurs(text) ? refused() : { kind: 'unchanged' }) };
  }
  const ours: OurHooks = {
    entries: Object.fromEntries(CODEX_HOOK_EVENTS.map((event) => [event, [{ hooks: [{ type: 'command', ...lines, timeout: TIMEOUTS[event] ?? TIMEOUT_S }] }]])),
    isOurs,
    // Codex trusts a hook by its hash, so one changed here runs only once the user trusts it again.
    upgrade: (handler) => ({ ...handler, ...lines }),
  };
  return { ...either, entries: ours.entries as HookEntries, add: (text, events) => addOurs(text, ours, events), update: (text) => updateOurs(text, ours) };
}
