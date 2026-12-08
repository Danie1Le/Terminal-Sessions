/**
 * The hook adapter (spec #1): turns one Claude Code hook payload into an Overlay event for the Code
 * session it came from, keyed by its `session_id`: a Status event, or the Code session ending. Pure
 * and tolerant: hook payloads can change between Claude Code versions, so unknown events and fields
 * are ignored and anything malformed yields null instead of throwing
 * (code.claude.com/docs/en/hooks, "Hook input").
 */
import type { OverlayEvent, Status } from '../overlay/overlay';

/** What a hook can tell the overlay. */
export type HookEvent = Extract<OverlayEvent, { type: 'status' | 'codeSessionEnded' }>;

/**
 * The events read below that Claude Code can send as http hooks: what the hook installer adds (#7).
 * SessionStart is read too, but Claude Code allows only command hooks on it.
 */
export const HTTP_HOOK_EVENTS = ['UserPromptSubmit', 'Stop', 'StopFailure', 'Notification', 'PostToolUse', 'SessionEnd'] as const;
/** One of HTTP_HOOK_EVENTS. */
export type HttpHookEvent = (typeof HTTP_HOOK_EVENTS)[number];

/** The Notification type for an Approval waiting; it also fires for idle prompts and sign-in, which don't matter (#6). */
export const APPROVAL_NOTIFICATION = 'permission_prompt';

/** Longest first line kept for the Done card; the card cuts it shorter on screen. */
const FIRST_LINE_MAX = 200;
/** Longest `session_id` kept: Claude Code's are UUIDs, and a local poster must not pin megabytes (#6 ruling). */
const ID_MAX = 128;
/** Longest Code session name kept, from the title or folder. */
const NAME_MAX = 200;
/** Name for a Code session with neither a title nor a folder to go by. */
const FALLBACK_NAME = 'Code session';

/** The event `payload` reports, or null if it reports none (unknown, irrelevant or malformed). */
export function eventFromHook(payload: unknown): HookEvent | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const hook = payload as Record<string, unknown>;
  if (typeof hook.session_id !== 'string' || hook.session_id === '') return null;
  const id = hook.session_id.slice(0, ID_MAX);

  const report = (status: Status, firstLine?: string): HookEvent => ({
    type: 'status',
    id,
    name: nameOf(hook),
    status,
    firstLine,
    source: 'hook',
  });

  switch (hook.hook_event_name) {
    case 'UserPromptSubmit':
      return report('working');
    case 'PostToolUse':
      // A tool just ran, so the Agent is replying again: an answered Approval stops showing blue.
      return report('working');
    case 'Stop':
      // Claude Code puts the reply's text here so hooks need not read the transcript (which may lag).
      return report('done', firstLineOf(hook.last_assistant_message));
    case 'StopFailure':
      // The turn ended on an API error (rate limit, expired sign-in) and no Stop follows; there is no reply to announce.
      return report('done');
    case 'Notification':
      return hook.notification_type === APPROVAL_NOTIFICATION ? report('needs-approval') : null;
    case 'SessionStart':
      // Discovery. A compaction restarts the Code session mid-turn, so it says nothing about Status.
      return hook.source === 'compact' ? null : report('idle');
    case 'SessionEnd':
      // Every reason (exit, /clear, /resume, logout) means this session_id is done reporting.
      return { type: 'codeSessionEnded', id };
    default:
      return null;
  }
}

/** The title the user gave the Code session, else the folder it runs in (Windows or POSIX path). */
function nameOf(hook: Record<string, unknown>): string {
  if (typeof hook.session_title === 'string' && hook.session_title.trim()) {
    return hook.session_title.trim().slice(0, NAME_MAX);
  }
  if (typeof hook.cwd !== 'string') return FALLBACK_NAME;
  const folder = hook.cwd.split(/[\\/]/).filter(Boolean).at(-1);
  // A drive root like `C:\` has no folder name worth showing.
  return folder && !folder.endsWith(':') ? folder.slice(0, NAME_MAX) : FALLBACK_NAME;
}

/** The first non-blank line of `text`, trimmed and capped, or undefined if there is none. */
function firstLineOf(text: unknown): string | undefined {
  if (typeof text !== 'string') return undefined;
  // Stops at the first non-blank line, without splitting a reply that may run to a megabyte.
  return /\S[^\r\n]*/.exec(text)?.[0].trimEnd().slice(0, FIRST_LINE_MAX);
}
