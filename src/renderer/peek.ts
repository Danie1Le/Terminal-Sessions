import type { SessionSummary } from '../providers/provider';
import type { PeekApi } from '../shared/ipc';
import { age } from './age';
import { byId, element } from './element';
import { listState, moveSelection, where } from './list-state';
import { createThreadView } from './thread-view';

declare global {
  interface Window {
    peek: PeekApi;
  }
}

// The Session list (#56), and a session's thread in its place (#58, thread-view.ts). Everything
// drawn comes from transcript files, so it goes in as text only, never markup.
const list = byId('list');
const rows = byId('sessions');
const empty = byId('empty');
const scope = byId('scope');
const thread = createThreadView(window.peek);
/** How often the ages ("4 m") are redrawn while nothing else changes. */
const AGE_REDRAW_MS = 60_000;

let sessions: SessionSummary[] | null = null;
/** The row the keyboard selection is on, kept across redraws and while a thread is open. */
let selectedId: string | null = null;
/** The list's scroll position when a thread opened, given back on Back. */
let listScroll = 0;

/** One row: mark, title and age, then the Provider and project, or a note if it couldn't be read. Opens its thread. */
function row(session: SessionSummary, now: number) {
  const button = element('button', 'row');
  button.type = 'button';
  button.tabIndex = -1; // The selected row alone is a tab stop (select); the arrow keys move between them.
  button.dataset.id = session.id;
  const badge = element('span', 'mark', session.mark);
  badge.setAttribute('aria-hidden', 'true');
  const when = element('time', 'age', age(session.lastActivity, now));
  when.dateTime = new Date(session.lastActivity).toISOString();
  when.title = new Date(session.lastActivity).toLocaleString();
  const title = element('span', 'title', session.title);
  title.title = session.title; // A cut title reads in full on hover, and in its thread.
  const line1 = element('span', 'line1');
  line1.append(title, when);
  const line2 = session.problem ? element('span', 'note', session.problem) : element('span', 'where', where(session));
  const body = element('span', 'body');
  body.append(line1, line2);
  button.append(badge, body);
  button.addEventListener('click', () => openThread(session));
  const item = element('li', '');
  item.append(button);
  return item;
}

const rowButtons = () => [...rows.querySelectorAll<HTMLButtonElement>('button.row')];

function draw() {
  const state = listState(sessions);
  if (state === null) return; // Nothing heard yet: no empty note for a list still loading.
  const hadFocus = rows.contains(document.activeElement);
  const now = Date.now();
  rows.replaceChildren(...state.rows.map((session) => row(session, now)));
  empty.hidden = !state.empty;
  scope.textContent = state.scope;
  // The selection stays on its session through a redraw; the first row if that session is gone.
  const buttons = rowButtons();
  const selected = buttons.find((button) => button.dataset.id === selectedId) ?? buttons[0];
  if (selected !== undefined) select(selected, hadFocus && {});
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

/** Shows `session`'s thread in place of the list, remembering where the list was. */
function openThread(session: SessionSummary) {
  selectedId = session.id;
  listScroll = list.scrollTop;
  list.hidden = true;
  thread.show(session);
}

/** Back to the list, where it was: the same scroll position, and focus on the row that was opened. */
function back() {
  thread.hide();
  list.hidden = false;
  list.scrollTop = listScroll;
  const opened = rowButtons().find((button) => button.dataset.id === selectedId);
  if (opened !== undefined) select(opened, { preventScroll: true });
}

byId('back').addEventListener('click', back);
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  // Esc steps back one level: from a thread to the list, from the list out of the Peek.
  event.preventDefault();
  if (thread.isShown()) back();
  else window.peek.escape();
});

window.peek.onSessions((next) => {
  sessions = next;
  draw();
  thread.follow(next);
});
setInterval(draw, AGE_REDRAW_MS);
