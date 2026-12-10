import type { SessionSummary } from '../providers/provider';
import type { Approval, ApprovalAnswer } from '../shared/approval';
import type { PeekApi } from '../shared/ipc';
import { byId } from './element';

/** The page elements the Approval panel draws in (peek.html). */
export interface ApprovalPanelElements {
  panel: HTMLElement;
  title: HTMLElement;
  waited: HTMLElement;
  reason: HTMLElement;
  input: HTMLElement;
  more: HTMLButtonElement;
  rule: HTMLElement;
  note: HTMLElement;
  allow: HTMLButtonElement;
  deny: HTMLButtonElement;
  always: HTMLButtonElement;
}

const pageElements = (): ApprovalPanelElements => ({
  panel: byId('approval'),
  title: byId('approval-title'),
  waited: byId('approval-waited'),
  reason: byId('approval-reason'),
  input: byId('approval-input'),
  more: byId('approval-more') as HTMLButtonElement,
  rule: byId('approval-rule'),
  note: byId('approval-note'),
  allow: byId('approval-allow') as HTMLButtonElement,
  deny: byId('approval-deny') as HTMLButtonElement,
  always: byId('approval-always') as HTMLButtonElement,
});

/** An input longer than this, in lines or characters, is clipped until Show all. */
const CLIP_LINES = 6;
const CLIP_CHARS = 400;
/** How often "Waiting 12 s" is redrawn while the panel shows. */
const TICK_MS = 1_000;
/**
 * How long a newly drawn Approval's buttons stay off (#63 ruling), as browsers do for permission
 * prompts: a click or double-click meant for the one before (answered, or gone from the terminal)
 * can't land on it. They also stay off until a press or key already held is let go.
 */
export const ARM_MS = 700;

/**
 * The Approval the thread of `session` shows (#63 ruling): the oldest waiting for it, and only for
 * a session run in a terminal (canAnswer, #62's entrypoint rule). The desktop app's and unknown
 * sessions show Open Claude instead.
 */
export function panelApproval(session: Pick<SessionSummary, 'id' | 'canAnswer'> | null, approvals: readonly Approval[]): Approval | null {
  if (session === null || !session.canAnswer) return null;
  return approvals.find((approval) => approval.session === session.id) ?? null; // The list comes oldest first.
}

/** How long an Approval heard at `since` has waited by `now`: seconds, then minutes, then hours. */
export function waited(since: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  if (seconds < 60) return `Waiting ${seconds} s`;
  if (seconds < 3600) return `Waiting ${Math.floor(seconds / 60)} m`;
  return `Waiting ${Math.floor(seconds / 3600)} h`;
}

/**
 * The thread's Approval panel (#63): for the shown session, what the Agent wants to run (the tool and
 * its input, as text only, a long one clipped until Show all), why if the request says, how long it
 * has waited, and Allow, Deny and Always in this project (with the exact rule Always adds; its slot
 * kept but empty when none is offered, so Deny and Allow never move). An answer goes only from a
 * click by the user (`isTrusted`), for the Approval its buttons were drawn for, once they are armed
 * (ARM_MS): nothing takes focus here, and no key answers by default. Main takes one answer per
 * one-time id, only for the Approval shown; one it no longer takes (the terminal answered first)
 * just goes, with no error. `page` is where presses and keys are watched (the window).
 */
