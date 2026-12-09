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

/** Where a session lives, as its row and its thread's header say it: "Claude Code · portfolio-site". */
export const where = (session: Pick<SessionSummary, 'provider' | 'project'>) => [session.provider, session.project].filter(Boolean).join(' · ');
