import type { OverlayView } from '../overlay/overlay';
import type { SessionSummary } from '../providers/provider';
import { statusOf } from './list-state';

/**
 * How long after its last activity an Idle session stays listed (spec #54, #57). Inclusive: a
 * session exactly 48 h old is still listed, one a millisecond older is hidden.
 */
export const LISTED_FOR_MS = 48 * 60 * 60_000;

/** A group of the Session list: the three listed ones, then, in search results only, the hidden ones. */
export type Group = 'needs-you' | 'working' | 'recent' | 'older';

type Listed = Pick<SessionSummary, 'id' | 'title' | 'project' | 'lastActivity'>;

/**
 * Where `session` goes at `now` (#57): Needs you (Needs approval or Done-unread) and Working
 * whatever its age; an Idle one under Last 48 hours while its last activity is within LISTED_FOR_MS,
 * else older, hidden from the list and found only by search. Never deleted either way.
 */
function groupOf(session: Listed, statuses: OverlayView['statuses'], now: number): Group {
  const status = statusOf(session.id, statuses);
  if (status === 'needs-approval' || status === 'done') return 'needs-you';
  if (status === 'working') return 'working';
  return now - session.lastActivity <= LISTED_FOR_MS ? 'recent' : 'older';
}

/** The Session list's tabs (#57): All, Needs you, Working. */
export type Tab = 'all' | 'needs-you' | 'working';

/** The listed groups each tab shows. */
const TAB_GROUPS: Record<Tab, readonly Group[]> = { all: ['needs-you', 'working', 'recent'], 'needs-you': ['needs-you'], working: ['working'] };

/** The tabs in their order on screen. */
const TABS: readonly Tab[] = ['all', 'needs-you', 'working'];

/**
 * The tab the keyboard moves to from `tab` on `key` (ARIA tabs pattern): the left and right arrows
 * to the previous and next, wrapping round, Home and End to either end. Null for any other key.
 */
export function tabAfter(key: string, tab: Tab): Tab | null {
  const at = TABS.indexOf(tab);
  const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: TABS.length - 1 }[key];
  return to === undefined ? null : TABS[(to + TABS.length) % TABS.length];
}

/** The note under All saying how many older sessions the 48-hour rule hides (#57); none at zero. */
export function hiddenNote(hidden: number): string | null {
  if (hidden === 0) return null;
  return `${count(hidden, 'older session')} ${hidden === 1 ? 'is' : 'are'} hidden here. Search finds ${hidden === 1 ? 'it' : 'them'}.`;
}

/** `n` `noun`s, in the singular for one. */
function count(n: number, noun: string) {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/**
 * What a screen reader is told, politely, when the counts change (#57): the tabs' counts, or while
 * searching, how many sessions the search `found`.
 */
export function countsSaid(counts: Record<Tab, number>, found: number | null): string {
  if (found !== null) return found === 0 ? 'No sessions found' : `${count(found, 'session')} found`;
  return `${count(counts.all, 'session')}, ${counts['needs-you']} ${counts['needs-you'] === 1 ? 'needs' : 'need'} you, ${counts.working} working`;
}

/** The longest search query used (#57): the field takes no more, and anything longer is cut. */
export const MAX_QUERY = 200;

/**
 * `query`'s words, lower-cased, for a plain-text match: no character means anything special. Empty
 * for a blank query, which is no search. Only its first MAX_QUERY characters count.
 */
const queryWords = (query: string) => query.slice(0, MAX_QUERY).toLowerCase().split(/\s+/).filter(Boolean);

/** Whether `session`'s title or project holds every one of `words`. */
function matches(session: Listed, words: readonly string[]) {
  const text = `${session.title}\n${session.project ?? ''}`.toLowerCase();
  return words.every((word) => text.includes(word));
}

/**
 * Why the list shows no rows: there are no sessions at all, a search found none, or the open tab
 * lists none; null while it shows any.
 */
type EmptyNote = 'no-sessions' | 'no-match' | 'empty-tab' | null;

/**
 * What the Session list shows at `now` on `tab` for search `query` (#57), a pure function of the
 * clock so the 48-hour edge is tested by hand: `sessions` (newest first, kept so within each group)
 * sorted into the tab's groups, empty ones left out. A search keeps the sessions whose title or
 * project holds each of its words; on All it also finds the hidden ones, under Older. `counts` are
 * each tab's sessions, each counted once in the group the open tab draws it in (not searching);
 * `hidden` is how many older sessions the 48-hour rule hides, said on All and only while not
 * searching. Each `kept`
 * session (opened from the list in this Peek: its id and the group its row was in then) stays in
 * that group, listed in its place, though reading it (or any change) would move or hide it, so
 * nothing goes from under the reader and Back finds its row (#57 ruling). Only while that group is
 * drawn: otherwise it is in its real group. Either way it is counted once, where the open tab draws
 * it, so each heading, tab count and `hidden` says the rows on screen, until the Peek closes (#91
 * ruling). Kept rows belong to the open tab: switching tabs lets them go (peek.ts), as closing does.
 */
export function listing<T extends Listed>(sessions: readonly T[], statuses: OverlayView['statuses'], now: number, tab: Tab, query: string, kept: ReadonlyMap<string, Group> = new Map()) {
  const words = queryWords(query);
  const searching = words.length > 0;
  const shownGroups = searching && tab === 'all' ? [...TAB_GROUPS.all, 'older' as const] : TAB_GROUPS[tab];
  const placed = sessions.map((session) => ({ session, group: groupOf(session, statuses, now), keptGroup: kept.get(session.id) }));
  /** The group each session is drawn in when `drawn` are the groups on screen: its kept one if drawn, else its own. */
  const groupIn = (drawn: readonly Group[], { group, keptGroup }: (typeof placed)[number]) => (keptGroup !== undefined && drawn.includes(keptGroup) ? keptGroup : group);
  const shown: Record<Group, T[]> = { 'needs-you': [], working: [], recent: [], older: [] };
  for (const entry of placed) shown[groupIn(shownGroups, entry)].push(entry.session);
  // Each session counts once, in the group the open tab's list (not searching) draws it in.
  const countedIn = placed.map((entry) => groupIn(TAB_GROUPS[tab], entry));
  const counted = (counting: Tab) => countedIn.filter((group) => TAB_GROUPS[counting].includes(group)).length;
  const groups = shownGroups
    .map((group) => ({ group, rows: shown[group].filter((session) => matches(session, words)) }))
    .filter(({ rows }) => rows.length > 0);
  const empty: EmptyNote = sessions.length === 0 ? 'no-sessions' : groups.length > 0 ? null : searching ? 'no-match' : 'empty-tab';
  return {
    groups,
    counts: { all: counted('all'), 'needs-you': counted('needs-you'), working: counted('working') } satisfies Record<Tab, number>,
    hidden: tab === 'all' && !searching ? shown.older.length : 0,
    /** How many sessions the search found, or null while not searching. */
    found: searching ? groups.reduce((sum, { rows }) => sum + rows.length, 0) : null,
    empty,
  };
}
