import type { SessionSummary, Thread } from '../providers/provider';
import type { PeekApi } from '../shared/ipc';
import { createApprovalPanel } from './approval-panel';
import { createComposer } from './composer';
import { byId, element } from './element';
import { where } from './list-state';
import { changeText, followsNewest, openFoot, threadState, type Step } from './thread-state';

/** What the foot says (openFoot) for a session run in a terminal, with our hooks off and on, and for another Provider's. */
const FOOT_NOTES = {
  hooks: () => 'Replying from here needs Terminal-Sessions’ Code session hooks',
  terminal: () => 'Replying from here works once this session closes in a terminal with the hooks on',
  elsewhere: (provider: string) => `Reply in ${provider}: find this session there`,
} as const;

/**
 * The Peek's thread view (#58): one session's header, its newest steps and its foot, an Approval
 * waiting (#63, approval-panel.ts), the composer (#62, composer.ts) or Open Claude, drawn from `peek.thread` as text only, never markup. `show` opens a session on
 * its newest step; `follow` keeps it current as the Session list changes; `hide` stops reading.
 * A live update is drawn only while the reader is at the newest step. Scrolled up, the view stays
 * still (text never moves under a reader) and a "New steps" button offers the jump back.
 */
export function createThreadView(peek: PeekApi, onCurrent: () => void = () => {}) {
  const view = byId('thread');
  const scroller = byId('steps');
  const stepList = byId('items');
  const openNote = byId('open-note');
  /** What the foot says while Open Claude works, as the page first draws it. */
  const replyHint = openNote.textContent ?? '';
  const openClaude = byId('open-claude');
  const openHooks = byId('open-hooks');
  /** Whether our SessionStart hook is in (OverlayView.startHooked). */
  let startHooked = false;
  /** The foot drawn now (openFoot). */
  let foot: ReturnType<typeof openFoot> = 'claude';
  /** The session shown, or null while hidden. */
  let shown: SessionSummary | null = null;
  /** Counts reads, so an answer that arrives after another session was shown is dropped. */
  let reads = 0;
  /** The shown session's last activity when its thread was last read: a newer one means read it again. */
  let readActivity = 0;
  /** Whether a read of the shown thread is still under way. */
  let reading = false;
  /** The thread last drawn, as JSON: an update that changes nothing the reader sees is dropped. */
  let drawn = '';
  /** The newest thread, read while the reader was scrolled up; drawn when they get to the newest step. */
  let pending: Thread | null = null;
  /** Announced politely when the button joins it, so a screen reader hears it without the reader moving. */
  const newStepsSlot = byId('new-steps-slot');
  const newSteps = element('button', 'button primary new-steps', 'New steps');
  newSteps.type = 'button';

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

  /** Draws `thread` (null: still reading) and scrolls to its newest step. */
  function draw(thread: Thread | null) {
    drawn = JSON.stringify(thread);
    dropPending();
    const state = threadState(thread);
    stepList.replaceChildren(...state.steps.map(step));
    byId('earlier').hidden = !state.earlier;
    const note = byId('thread-note');
    note.textContent = state.note ?? '';
    note.hidden = state.note === null;
    note.classList.toggle('reading', thread === null);
    scroller.scrollTop = scroller.scrollHeight;
    if (thread !== null) composer.threadDrawn(thread);
  }

  function dropPending() {
    pending = null;
    newSteps.remove();
  }

  /** Gives the steps keyboard focus, so the arrow keys and Page Up scroll the thread. */
  const focus = () => scroller.focus({ preventScroll: true });

  /** Draws the newest thread held back while the reader was scrolled up, and follows from here. */
  function resume() {
    if (pending === null) return;
    draw(pending);
    focus(); // The button just left; keep the arrow keys on the thread.
    onCurrent();
  }

  const atNewest = () => followsNewest(scroller.scrollHeight, scroller.scrollTop, scroller.clientHeight);
  const composer = createComposer(peek, {
    render: (items) => threadState({ items, earlier: false, problem: null }).steps.map(step),
    atNewest,
    toNewest: () => (scroller.scrollTop = scroller.scrollHeight),
  });
  const approval = createApprovalPanel(peek);

  /**
   * Whether the newest reply is on screen: the shown thread is read as far as the session's last
   * activity, nothing newer is held back behind "New steps", no read is under way, and the reader is
   * at the newest step. A reader scrolled up has not reached the reply, which may yet be listed: a
   * Done that arrives before its line (or after it) waits until they get there (#60).
   */
  function current() {
    return shown !== null && !reading && pending === null && shown.lastActivity === readActivity && atNewest();
  }

  /** Reads the shown session's thread: drawn at once when `opening` or the reader is at the newest step, else held behind "New steps". */
  async function read(opening: boolean) {
    const ticket = ++reads;
    readActivity = shown!.lastActivity;
    reading = true;
    const thread = await peek.thread(shown!.id).catch((): Thread => ({ items: [], earlier: false, problem: 'Couldn’t read this session' }));
    if (ticket !== reads) return;
    reading = false;
    if (JSON.stringify(thread) === drawn) dropPending(); // Nothing the reader can see changed.
    else if (opening || atNewest()) draw(thread);
    else {
      pending = thread;
      newStepsSlot.append(newSteps);
      return; // Held back: not on screen yet.
    }
    onCurrent();
  }

  /** Shows `session`'s thread, opening on its newest step, with keyboard focus on the steps if `focusSteps`. */
  function show(session: SessionSummary, focusSteps = true) {
    shown = session;
    drawHead(session);
    draw(null);
    drawOpenFoot(true);
    composer.show(session);
    approval.show(session);
    view.hidden = false;
    if (focusSteps) focus();
    void read(true);
  }

  /** Hides the view; a read still under way is for a thread no longer shown. */
  function hide() {
    shown = null;
    reads++;
    reading = false;
    dropPending();
    composer.hide();
    approval.hide();
    view.hidden = true;
  }

  /**
   * Keeps the shown thread current from the latest Session list: a new title in the header, new
   * steps read in if its Code session has moved on since it was last read. Closing the Peek hides the
   * thread (peek.ts), so nothing is read while it is closed (#91 ruling).
   */
  function follow(sessions: SessionSummary[]) {
    const fresh = shown && sessions.find((session) => session.id === shown!.id);
    if (!fresh) return;
    shown = fresh;
    drawHead(fresh);
    drawOpenFoot();
    composer.follow(fresh);
    approval.follow(fresh);
    if (fresh.lastActivity !== readActivity) void read(false);
  }

  newSteps.addEventListener('click', resume);
  // Reaching the newest step by scrolling resumes following too.
  scroller.addEventListener('scroll', () => {
    if (!atNewest()) return;
    if (pending !== null) resume();
    else onCurrent(); // Scrolled down to a reply already drawn: its Done counts as read now.
  });
  /**
   * The foot shown in place of the composer (openFoot): Open Claude; for a terminal-run session with
   * our hooks off, why replying from here needs them and a button to their consent window; with
   * them on, that replying from here waits for its terminal. Redrawn only when that changes, or
   * when `opening`, so Open Claude's own note stays until then.
   */
  function drawOpenFoot(opening = false) {
    const next = shown === null ? 'claude' : openFoot(shown, startHooked);
    if (next === foot && !opening) return;
    foot = next;
    openNote.textContent = next === 'claude' ? replyHint : FOOT_NOTES[next](shown!.provider);
    openClaude.hidden = next !== 'claude';
    openHooks.hidden = next !== 'hooks';
  }

  openHooks.addEventListener('click', () => peek.openHooks());
  openClaude.addEventListener('click', async () => {
    const opened = await peek.openClaude();
    openNote.textContent = opened ? replyHint : 'Couldn’t open the Claude app. Is it installed?';
  });

  /** Whether our SessionStart hook is in now (OverlayView.startHooked). */
  function setStartHooked(next: boolean) {
    startHooked = next;
    drawOpenFoot();
  }

  return { show, hide, follow, focus, setReleased: composer.setReleased, setStartHooked, started: composer.started, isShown: () => shown !== null, shownId: () => shown?.id ?? null, current };
}
