import type { HttpHookEvent } from '../main/hook-adapter';
import type { Status } from '../overlay/overlay';
import type { HookEntries } from '../shared/ipc';

/**
 * The Status each hook event gives a Code session (hook-adapter.ts, README "Claude Code hooks").
 * Keyed by the installer's own event list, so an event added there fails typecheck until it is
 * described here.
 */
const MEANINGS: Record<HttpHookEvent, { status: Status; text: string }> = {
  UserPromptSubmit: { status: 'working', text: 'Working' },
  Stop: { status: 'done', text: 'Done' },
  StopFailure: { status: 'done', text: 'Done, on an error' },
  Notification: { status: 'needs-approval', text: 'Needs approval' },
  PostToolUse: { status: 'working', text: 'Working again' },
  SessionEnd: { status: 'idle', text: 'Code session forgotten' },
};

/** One row of the consent screen's list: a hook group, the Status it gives, and where it posts. */
export interface HookRow {
  event: string;
  /** The event, with its matcher if it has one. */
  label: string;
  status: Status;
  /** In words; empty for an event with none. */
  meaning: string;
  /** Each handler the group holds: its URL, timeout and the headers it sends. */
  handlers: string[];
}

/** The rows for `entries`, one per group, drawing exactly what each holds (#7 consent screen). */
export function hookRows(entries: HookEntries): HookRow[] {
  return Object.entries(entries).flatMap(([event, groups]) => {
    const { status, text } = Object.hasOwn(MEANINGS, event) ? MEANINGS[event as HttpHookEvent] : { status: 'idle' as const, text: '' };
    return groups.map((group) => ({
      event,
      label: group.matcher ? `${event} (${group.matcher})` : event,
      status,
      meaning: text,
      handlers: group.hooks.map((handler) => `${handler.url}, at most ${handler.timeout} s${headersOf(handler.headers)}`),
    }));
  });
}

/** The names of the headers a handler sends, as words to append; their values are in the exact JSON. */
function headersOf(headers: Record<string, string> | undefined): string {
  const names = Object.keys(headers ?? {});
  return names.length ? `, with header${names.length > 1 ? 's' : ''} ${names.join(', ')}` : '';
}
