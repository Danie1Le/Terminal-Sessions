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
 * has waited, and Allow, Deny and Always in this project (with the exact rule Always adds; hidden
 * when none is offered). An answer goes only from a click by the user (`isTrusted`): nothing takes
 * focus here, and no key answers by default. Main takes one answer per one-time id; one it no longer
 * takes (the terminal answered first) just goes, with no error.
 */
export function createApprovalPanel(peek: PeekApi, els: ApprovalPanelElements = pageElements(), now: () => number = Date.now) {
  let shown: Pick<SessionSummary, 'id' | 'canAnswer'> | null = null;
  let approvals: Approval[] = [];
  /** The id an answer was sent for, while main has yet to say. */
  let sending: string | null = null;
  /** The id whose input was expanded with Show all. */
  let expanded: string | null = null;
  let ticker: ReturnType<typeof setInterval> | undefined;

  function draw() {
    const approval = panelApproval(shown, approvals);
    els.panel.hidden = approval === null;
    clearInterval(ticker);
    els.note.textContent = approval !== null && sending === approval.id ? 'Sending…' : '';
    if (approval === null) return;
    els.title.textContent = `Claude Code wants to use ${approval.tool}`;
    els.reason.hidden = approval.reason === null;
    els.reason.textContent = approval.reason ?? '';
    els.input.textContent = approval.input;
    const long = approval.input.split('\n').length > CLIP_LINES || approval.input.length > CLIP_CHARS;
    els.more.hidden = !long;
    els.panel.dataset.clipped = String(long && expanded !== approval.id);
    els.more.textContent = expanded === approval.id ? 'Show less' : 'Show all';
    els.more.setAttribute('aria-expanded', String(expanded === approval.id));
    els.always.hidden = els.rule.hidden = approval.rule === null;
    els.rule.textContent = approval.rule === null ? '' : `Always adds ${approval.rule} to this project’s local Claude Code settings`;
    const busy = sending === approval.id;
    for (const button of [els.allow, els.deny, els.always]) button.disabled = busy;
    const tick = () => (els.waited.textContent = waited(approval.since, now()));
    tick();
    ticker = setInterval(tick, TICK_MS);
  }

  function answer(choice: ApprovalAnswer, event: Event) {
    const approval = panelApproval(shown, approvals);
    if (!event.isTrusted || approval === null || sending === approval.id) return;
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
