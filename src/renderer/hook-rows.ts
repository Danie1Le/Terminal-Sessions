import type { InstalledHookEvent } from '../main/hook-adapter';
import type { Status } from '../overlay/overlay';
import type { HookEntries } from '../shared/ipc';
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
  PostToolUse: { status: 'working', text: `${STATUS_LABEL.working} again` },
  SessionEnd: { status: 'idle', text: 'Code session forgotten' },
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
export function hookRows(entries: HookEntries): HookRow[] {
  return Object.entries(entries).flatMap(([event, groups]) => {
    const { status, text } = Object.hasOwn(MEANINGS, event) ? MEANINGS[event as InstalledHookEvent] : { status: 'idle' as const, text: '' };
    return groups.map((group) => ({
      event,
      label: group.matcher ? `${event} (${group.matcher})` : event,
      status,
      meaning: text,
      // Its arguments (the flag and the channel folder) are in the exact JSON.
      handlers: group.hooks.map((handler) => `runs ${handler.command}, at most ${handler.timeout} s`),
    }));
  });
}
