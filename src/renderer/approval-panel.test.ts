import { describe, expect, it, vi } from 'vitest';
import type { SessionSummary } from '../providers/provider';
import type { Approval, ApprovalChoice } from '../shared/approval';
import type { PeekApi } from '../shared/ipc';
import { createApprovalPanel, panelApproval, waited, type ApprovalPanelElements } from './approval-panel';

// The thread's Approval panel (#63), driven through its page elements: small stand-ins that keep
// what the panel sets and fire the listeners it adds, so no DOM is needed.
type Listener = (event: Record<string, unknown>) => void;
function fake<T extends object>(fields: T) {
  const listeners = new Map<string, Listener[]>();
  return Object.assign(fields, {
    addEventListener: (type: string, listener: Listener) => listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    fire: (type: string, event: Record<string, unknown> = {}) => listeners.get(type)?.forEach((listener) => listener(event)),
  });
}
const text = () => ({ textContent: '', hidden: false });
const button = () => fake({ disabled: false, hidden: false, textContent: '', setAttribute: () => {} });

const SESSION = '11111111-2222-4333-8444-555555555555';
const shown = (canAnswer = true) => ({ id: SESSION, canAnswer }) as SessionSummary;
const write: Approval = { id: 'a'.repeat(32), session: SESSION, tool: 'Write', input: '{\n  "file_path": "x.txt"\n}', reason: null, rule: 'Write', since: 1_000 };
const flush = () => new Promise((resolve) => setTimeout(resolve));

function setUp(now = 13_000) {
  const elements = {
    panel: { hidden: true, dataset: {} as Record<string, string> },
    title: text(),
    waited: text(),
    reason: text(),
    input: text(),
    more: button(),
    rule: text(),
    note: text(),
    allow: button(),
    deny: button(),
    always: button(),
  };
  let push: (approvals: Approval[]) => void = () => {};
  const peek = {
    onApprovals: (listener: (approvals: Approval[]) => void) => (push = listener),
    answer: vi.fn((_choice: ApprovalChoice) => Promise.resolve(true)),
  };
  const panel = createApprovalPanel(peek as unknown as PeekApi, elements as unknown as ApprovalPanelElements, () => now);
  /** A click as the user's pointer or keyboard makes it; `isTrusted: false` is one a script made. */
  const click = (name: 'allow' | 'deny' | 'always', isTrusted = true) => elements[name].fire('click', { isTrusted });
  return { elements, peek, panel, push: (approvals: Approval[]) => push(approvals), click };
}

