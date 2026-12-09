import type { SessionSummary, Thread, ThreadItem } from '../providers/provider';
import { MAX_REPLY_CHARS, type PeekApi, type ReplyUpdate } from '../shared/ipc';
import { byId } from './element';
import { composerShown, sentShown } from './thread-state';

/** The page elements the composer draws in (peek.html). */
export interface ComposerElements {
  form: HTMLFormElement;
  box: HTMLTextAreaElement;
  send: HTMLButtonElement;
  note: HTMLElement;
  noteText: HTMLElement;
  openFoot: HTMLElement;
  pending: HTMLElement;
}

const pageElements = (): ComposerElements => ({
  form: byId('composer') as HTMLFormElement,
  box: byId('reply') as HTMLTextAreaElement,
  send: byId('send') as HTMLButtonElement,
  note: byId('reply-note'),
  noteText: byId('reply-text'),
  openFoot: byId('open-foot'),
  pending: byId('pending'),
});

/** A reply sent from here, as last heard, with its text and whether the steps streamed for it still show. */
type Sent = ReplyUpdate & { text: string; streaming: boolean };

/** What it says while a reply runs, and once it is done. */
const WORKING = 'Working…';
const DONE = 'Done';
/** What it says when main could not take the reply at all. */
const NOT_SENT = 'Couldn’t send this reply';

/**
 * The thread's composer (#62): a reply box where the shown session can be replied to from here
 * (composerShown), Open Claude in its place everywhere else. Sending shows the reply and the steps
 * of its answer as they stream, under the thread, with Working then Done in its note, until the
 * session's file shows them; a failure says why in the note and puts the reply back to try again.
 *
 * A draft is kept per session until it is sent or cleared, through Back and the Peek closing (#91:
 * the Peek then reopens on the list), so a half-typed reply is never lost. While the shown composer
 * holds text it holds the Peek open (`peek.draft`, the Overlay's draftChanged).
 *
 * `render` draws thread steps as the thread view does; `atNewest`/`toNewest` keep a reader at the
 * newest step there as the answer streams in.
 */
export function createComposer(
  peek: PeekApi,
  view: { render(items: ThreadItem[]): HTMLElement[]; atNewest(): boolean; toNewest(): void },
  { form, box, send, note, noteText, openFoot, pending }: ComposerElements = pageElements(),
) {
  box.maxLength = MAX_REPLY_CHARS;
  /** What the note says when nothing is under way: the page's own text. */
  const hint = noteText.textContent ?? '';

  /** The session shown, or null while the thread is hidden. */
  let shown: SessionSummary | null = null;
  /** The sessions no process holds, from the latest OverlayView. */
  let released: readonly string[] = [];
  /** Unsent text by session. */
  const drafts = new Map<string, string>();
  /** The newest reply sent from here, by session. */
  const sent = new Map<string, Sent>();
  /** Whether the Peek was last told a draft holds it. */
  let holding = false;

  /** Tells main whether the shown composer holds text, when that changes. */
  function hold() {
    const held = shown !== null && !form.hidden && box.value.trim() !== '';
    if (held === holding) return;
    holding = held;
    peek.draft(held);
  }

  /**
   * Whether the box's text can be sent now, by the Send button or Enter: there is some, no reply
   * is under way, and the session no process holds was run in a terminal. A failure stays in view
   * on a held session, but only a released one can be sent to.
   */
  function sendable(): boolean {
    if (shown === null || box.value.trim() === '' || sent.get(shown.id)?.state === 'working') return false;
    return shown.canReply && released.includes(shown.id);
  }

  /** The composer or Open Claude, the note and the Send button, for the shown session. */
  function drawFoot() {
    if (shown === null) return hold();
    const reply = sent.get(shown.id) ?? null;
    form.hidden = !composerShown(shown, released, reply);
    openFoot.hidden = !form.hidden;
    const working = reply?.state === 'working';
    send.disabled = !sendable();
    const status = working ? 'working' : reply?.state === 'done' ? 'done' : null;
    note.dataset.status = status ?? (reply?.state === 'failed' ? 'problem' : '');
    note.querySelector<HTMLElement>('.status-dot')!.dataset.status = status ?? 'idle';
    noteText.textContent = working ? WORKING : reply?.state === 'done' ? DONE : (reply?.problem ?? hint);
    hold();
  }

  /** The reply sent and its streamed steps under the thread, while the file has yet to show them. */
  function drawPending() {
    const reply = shown && sent.get(shown.id);
    const streaming = reply && reply.streaming && reply.state !== 'failed' ? reply : null;
    const follow = view.atNewest();
    pending.replaceChildren(...(streaming ? view.render([{ kind: 'you', text: streaming.text }, ...streaming.items]) : []));
    pending.hidden = streaming === null;
    if (follow) view.toNewest();
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (shown === null || !sendable()) return;
    const text = box.value;
    const { id } = shown;
    sent.set(id, { id, state: 'working', items: [], problem: null, text, streaming: true });
    drafts.delete(id);
    box.value = '';
    drawFoot();
    drawPending();
    view.toNewest();
    peek.send({ id, text }).catch(() => heard({ id, state: 'failed', items: [], problem: NOT_SENT }));
  });
  // Enter sends, as in a chat; Shift+Enter is a new line. Not the Enter that ends an IME composition.
  box.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    form.requestSubmit();
  });
  box.addEventListener('input', () => {
    if (shown === null) return;
    if (box.value === '') drafts.delete(shown.id);
    else drafts.set(shown.id, box.value);
    drawFoot();
  });

  /** A ReplyUpdate from main. A failed reply goes back in the box, unless something new was typed there meanwhile. */
  function heard(update: ReplyUpdate) {
    const reply = sent.get(update.id);
    if (reply === undefined) return; // Not a reply this page sent.
    sent.set(update.id, { ...reply, ...update });
    if (update.state === 'failed' && !drafts.has(update.id)) {
      drafts.set(update.id, reply.text);
      if (shown?.id === update.id && box.value === '') box.value = reply.text;
    }
    drawFoot();
    drawPending();
  }
  peek.onReply(heard);

  return {
    /** Shows `session`'s composer, with its draft. */
    show(session: SessionSummary) {
      shown = session;
      box.value = drafts.get(session.id) ?? '';
      drawFoot();
      drawPending();
    },
    /** Leaves the thread: a failure it showed is done with (its reply stays as the draft). */
    hide() {
      if (shown && sent.get(shown.id)?.state === 'failed') sent.delete(shown.id);
      shown = null;
      pending.replaceChildren();
      hold();
    },
    /** The shown session as the newest list has it. */
    follow(session: SessionSummary) {
      shown = session;
      drawFoot();
    },
    /** The sessions no process holds now (OverlayView.released). */
    setReleased(next: readonly string[]) {
      released = next;
      drawFoot();
    },
    /** A thread read from the file was drawn: once it holds the reply sent, the streamed steps go. */
    threadDrawn(thread: Thread) {
      const reply = shown && sent.get(shown.id);
      if (!reply?.streaming || !sentShown(thread, reply.text)) return;
      reply.streaming = false;
      drawPending();
    },
  };
}
