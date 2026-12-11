import type { OverlayView } from '../overlay/overlay';
import type { SessionSummary } from '../providers/provider';
import type { PeekApi } from '../shared/ipc';
import { age } from './age';
import { createDraftHold } from './draft-hold';
import { byId, element } from './element';
import { doneToRead, moveSelection, rowStatus, where } from './list-state';
import { countsSaid, hiddenNote, listing, MAX_QUERY, tabAfter, type Group, type Tab } from './listing';
import { createNewSession } from './new-session';
import { isMac } from './platform';
import { drawTheme } from './theme';
import { createThreadView } from './thread-view';

declare global {
  interface Window {
    peek: PeekApi;
  }
}

// The Session list (#56) with its tabs, groups and search (#57), and a session's thread in its place
// (#58, thread-view.ts). Everything drawn comes from transcript files, so it goes in as text only, never markup.
const list = byId('list');
const scroller = byId('list-scroll');
const rows = byId('sessions');
const empty = byId('empty');
const nothing = byId('nothing');
const hiddenLine = byId('hidden-note');
const countsLine = byId('counts-said');
const search = byId('search') as HTMLInputElement;
const tablist = document.querySelector<HTMLElement>('[role="tablist"]')!;
const tabs = [...tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
/** The page's one draft hold: the composer's unsent text, or the New session form while open (#62, #64). */
const holdDraft = createDraftHold(window.peek.draft);
const thread = createThreadView({ ...window.peek, draft: (held) => holdDraft('composer', held) }, () => readShown());
const newSession = createNewSession(window.peek, (held) => holdDraft('new', held), started);
/** How often the ages ("4 m") and the 48-hour rule are redrawn while nothing else changes. */
const AGE_REDRAW_MS = 60_000;
/** Each group's heading on All. */
const GROUP_TITLE: Record<Group, string> = { 'needs-you': 'Needs you', working: 'Working', recent: 'Last 48 hours', older: 'Older' };
/** What a tab with no rows says. */
const EMPTY_TAB: Record<Tab, string> = {
  all: 'Nothing in the last 48 hours',
  'needs-you': 'Nothing needs you right now',
  working: 'Nothing is working right now',
};
list.tabIndex = -1; // Focus rests here between opens, never by Tab.
search.maxLength = MAX_QUERY;
window.peek.onTheme(drawTheme);
// macOS blurs what is behind the window (main/peek-look.ts); peek.css lets it through (#160).
document.documentElement.toggleAttribute('data-vibrant', isMac);
search.title = `Search all sessions (${isMac ? '⌘F' : 'Ctrl+F'})`;
search.setAttribute('aria-keyshortcuts', isMac ? 'Meta+F' : 'Control+F');

let sessions: SessionSummary[] | null = null;
/** The open tab. */
let tab: Tab = 'all';
/** Each session's Status that isn't Idle, from the latest OverlayView (#60). */
let statuses: OverlayView['statuses'] = {};
/** The session the open Peek was opened on (OverlayView.peekSession), and whether its thread is still to show. */
let peekSession: string | null = null;
let openPending = false;
/** Whether the Peek is open (any way), from the latest OverlayView. */
let peekOpen = false;
/** Whether the Peek has keyboard focus (the hotkey, or a click into it), from the latest OverlayView. */
let peekFocused = false;
/** The row the keyboard selection is on, kept across redraws and while a thread is open. */
let selectedId: string | null = null;
/** The list's scroll position when a thread opened, given back on Back. */
let listScroll = 0;
/** The sessions started from here whose first turn runs (#64), by id, with each first message: a thread opens once listed; a failure that left no session brings the form back. */
const starting = new Map<string, { text: string; opened: boolean }>();
/** A start that failed while the user was elsewhere: the form shows why, with its message, when next opened. */
let failedStart: { problem: string | null; text: string } | null = null;
/** Each session opened from the list in this Peek, with the group its row was in: held there until the Peek closes or the tab changes (#57 ruling). */
const kept = new Map<string, Group>();

/** The rows on the page, by session id: each is patched in place, so a push never rebuilds the one that has focus. */
const rowItems = new Map<string, HTMLLIElement>();
/** The latest session of each row, for its click. */
const latest = new Map<string, SessionSummary>();

/** Sets `node`'s text only if it changed, so an unchanged row stays untouched for a screen reader. */
function setText(node: Element, text: string) {
  if (node.textContent !== text) node.textContent = text;
}

/**
 * One new row, empty: mark, title and age; a Done reply's preview; then its Status, in words beside a
 * coloured dot, and the Provider and project or a note. Opens its thread.
 */
function createRow(id: string) {
  const button = element('button', 'row');
  button.type = 'button';
  button.tabIndex = -1; // The selected row alone is a tab stop (select); the arrow keys move between them.
  button.dataset.id = id;
  const badge = element('span', 'mark');
  badge.setAttribute('aria-hidden', 'true');
  const line1 = element('span', 'line1');
  line1.append(element('span', 'title'), element('time', 'age'));
  const dot = element('span', 'status-dot');
  dot.setAttribute('aria-hidden', 'true');
  const status = element('span', 'status');
  status.append(dot, element('span', 'status-label'));
  const meta = element('span', 'meta');
  meta.append(status, element('span', ''));
  const body = element('span', 'body');
  body.append(line1, element('span', 'preview'), meta);
  button.append(badge, body);
  button.addEventListener('click', () => openThread(latest.get(id)!));
  const item = element('li', '');
  item.append(button);
  return item;
}

/** Updates `item`'s row to show `session`, touching only what changed. */
function patchRow(item: HTMLLIElement, session: SessionSummary, now: number) {
  const q = <T extends Element>(selector: string) => item.querySelector<T>(selector)!;
  setText(q('.mark'), session.mark);
  const title = q<HTMLElement>('.title');
  setText(title, session.title);
  title.title = session.title; // A cut title reads in full on hover, and in its thread.
  const when = q<HTMLTimeElement>('.age');
  setText(when, age(session.lastActivity, now));
  when.dateTime = new Date(session.lastActivity).toISOString();
  when.title = new Date(session.lastActivity).toLocaleString();
  const { status, label, preview } = rowStatus(session, statuses);
  if (item.dataset.status !== status) {
    item.dataset.status = status; // peek.css keys the row on it too.
    q<HTMLElement>('.status-dot').dataset.status = status;
  }
  const previewLine = q<HTMLElement>('.preview');
  previewLine.hidden = preview === null;
  setText(previewLine, preview ?? '');
  const statusMark = q<HTMLElement>('.status');
  statusMark.hidden = status === 'idle';
  setText(q('.status-label'), label);
  const line2 = q<HTMLElement>('.meta > span:last-child');
  line2.className = session.problem ? 'note' : 'where';
  setText(line2, session.problem ?? where(session));
}

const rowButtons = () => [...rows.querySelectorAll<HTMLButtonElement>('button.row')];

/**
 * Brings the page's rows to `session`s' order. The row with focus is never moved: the others go
 * around it, because moving a focused node drops its focus.
 */
function reorder(items: HTMLLIElement[]) {
  if (items.every((item, i) => rows.children[i] === item)) return;
  const focused = items.findIndex((item) => item.contains(document.activeElement));
  if (focused < 0) return rows.append(...items);
  items.forEach((item, i) => {
    if (i < focused) rows.insertBefore(item, items[focused]);
    else if (i > focused) rows.append(item);
  });
}

/** Each group's heading on the page, by group, patched in place like the rows. */
const groupHeads = new Map<Group, HTMLLIElement>();

/** `group`'s heading, saying how many rows it holds. */
function groupHead(group: Group, size: number): HTMLLIElement {
  const item = groupHeads.get(group) ?? element('li', 'group');
  if (!item.firstChild) {
    item.setAttribute('role', 'presentation'); // A heading, not one of the list's items for a screen reader.
    const heading = element('h2', 'group-title', GROUP_TITLE[group]);
    heading.append(' ', element('span', 'count'));
    item.append(heading);
    groupHeads.set(group, item);
  }
  setText(item.querySelector('.count')!, String(size));
  return item;
}

/** Takes off the page every node of `nodes` whose key is not in `onPage`. */
function prune<K>(nodes: Map<K, HTMLLIElement>, onPage: Set<K>) {
  for (const [key, item] of nodes) {
    if (onPage.has(key)) continue;
    item.remove();
    nodes.delete(key);
  }
}

function draw() {
  if (sessions === null) return; // Nothing heard yet: no empty note for a list still loading.
  const hadFocus = rows.contains(document.activeElement);
  const before = rowButtons().map((button) => button.dataset.id);
  const focusedId = hadFocus ? (document.activeElement as HTMLElement).dataset.id : undefined;
  const now = Date.now();
  const view = listing(sessions, statuses, now, tab, search.value, kept);
  // Headings only on All: the other tabs are one group each, named by the tab.
  const headed = tab === 'all';
  const items: HTMLLIElement[] = [];
  for (const { group, rows: grouped } of view.groups) {
    if (headed) items.push(groupHead(group, grouped.length));
    for (const session of grouped) {
      const item = rowItems.get(session.id) ?? createRow(session.id);
      rowItems.set(session.id, item);
      latest.set(session.id, session);
      patchRow(item, session, now);
      if (item.dataset.group !== group) item.dataset.group = group;
      items.push(item);
    }
  }
  const shownIds = new Set(view.groups.flatMap(({ rows }) => rows.map(({ id }) => id)));
  for (const id of latest.keys()) if (!shownIds.has(id)) latest.delete(id);
  prune(rowItems, shownIds);
  prune(groupHeads, new Set(headed ? view.groups.map(({ group }) => group) : []));
  reorder(items);
  for (const button of tabs) setText(button.querySelector('.count')!, String(view.counts[button.dataset.tab as Tab]));
  empty.hidden = view.empty !== 'no-sessions';
  nothing.hidden = view.empty === null || view.empty === 'no-sessions';
  setText(nothing, view.empty === 'no-match' ? 'No sessions match your search' : EMPTY_TAB[tab]);
  const note = hiddenNote(view.hidden);
  hiddenLine.hidden = note === null;
  setText(hiddenLine, note ?? '');
  setText(countsLine, countsSaid(view.counts, view.found));
  // The selection stays on its session through a redraw; the first row if that session is gone.
  // Focus is never moved here: a row that has it keeps it. Only if its session is gone does the selection take it.
  // While a thread is shown the selection stays where it is: it names the session being read, and Back picks a row.
  const buttons = rowButtons();
  if (hadFocus && !rows.contains(document.activeElement)) {
    // The focused row left this tab: focus goes to the next row, else the previous, else the list's first (a search cleared round it), else the open tab, never <body>.
    const at = before.indexOf(focusedId);
    const near = [...before.slice(at + 1), ...before.slice(0, at).reverse()];
    const target = near.map((id) => buttons.find((button) => button.dataset.id === id)).find((button) => button !== undefined) ?? buttons[0];
    if (target !== undefined) select(target, {});
    else tabs.find((button) => button.dataset.tab === tab)?.focus();
    return;
  }
  const selected = buttons.find((button) => button.dataset.id === selectedId) ?? (thread.isShown() ? undefined : buttons[0]);
  if (selected !== undefined) select(selected, false);
}

/** Makes `button` the selected row and the list's one tab stop; gives it keyboard focus, with `focus`'s options, unless false. */
function select(button: HTMLButtonElement, focus: FocusOptions | false) {
  for (const other of rowButtons()) other.tabIndex = other === button ? 0 : -1;
  selectedId = button.dataset.id ?? null;
  if (focus) button.focus(focus);
}

rows.addEventListener('keydown', (event) => {
  const buttons = rowButtons();
  const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const to = current < 0 ? null : moveSelection(event.key, current, buttons.length);
  if (to === null) return; // Enter and Space press the row's button: they open it.
  event.preventDefault();
  select(buttons[to], {});
});

/** Shows `session`'s thread in place of the list, remembering where the list was. Opening it reads its Done (#60). */
function openThread(session: SessionSummary, focus = true) {
  openPending = false; // Any open ends a card's pending one: the user's own choice isn't pulled away later.
  newSession.hide();
  selectedId = session.id;
  // Its row stays where it is, read or not, so Back finds it and nothing goes from under the reader.
  const group = rowItems.get(session.id)?.dataset.group as Group | undefined;
  if (group !== undefined) kept.set(session.id, group);
  if (!list.hidden) listScroll = scroller.scrollTop;
  list.hidden = true;
  if (!focus) (document.activeElement as HTMLElement | null)?.blur(); // Nor on the list's row, hidden now.
  thread.show(session, focus);
  void window.peek.read(session.id);
}

/**
 * Opens the thread of the session the Peek was opened on from its Done card, once the list holds it
 * (a hook can report a session before its file is first listed).
 */
function openPeekSession() {
  const session = openPending && sessions?.find(({ id }) => id === peekSession);
  if (!session) return;
  // A hotkey open has the Peek focused: the thread takes the keyboard (arrows, Page Up). A pointer open doesn't, so no ring.
  openThread(session, peekFocused);
}

/**
 * A reply that finishes while its thread is on screen is read there (#60). Not one that finishes
 * while the Peek is closed, nor one held back behind "New steps": it counts once it is shown. The
 * session read is the one the thread shows, whatever row the list has selected.
 */
function readShown() {
  const id = doneToRead(thread.shownId(), thread.current(), peekOpen, statuses);
  if (id !== null) void window.peek.read(id);
}

/** Opens the New session form in place of the list or a thread (#64). */
function openNewSession() {
  if (thread.isShown()) back();
  if (!list.hidden) listScroll = scroller.scrollTop;
  list.hidden = true;
  void newSession.show(failedStart?.problem, failedStart?.text);
  failedStart = null;
}

/** From the New session form back to the list, where it was. */
function closeNewSession() {
  newSession.hide();
  list.hidden = false;
  scroller.scrollTop = listScroll;
  byId('new-session').focus();
}

/** A session started from the form (#64): its first turn shows in its thread, once the list holds it. */
function started(id: string, text: string) {
  starting.set(id, { text, opened: false });
  thread.started(id, text);
  openStarted();
}

/** Opens a started session's thread the first time the list holds it; never again once the user has left it. */
function openStarted() {
  for (const [id, start] of starting) {
    const session = !start.opened && sessions?.find((listed) => listed.id === id);
    if (!session) continue;
    start.opened = true;
    openThread(session);
  }
}

// How a started session's first turn ends (#64): one that failed and left no session to list
// brings the form back in place of its thread, saying why, with its message; shows that at once on
// the form if it is open; else it waits for the next New session.
window.peek.onReply(({ id, state, problem }) => {
  const start = starting.get(id);
  if (start === undefined || state === 'working') return;
  starting.delete(id);
  if (state !== 'failed' || sessions?.some((session) => session.id === id)) return;
  if (newSession.isShown()) return void newSession.show(problem, start.text);
  failedStart = { problem, text: start.text };
  if (thread.shownId() !== id) return;
  thread.hide(); // Its row is gone: nothing to go back to, nor to select.
  selectedId = null;
  openNewSession();
});

/** Back to the list, where it was: the same scroll position, and focus on the row that was opened. */
function back() {
  openPending = false;
  thread.hide();
  list.hidden = false;
  scroller.scrollTop = listScroll;
  const opened = rowButtons().find((button) => button.dataset.id === selectedId);
  if (opened === undefined) {
    // Its row is gone: the list's first row becomes the tab stop (draw leaves the selection alone while a thread shows).
    const first = rowButtons()[0];
    if (first !== undefined) select(first, false);
    return;
  }
  select(opened, { preventScroll: true });
  // The list was re-sorted while the thread was open, so the row may have moved out of the restored view.
  opened.scrollIntoView({ block: 'nearest' });
}

/** Opens tab `next`, at the top of its list, giving its tab keyboard focus when `focus`. The caller draws. */
function openTab(next: Tab, focus: boolean) {
  for (const button of tabs) {
    const on = button.dataset.tab === next;
    button.setAttribute('aria-selected', String(on));
    button.tabIndex = on ? 0 : -1;
    if (on) {
      scroller.setAttribute('aria-labelledby', button.id);
      if (focus) button.focus();
    }
  }
  if (next === tab) return;
  tab = next;
  kept.clear(); // Another tab is another list: the opened row stays no longer.
  scroller.scrollTop = 0;
}

for (const button of tabs) {
  button.addEventListener('click', () => {
    openTab(button.dataset.tab as Tab, false);
    draw();
  });
}
tablist.addEventListener('keydown', (event) => {
  const next = tabAfter(event.key, tab);
  if (next === null) return;
  event.preventDefault();
  openTab(next, true);
  draw();
});

/** Whether the search box held a query at its last input. */
let searching = false;
// Search filters as it is typed, from the sessions already in memory: no file is read again. A new
// search starts on All, where older sessions are found too; a tab then narrows it (HIG: broad scope first).
search.addEventListener('input', () => {
  const was = searching;
  searching = search.value.trim() !== '';
  if (searching && !was) openTab('all', false);
  scroller.scrollTop = 0;
  draw();
});
search.addEventListener('keydown', (event) => {
  // Down to the first result, from where the arrow keys move as in the list; Enter opens it at once
  // (not the Enter that ends an IME composition).
  const first = rowButtons()[0];
  if (first === undefined || event.isComposing || (event.key !== 'ArrowDown' && event.key !== 'Enter')) return;
  event.preventDefault();
  if (event.key === 'Enter') first.click();
  else select(first, {});
});

/** Empties the search box, showing the whole tab again. */
function clearSearch() {
  search.value = '';
  search.dispatchEvent(new Event('input'));
}

byId('back').addEventListener('click', back);
byId('new-session').addEventListener('click', openNewSession);
byId('new-back').addEventListener('click', closeNewSession);
document.addEventListener('keydown', (event) => {
  if (event.key.toLowerCase() === 'f' && (isMac ? event.metaKey : event.ctrlKey) && !event.altKey && !event.shiftKey) {
    // Find: from a thread too, back to the list's search box.
    event.preventDefault();
    if (thread.isShown()) back();
    if (newSession.isShown()) closeNewSession();
    search.focus();
    search.select();
    return;
  }
  if (event.key !== 'Escape') return;
  // Esc steps back one level: from a thread to the list, from a search to the whole list, from the list out of the Peek.
  event.preventDefault();
  if (thread.isShown()) back();
  else if (newSession.isShown()) closeNewSession();
  else if (searching) clearSearch();
  else window.peek.escape();
});

window.peek.onSessions((next) => {
  sessions = next;
  draw();
  thread.follow(next);
  openPeekSession();
  openStarted();
});
window.peek.onView((view) => {
  thread.setReleased(view.released); // A composer only for a session no process holds (#62).
  thread.setStartHooked(view.startHooked); // Without our hooks, nothing is; the foot says so.
  if (JSON.stringify(view.statuses) !== JSON.stringify(statuses)) {
    statuses = view.statuses;
    draw();
  }
  if (peekOpen && view.peek === 'closed') {
    // The thread, the opened rows and the search are held only while the Peek stays open: a
    // hover-opened Peek shows the normal list (#91 ruling). A hidden thread is never read.
    if (thread.isShown()) back();
    if (newSession.isShown()) closeNewSession(); // Its message stays for the next open.
    kept.clear();
    if (search.value !== '') clearSearch();
    draw();
    // A closed list puts focus back on its top, so the next open's first Tab reaches the open tab.
    list.focus({ preventScroll: true });
  }
  peekOpen = view.peek !== 'closed';
  const focused = view.peek === 'open-focused';
  // Focus reaches a moment after the open: a card-opened thread, which took none, takes it now.
  if (focused && !peekFocused && thread.isShown() && document.activeElement === document.body) thread.focus();
  peekFocused = focused;
  readShown();
  if (view.peekSession === peekSession) return;
  peekSession = view.peekSession;
  openPending = peekSession !== null;
  openPeekSession();
});
setInterval(draw, AGE_REDRAW_MS);