describe('the Approval panel (#63)', () => {
  it('shows what the Agent wants to run, why, how long it has waited, and the rule Always adds', () => {
    const { elements, panel, push } = setUp();
    panel.show(shown());
    push([{ ...write, reason: 'Save the notes' }]);

    expect(elements.panel.hidden).toBe(false);
    expect(elements.title.textContent).toBe('Claude Code wants to use Write');
    expect(elements.input.textContent).toBe(write.input);
    expect(elements.reason).toMatchObject({ hidden: false, textContent: 'Save the notes' });
    expect(elements.waited.textContent).toBe('Waiting 12 s');
    expect(elements.rule.textContent).toContain('Write');
    expect(elements.always.hidden).toBe(false);
  });

  it('hides Always when no exact rule is offered, and the reason when there is none', () => {
    const { elements, panel, push } = setUp();
    panel.show(shown());
    push([{ ...write, rule: null }]);
    expect(elements.always.hidden).toBe(true);
    expect(elements.rule.hidden).toBe(true);
    expect(elements.reason.hidden).toBe(true);
  });

  it('only for a session run in a terminal: the desktop app\'s or an unknown one shows Open Claude instead', () => {
    const { elements, panel, push } = setUp();
    push([write]);
    panel.show(shown(false));
    expect(elements.panel.hidden).toBe(true);
    panel.show(shown(true));
    expect(elements.panel.hidden).toBe(false);
  });

  it('only for the session shown, and goes when the list no longer holds it (answered elsewhere), with no error', () => {
    const { elements, panel, push } = setUp();
    panel.show(shown());
    push([{ ...write, session: '99999999-2222-4333-8444-555555555555' }]);
    expect(elements.panel.hidden).toBe(true);
    push([write]);
    expect(elements.panel.hidden).toBe(false);
    push([]);
    expect(elements.panel.hidden).toBe(true);
    expect(elements.note.textContent).toBe('');
  });

  it.each(['allow', 'deny', 'always'] as const)('sends %s for its one-time id on a click, once', async (answer) => {
    const { peek, panel, push, click, elements } = setUp();
    panel.show(shown());
    push([write]);

    click(answer);
    click(answer); // A double click sends nothing more while the first is on its way.

    expect(peek.answer).toHaveBeenCalledTimes(1);
    expect(peek.answer).toHaveBeenCalledWith({ id: write.id, answer });
    expect([elements.allow.disabled, elements.deny.disabled, elements.always.disabled]).toEqual([true, true, true]);
  });

  it('never answers without a real click: a click made by a script sends nothing', () => {
    const { peek, panel, push, click } = setUp();
    panel.show(shown());
    push([write]);
    click('allow', false);
    expect(peek.answer).not.toHaveBeenCalled();
  });

  it('drops an Approval main no longer takes (answered in the terminal first) without an error', async () => {
    const { peek, panel, push, click, elements } = setUp();
    peek.answer.mockResolvedValueOnce(false);
    panel.show(shown());
    push([write]);
    click('allow');
    await flush();
    expect(elements.panel.hidden).toBe(true);
    expect(elements.note.textContent).toBe('');
  });

  it('shows the next one waiting for the session once the first is answered', () => {
    const { elements, panel, push } = setUp();
    const second = { ...write, id: 'b'.repeat(32), tool: 'Bash', input: 'npm test' };
    panel.show(shown());
    push([write, second]);
    expect(elements.title.textContent).toContain('Write');
    push([second]);
    expect(elements.title.textContent).toContain('Bash');
    expect([elements.allow.disabled, elements.deny.disabled]).toEqual([false, false]);
  });

  it('clips a long input and expands it on Show all', () => {
    const { elements, panel, push } = setUp();
    panel.show(shown());
    push([{ ...write, input: 'line\n'.repeat(50) }]);
    expect(elements.more.hidden).toBe(false);
    expect(elements.panel.dataset.clipped).toBe('true');
    elements.more.fire('click', { isTrusted: true });
    expect(elements.panel.dataset.clipped).toBe('false');
    expect(elements.more.textContent).toBe('Show less');
    push([write]); // A short one: nothing to expand.
    expect(elements.more.hidden).toBe(true);
  });

  it('draws HTML-like and control-character input as the text it is', () => {
    const { elements, panel, push } = setUp();
    panel.show(shown());
    const odd = '<img src=x onerror=alert(1)> ␛[2J';
    push([{ ...write, input: odd, tool: '<b>Write</b>' }]);
    expect(elements.input.textContent).toBe(odd);
    expect(elements.title.textContent).toBe('Claude Code wants to use <b>Write</b>');
  });

  it('hides with the thread', () => {
    const { elements, panel, push } = setUp();
    panel.show(shown());
    push([write]);
    panel.hide();
    expect(elements.panel.hidden).toBe(true);
  });
});

describe('panelApproval', () => {
  it('is the oldest Approval (main lists them oldest first) for a terminal-run session shown, else none', () => {
    const later = { ...write, id: 'b'.repeat(32), since: 2_000 };
    const elsewhere = { ...write, id: 'c'.repeat(32), session: 'other' };
    expect(panelApproval(shown(), [elsewhere, write, later])).toBe(write);
    expect(panelApproval(shown(false), [write])).toBeNull();
    expect(panelApproval(null, [write])).toBeNull();
  });
});

describe('waited', () => {
  it('says how long in seconds, then minutes, then hours', () => {
    expect(waited(1_000, 1_000)).toBe('Waiting 0 s');
    expect(waited(1_000, 500)).toBe('Waiting 0 s'); // A clock set back.
    expect(waited(0, 59_999)).toBe('Waiting 59 s');
    expect(waited(0, 60_000)).toBe('Waiting 1 m');
    expect(waited(0, 3_599_999)).toBe('Waiting 59 m');
    expect(waited(0, 3_600_000)).toBe('Waiting 1 h');
  });
});
