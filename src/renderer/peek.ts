import type { SessionSummary } from '../providers/provider';
import type { PeekApi } from '../shared/ipc';
import { age } from './age';
import { element } from './element';

declare global {
  interface Window {
    peek: PeekApi;
  }
}

// The Session list (#56): draws the rows it is sent, newest first. Everything in a row comes from
// transcript files, so it goes in as text only, never markup.
const rows = document.getElementById('sessions')!;
const empty = document.getElementById('empty')!;
const scope = document.getElementById('scope')!;
/** How often the ages ("4 m") are redrawn while nothing else changes. */
const AGE_REDRAW_MS = 60_000;

let sessions: SessionSummary[] | null = null;

/** One row: mark, title and age, then the Provider and project, or a note if it couldn't be read. */
function row(session: SessionSummary, now: number) {
  const item = element('li', 'row');
  const badge = element('span', 'mark', session.mark);
  badge.setAttribute('aria-hidden', 'true');
  const when = element('time', 'age', age(session.lastActivity, now));
  when.dateTime = new Date(session.lastActivity).toISOString();
  when.title = new Date(session.lastActivity).toLocaleString();
  const title = element('span', 'title', session.title);
  title.title = session.title; // A cut title reads in full on hover, until the thread view (#58) shows it.
  const line1 = element('div', 'line1');
  line1.append(title, when);
  const where = [session.provider, session.project].filter(Boolean).join(' · ');
  const line2 = session.problem ? element('div', 'note', session.problem) : element('div', 'where', where);
  const body = element('div', 'body');
  body.append(line1, line2);
  item.append(badge, body);
  return item;
}

function draw() {
  if (sessions === null) return; // Nothing heard yet: no empty note for a list still loading.
  const now = Date.now();
  rows.replaceChildren(...sessions.map((session) => row(session, now)));
  empty.hidden = sessions.length > 0;
  scope.textContent = `${sessions.length} ${sessions.length === 1 ? 'session' : 'sessions'} on this computer`;
}

window.peek.onSessions((next) => {
  sessions = next;
  draw();
});
setInterval(draw, AGE_REDRAW_MS);
