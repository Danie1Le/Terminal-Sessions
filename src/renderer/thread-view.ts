import type { SessionSummary, Thread } from '../providers/provider';
import type { PeekApi } from '../shared/ipc';
import { byId, element } from './element';
import { where } from './list-state';
import { changeText, threadState, type Step } from './thread-state';

/** How near the bottom (px) a reader counts as following the newest step, so new steps keep it in view. */
const FOLLOW_PX = 24;

/**
 * The Peek's thread view (#58): one session's header, its newest steps and the foot where the
 * composer (#62) goes, drawn from `peek.thread` as text only, never markup. `show` opens a session on
 * its newest step; `follow` keeps it current as the Session list changes; `hide` stops reading.
 */
export function createThreadView(peek: PeekApi) {
  const view = byId('thread');
  const scroller = byId('steps');
  const stepList = byId('items');
  const openNote = byId('open-note');
  /** What the foot says while Open Claude works, as the page first draws it. */
  const replyHint = openNote.textContent ?? '';
  /** The session shown, or null while hidden. */
  let shown: SessionSummary | null = null;
  /** Counts reads, so an answer that arrives after another session was shown is dropped. */
  let reads = 0;
  /** The shown session's last activity when its thread was last read: a newer one means read it again. */
  let readActivity = 0;

  /** The header: the session's mark, full title, Provider and project. */
  function drawHead(session: SessionSummary) {
    byId('thread-mark').textContent = session.mark;
    byId('thread-title').textContent = session.title;
    byId('thread-where').textContent = where(session);
  }

  /** One step: a message under its speaker's name (once per run), or a tool's one line. */
  function step(item: Step) {
    if (item.kind === 'tool') {
      const line = element('li', 'tool');
      const target = element('code', 'target', item.target);
      target.title = item.target;
      line.append(element('span', 'tool-name', item.tool), target, element('span', 'change', changeText(item.change)));
      return line;
    }
    const message = element('li', `msg ${item.kind}`);
    if (item.named) message.append(element('p', 'who', item.kind === 'you' ? 'You' : shown!.provider));
    message.append(element('p', 'text', item.text));
    return message;
  }

  /** Draws `thread` (null: still reading), keeping the newest step in view when `toNewest` or the reader followed it. */
  function draw(thread: Thread | null, toNewest: boolean) {
    const following = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= FOLLOW_PX;
    const state = threadState(thread);
    stepList.replaceChildren(...state.steps.map(step));
    byId('earlier').hidden = !state.earlier;
    const note = byId('thread-note');
    note.textContent = state.note ?? '';
    note.hidden = state.note === null;
    note.classList.toggle('reading', thread === null);
    if (toNewest || following) scroller.scrollTop = scroller.scrollHeight;
  }

  /** Reads the shown session's thread and draws it, at the newest step when `toNewest` or the reader was already there. */
  async function read(toNewest: boolean) {
    const ticket = ++reads;
    readActivity = shown!.lastActivity;
    const thread = await peek.thread(shown!.id).catch((): Thread => ({ items: [], earlier: false, problem: 'Couldn’t read this session' }));
    if (ticket === reads) draw(thread, toNewest);
  }

  /** Shows `session`'s thread, opening on its newest step, with keyboard focus on the steps. */
  function show(session: SessionSummary) {
    shown = session;
    drawHead(session);
    draw(null, true);
    openNote.textContent = replyHint;
    view.hidden = false;
    scroller.focus({ preventScroll: true }); // So the arrow keys and Page Up scroll the thread.
    void read(true);
  }

  /** Hides the view; a read still under way is for a thread no longer shown. */
  function hide() {
    shown = null;
    reads++;
    view.hidden = true;
  }

  /** Reads the shown thread again if its session has moved on since it was last read, unless the Peek is closed. */
  function catchUp() {
    if (shown !== null && !document.hidden && shown.lastActivity !== readActivity) void read(false);
  }

  /** Keeps the shown thread current from the latest Session list: a new title in the header, new steps read in. */
  function follow(sessions: SessionSummary[]) {
    const fresh = shown && sessions.find((session) => session.id === shown!.id);
    if (!fresh) return;
    shown = fresh;
    drawHead(fresh);
    catchUp();
  }

  // A working session changes every second: while the Peek is closed it isn't read, only on reopening.
  document.addEventListener('visibilitychange', catchUp);
  byId('open-claude').addEventListener('click', async () => {
    const opened = await peek.openClaude();
    openNote.textContent = opened ? replyHint : 'Couldn’t open the Claude app. Is it installed?';
  });

  return { show, hide, follow, isShown: () => shown !== null };
}
