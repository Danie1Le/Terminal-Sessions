/**
 * The hook adapter (spec #1): turns one Claude Code hook payload into an Overlay event for the Code
 * session it came from, keyed by its `session_id`: a Status event, or the Code session ending. Pure
 * and tolerant: hook payloads can change between Claude Code versions, so unknown events and fields
 * are ignored and anything malformed yields null instead of throwing
 * (code.claude.com/docs/en/hooks, "Hook input").
 */
import type { OverlayEvent, Status } from '../overlay/overlay';
import { previewOf } from '../providers/claude-code-entries';
import { folderName } from '../shared/folder-name';
import { isObject } from '../shared/is-object';
import { isSessionId } from '../shared/session-id';

/** What a hook can tell the overlay. */
export type HookEvent = Extract<OverlayEvent, { type: 'status' | 'codeSessionEnded' }>;

/**
 * The events read below that the hook installer adds (#7). SessionStart tells the Peek a process
 * holds the session again (#62): a session opened again in a terminal may be sent no reply.
 */
export const INSTALLED_HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'Stop', 'StopFailure', 'Notification', 'PostToolUse', 'SessionEnd'] as const;
/** One of INSTALLED_HOOK_EVENTS. */
export type InstalledHookEvent = (typeof INSTALLED_HOOK_EVENTS)[number];

/** The Notification type for an Approval waiting; it also fires for idle prompts and sign-in, which don't matter (#6). */
export const APPROVAL_NOTIFICATION = 'permission_prompt';

/** Longest Code session name kept, from the title or folder. */
const NAME_MAX = 200;
/**
 * The variable a reply's `claude` is started with (#62): a fresh random marker per send, which the
 * forwarder its hooks run passes on as `reply_marker`, so the app knows that reply's own hook
 * events from any other process's on the same session.
 */
export const REPLY_MARKER_ENV = 'TERMINAL_SESSIONS_REPLY';

/** A reply marker: 16 lowercase hex digits (8 random bytes). */
export const isReplyMarker = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{16}$/.test(value);

/** Name for a Code session with neither a title nor a folder to go by. */
const FALLBACK_NAME = 'Code session';

/** The event a `hook`'s payload reports, or null if it reports none (unknown, irrelevant or malformed). */
export function eventFromHook(hook: unknown): HookEvent | null {
  if (!isObject(hook)) return null;
  // Claude Code's are UUIDs. The Peek's IPC takes the same ids only, and a local poster can't pin memory (#6).
  if (!isSessionId(hook.session_id)) return null;
  const id = hook.session_id;

  // Set only by a reply the app started (REPLY_MARKER_ENV).
  const marker = isReplyMarker(hook.reply_marker) ? { marker: hook.reply_marker } : {};
  const report = (status: Status, preview: string | null = null, opened = false): HookEvent => ({ type: 'status', id, name: nameOf(hook), status, preview, ...(opened && { opened }), ...marker });

  switch (hook.hook_event_name) {
    case 'UserPromptSubmit':
      return report('working');
    case 'PostToolUse':
      // A tool just ran, so the Agent is replying again: an answered Approval stops showing blue.
      return report('working');
    case 'Stop':
      // Claude Code puts the reply's text here so hooks need not read the transcript (which may lag).
      return report('done', previewOf(hook.last_assistant_message));
    case 'StopFailure':
      // The turn ended on an API error (rate limit, expired sign-in) and no Stop follows; there is no reply to announce.
      return report('done');
    case 'Notification':
      return hook.notification_type === APPROVAL_NOTIFICATION ? report('needs-approval') : null;
    case 'SessionStart':
      // Discovery. A compaction restarts the Code session mid-turn, so it says nothing about Status.
      // It also says a process opened the session (#62): the Peek replies only to one none holds.
      return hook.source === 'compact' ? null : report('idle', null, true);
    case 'SessionEnd':
      // Every reason (exit, /clear, /resume, logout) means this session_id is done reporting.
      return { type: 'codeSessionEnded', id, ...marker };
    default:
      return null;
  }
}

/** The title the user gave the Code session, else the folder it runs in (Windows or POSIX path). */
function nameOf(hook: Record<string, unknown>): string {
  if (typeof hook.session_title === 'string' && hook.session_title.trim()) {
    return hook.session_title.trim().slice(0, NAME_MAX);
  }
  const folder = typeof hook.cwd === 'string' ? folderName(hook.cwd) : null;
  return folder ? folder.slice(0, NAME_MAX) : FALLBACK_NAME;
}
