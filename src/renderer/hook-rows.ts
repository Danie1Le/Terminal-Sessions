import type { CodexHookEvent } from '../main/codex-hooks';
import type { InstalledHookEvent } from '../main/hook-adapter';
import type { Status } from '../overlay/overlay';
import type { HookEntries } from '../shared/ipc';
import { CLAUDE_CODE, CODEX, type HookProviderKey } from '../shared/provider-keys';
import { STATUS_LABEL } from './list-state';

/**
 * The Status each hook event gives a Code session (hook-adapter.ts, README "Claude Code hooks").
 * Keyed by the installer's own event list, so an event added there fails typecheck until it is
 * described here.
 */
const MEANINGS: Record<InstalledHookEvent, { status: Status; text: string }> = {
  SessionStart: { status: 'idle', text: 'Code session open: no reply from the Peek' },
  UserPromptSubmit: { status: 'working', text: STATUS_LABEL.working },
  Stop: { status: 'done', text: STATUS_LABEL.done },
  StopFailure: { status: 'done', text: `${STATUS_LABEL.done}, on an error` },
  Notification: { status: 'needs-approval', text: STATUS_LABEL['needs-approval'] },
  PermissionRequest: { status: 'needs-approval', text: `${STATUS_LABEL['needs-approval']}: waits for your answer in the Peek` },
  PostToolUse: { status: 'working', text: `${STATUS_LABEL.working} again` },
  SessionEnd: { status: 'idle', text: 'Code session forgotten' },
};

/** The same for Codex's events (#149, codex-hooks.ts): its own dialog answers its Approvals. */
const CODEX_MEANINGS: Record<CodexHookEvent, { status: Status; text: string }> = {
  SessionStart: { status: 'idle', text: 'Code session open' },
  UserPromptSubmit: MEANINGS.UserPromptSubmit,
  PermissionRequest: { status: 'needs-approval', text: `${STATUS_LABEL['needs-approval']}: answer it in Codex` },
  Stop: MEANINGS.Stop,
  SessionEnd: MEANINGS.SessionEnd,
  Interrupt: { status: 'idle', text: 'Turn stopped: no Done' },
};

/** One row of the consent screen's list: a hook group, the Status it gives, and what it runs. */
export interface HookRow {
  event: string;
  /** The event, with its matcher if it has one. */
  label: string;
  status: Status;
  /** In words; empty for an event with none. */
  meaning: string;
  /** Each handler the group holds: the program it runs and its timeout. */
  handlers: string[];
}

/** The rows for `entries`, one per group, drawing exactly what each holds (#7 consent screen). */
export function hookRows(entries: HookEntries, provider: HookProviderKey = CLAUDE_CODE): HookRow[] {
  const meanings: Record<string, { status: Status; text: string }> = provider === CODEX ? CODEX_MEANINGS : MEANINGS;
  return Object.entries(entries).flatMap(([event, groups]) => {
    const { status, text } = Object.hasOwn(meanings, event) ? meanings[event] : { status: 'idle' as const, text: '' };
    return groups.map((group) => ({
      event,
      label: group.matcher ? `${event} (${group.matcher})` : event,
      status,
      meaning: text,
      // Its arguments (the flag and the channel folder) are in the exact JSON.
      // A Codex line's program is its first word, which commandWindows double-quotes (codexCommand refuses a `"` in it).
      handlers: group.hooks.map((handler) => `runs ${handler.commandWindows?.match(/^"([^"]*)"/)?.[1] ?? handler.command}, at most ${handler.timeout} s`),
    }));
  });
}

/** What stays off until the new `events` are added (#62 replies need SessionStart, #63 Approvals PermissionRequest), as the consent screen says it. */
export function offUntilAdded(events: string[]): string {
  const off = [events.includes('SessionStart') && 'replying to a Code session', events.includes('PermissionRequest') && 'answering an Approval'].filter(Boolean);
  if (off.length === 0) return 'what they add stays off';
  return `${off.join(' and ')} from the Peek ${off.length > 1 ? 'stay' : 'stays'} off`;
}
