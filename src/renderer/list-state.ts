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
