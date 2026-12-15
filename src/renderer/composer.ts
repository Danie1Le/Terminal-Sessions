import type { SessionSummary, Thread, ThreadItem } from '../providers/provider';
import { MAX_REPLY_CHARS, type PeekApi, type ReplyUpdate } from '../shared/ipc';
import { byId, submitOnEnter } from './element';
import { canSendNow, composerShown, sentShown } from './thread-state';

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
/** The same for a reply typed into the Claude app (appReply), whose answer the app runs. */
const TYPING = 'Typing it into the Claude app…';
const TYPED = 'Sent in the Claude app';
/** What the note says under the box of a session the Claude app runs. */
const APP_HINT = 'Typed into this session in the Claude app';
/** What it says when main could not take the reply at all. */
const NOT_SENT = 'Couldn’t send this reply';
/** How many updates for ids this page doesn't know yet are kept: a start's, heard before its id was answered (#64). */
const EARLY_KEPT = 8;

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
 * A new session's first turn (#64) shows the same way, its first message as the reply sent
 * (`started`).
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
  /** The newest update for each id not sent from here yet, the newest EARLY_KEPT: a start's, before its id came back. */
  const early = new Map<string, ReplyUpdate>();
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
   * is under way, and the session can take one (canSendNow). A failure stays in view on a held
   * session, but only one that can take a reply can be sent to.
   */
  function sendable(): boolean {
    if (shown === null || box.value.trim() === '' || sent.get(shown.id)?.state === 'working') return false;
    return canSendNow(shown, released);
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
    const app = shown.appReply;
    noteText.textContent = working ? (app ? TYPING : WORKING) : reply?.state === 'done' ? (app ? TYPED : DONE) : (reply?.problem ?? (app ? APP_HINT : hint));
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
  submitOnEnter(box, form);
  box.addEventListener('input', () => {
    if (shown === null) return;
    if (box.value === '') drafts.delete(shown.id);
    else drafts.set(shown.id, box.value);
    drawFoot();
  });

  /** A ReplyUpdate from main. A failed reply goes back in the box, unless something new was typed there meanwhile. */
  function heard(update: ReplyUpdate) {
    const reply = sent.get(update.id);
    if (reply === undefined) {
      // Not a reply this page sent: perhaps a start whose id it hasn't heard yet.
      early.delete(update.id);
      early.set(update.id, update);
      if (early.size > EARLY_KEPT) early.delete(early.keys().next().value!);
      return;
    }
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
    /** A new session `id` started from here with `text` (#64): its first turn shows as a reply sent. */
    started(id: string, text: string) {
      sent.set(id, { id, state: 'working', items: [], problem: null, text, streaming: true });
      const heardEarly = early.get(id);
      early.delete(id);
      if (heardEarly) heard(heardEarly);
    },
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