export function createApprovalPanel(peek: PeekApi, els: ApprovalPanelElements = pageElements(), now: () => number = Date.now, page: EventTarget = window) {
  let shown: Pick<SessionSummary, 'id' | 'canAnswer'> | null = null;
  let approvals: Approval[] = [];
  /** The id an answer was sent for, while main has yet to say. */
  let sending: string | null = null;
  /** The id whose input was expanded with Show all. */
  let expanded: string | null = null;
  let ticker: ReturnType<typeof setInterval> | undefined;
  /** The Approval the buttons were last drawn for, and when they arm. */
  let drawn: string | null = null;
  let armsAt = 0;
  let arming: ReturnType<typeof setTimeout> | undefined;
  /**
   * A press or keys held on the page; one held when an Approval is drawn keeps it off until let go.
   * Keys by `code`; all count as let go when the window loses focus, the page is hidden or shown, or
   * the Peek closes or opens (see letGo).
   */
  let pressed = false;
  const keys = new Set<string>();
  let heldUntilRelease = false;
  const holding = () => pressed || keys.size > 0;
  /**
   * Set for the rest of the task a release armed the buttons in, or a key repeated in: the click
   * that release or repeat brings (Enter clicks on every repeat) is not an answer.
   */
  let refusing = false;
  const refuseThisTask = () => {
    refusing = true;
    setTimeout(() => (refusing = false), 0);
  };

  const armed = () => now() >= armsAt && !heldUntilRelease;

  function draw() {
    const approval = panelApproval(shown, approvals);
    els.panel.hidden = approval === null;
    clearInterval(ticker);
    els.note.textContent = approval !== null && sending === approval.id ? 'Sending…' : '';
    if (approval?.id !== drawn) {
      drawn = approval?.id ?? null;
      armsAt = now() + ARM_MS;
      heldUntilRelease = holding();
      clearTimeout(arming);
      arming = setTimeout(draw, ARM_MS);
    }
    if (approval === null) return;
    els.title.textContent = `Claude Code wants to use ${approval.tool}`;
    els.reason.hidden = approval.reason === null;
    els.reason.textContent = approval.reason ?? '';
    els.input.textContent = approval.input;
    const long = approval.input.split('\n').length > CLIP_LINES || approval.input.length > CLIP_CHARS;
    els.more.hidden = !long;
    els.panel.dataset.clipped = String(long && expanded !== approval.id);
    const hiddenLines = approval.input.split('\n').length - CLIP_LINES;
    els.more.textContent = expanded === approval.id ? 'Show less' : hiddenLines > 0 ? `Show all (${hiddenLines} more lines)` : 'Show all';
    els.more.setAttribute('aria-expanded', String(expanded === approval.id));
    // No rule: Always's slot stays, empty, so Deny and Allow keep their places for the next one.
    els.always.style.visibility = approval.rule === null ? 'hidden' : '';
    els.rule.hidden = approval.rule === null;
    els.rule.textContent = approval.rule === null ? '' : `Always adds ${approval.rule} to this project’s local Claude Code settings`;
    const off = sending === approval.id || !armed();
    for (const button of [els.allow, els.deny]) button.disabled = off;
    els.always.disabled = off || approval.rule === null;
    const tick = () => (els.waited.textContent = waited(approval.since, now()));
    tick();
    ticker = setInterval(tick, TICK_MS);
  }

  function answer(choice: ApprovalAnswer, event: Event) {
    const approval = panelApproval(shown, approvals);
    // Only the Approval the buttons show, armed, and not already on its way.
    if (!event.isTrusted || refusing || approval === null || approval.id !== drawn || !armed() || sending === approval.id) return;
    if (choice === 'always' && approval.rule === null) return;
    sending = approval.id;
    draw();
    const settled = (taken: boolean) => {
      if (sending === approval.id) sending = null;
      // Not taken: it waits no more (answered in the terminal first). Main's next list drops it too.
      if (!taken) approvals = approvals.filter(({ id }) => id !== approval.id);
      draw();
    };
    peek.answer({ id: approval.id, answer: choice }).then(settled, () => settled(false));
  }

  /** A press or key was let go: once nothing is held, a drawn Approval held off arms (not this task). */
  function released() {
    if (holding() || !heldUntilRelease) return;
    heldUntilRelease = false;
    refuseThisTask();
    draw();
  }
  /** A press let go of by letGo before its pointerup came: that pointerup's click is not an answer. */
  let stalePress = false;
  page.addEventListener('pointerdown', () => ((pressed = true), (stalePress = false)), true);
  page.addEventListener('pointerup', () => {
    if (stalePress) refuseThisTask();
    stalePress = pressed = false;
    released();
  }, true);
  page.addEventListener('keydown', (event) => {
    const { code, repeat } = event as KeyboardEvent;
    keys.add(code);
    if (repeat) refuseThisTask();
  }, true);
  page.addEventListener('keyup', (event) => (keys.delete((event as KeyboardEvent).code), released()), true);
  /**
   * Everything held counts as let go: its keyup or pointerup goes elsewhere. Esc closes the Peek on
   * its keydown, and a Peek shown or hidden without taking focus fires no blur, so a hold left from
   * before would keep every later Approval off until some key was pressed and let go here. A press
   * may still be down, though: its pointerup, if it comes, brings a click that never answers.
   */
  const letGo = () => {
    stalePress ||= pressed;
    pressed = false;
    keys.clear();
    released();
  };
  page.addEventListener('blur', letGo);
  page.addEventListener('visibilitychange', letGo);
  let peekClosed: boolean | null = null;
  peek.onView(({ peek: state }) => {
    const closed = state === 'closed';
    if (closed === peekClosed) return; // Its focus changing alone lets nothing go.
    peekClosed = closed;
    letGo();
  });
  els.allow.addEventListener('click', (event) => answer('allow', event));
  els.deny.addEventListener('click', (event) => answer('deny', event));
  els.always.addEventListener('click', (event) => answer('always', event));
  els.more.addEventListener('click', () => {
    const approval = panelApproval(shown, approvals);
    expanded = approval && expanded !== approval.id ? approval.id : null;
    draw();
  });
  peek.onApprovals((next) => {
    approvals = next;
    draw();
  });

  /** Shows the panel for `session`'s Approval, if one waits. */
  function show(session: Pick<SessionSummary, 'id' | 'canAnswer'>) {
    shown = session;
    draw();
  }

  return {
    show,
    /** The shown session as the newest list has it. */
    follow: show,
    /** Leaves the thread. */
    hide() {
      shown = null;
      draw();
    },
  };
}
