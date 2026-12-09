import type { OverlayView, Status } from '../overlay/overlay';
import type { SessionSummary } from '../providers/provider';

/**
 * What the Session list draws for `sessions`: its rows, whether the empty note shows, and the
 * header's count. Null while nothing has been heard yet (still loading), so the page never says
 * "no sessions" before the first read finishes.
 */
export function listState<T>(sessions: readonly T[] | null): { rows: readonly T[]; empty: boolean; scope: string } | null {
  if (sessions === null) return null;
  const n = sessions.length;
  return { rows: sessions, empty: n === 0, scope: `${n} ${n === 1 ? 'session' : 'sessions'} on this computer` };
}

/**
 * The row the list's keyboard selection moves to from row `index` of `count` on `key`: the arrow
 * keys one row, Home and End to either end (#58). Null for any other key, or an empty list.
 */
export function moveSelection(key: string, index: number, count: number): number | null {
  if (count === 0) return null;
  const to = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: count - 1 }[key];
  return to === undefined ? null : Math.min(Math.max(to, 0), count - 1);
}

/** Each Status as a row says it in words, so it never rests on colour alone; Idle says nothing. */
const STATUS_LABEL: Record<Status, string> = { idle: '', working: 'Working', 'needs-approval': 'Needs approval', done: 'Done' };

/** Session `id`'s Status in `statuses` (OverlayView.statuses), Idle when it isn't there. */
export const statusOf = (id: string, statuses: OverlayView['statuses']): Status => (Object.hasOwn(statuses, id) ? statuses[id] : 'idle');

/**
 * What a session's row says of its Status (#60): the Status from `statuses` (OverlayView.statuses;
 * Idle when it isn't there), its label, and for a Done row the reply's preview, so it reads from the list.
 */
export function rowStatus(session: Pick<SessionSummary, 'id' | 'preview'>, statuses: OverlayView['statuses']) {
  const status = statusOf(session.id, statuses);
  return { status, label: STATUS_LABEL[status], preview: status === 'done' ? session.preview : null };
}

/**
 * The session whose Done the open thread reads now (#60), or null. Only the session the thread
 * shows (never the list's selection, which can move to another row), and only once the Peek is open
 * and its newest reply is on screen: a reply held back behind "New steps" isn't read until it is shown.
 */
export function doneToRead(shownId: string | null, replyOnScreen: boolean, peekOpen: boolean, statuses: OverlayView['statuses']): string | null {
  return shownId !== null && replyOnScreen && peekOpen && statusOf(shownId, statuses) === 'done' ? shownId : null;
}

/** Where a session lives, as its row and its thread's header say it: "Claude Code · portfolio-site". */
export const where = (session: Pick<SessionSummary, 'provider' | 'project'>) => [session.provider, session.project].filter(Boolean).join(' · ');
