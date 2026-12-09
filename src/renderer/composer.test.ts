import { describe, expect, it, vi } from 'vitest';
import type { SessionSummary } from '../providers/provider';
import type { PeekApi, ReplyUpdate } from '../shared/ipc';
import { createComposer, type ComposerElements } from './composer';

// The thread's composer (#62), driven through its page elements: small stand-ins that keep what the
// composer sets and fire the listeners it adds, so no DOM is needed.
type Listener = (event: Record<string, unknown>) => void;
function fake<T extends object>(fields: T) {
  const listeners = new Map<string, Listener[]>();
  return Object.assign(fields, {
    addEventListener: (type: string, listener: Listener) => listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    fire: (type: string, event: Record<string, unknown> = {}) => {
      const fired = { preventDefault: () => {}, ...event };
      listeners.get(type)?.forEach((listener) => listener(fired));
      return fired;
    },
  });
}

function setUp() {
  const dot = { dataset: {} as Record<string, string> };
  const form = fake({ hidden: true, requestSubmit: () => form.fire('submit') });
  const elements = {
    form,
    box: fake({ value: '', maxLength: 0 }),
    send: { disabled: true },
    note: { dataset: {} as Record<string, string>, querySelector: () => dot },
    noteText: { textContent: 'Sent with claude on your own account' },
    openFoot: { hidden: false },
    pending: { hidden: true, replaceChildren: vi.fn() },
  };
  let reply: (update: ReplyUpdate) => void = () => {};
  const peek = {
    send: vi.fn(() => Promise.resolve()),
    draft: vi.fn(),
    onReply: (listener: (update: ReplyUpdate) => void) => (reply = listener),
  };
  const composer = createComposer(peek as unknown as PeekApi, { render: () => [], atNewest: () => true, toNewest: () => {} }, elements as unknown as ComposerElements);
  const type = (text: string) => {
    elements.box.value = text;
    elements.box.fire('input');
  };
  return {
    elements,
    peek,
    composer,
    type,
    reply: (update: Omit<ReplyUpdate, 'id' | 'items'>) => reply({ id: 's', items: [], ...update }),
    replyFor: (id: string, update: Omit<ReplyUpdate, 'id' | 'items'>) => reply({ id, items: [], ...update }),
  };
}

const session = { id: 's', canReply: true } as SessionSummary;
const flush = () => new Promise((resolve) => setTimeout(resolve));

describe('the composer (#62)', () => {
  it('sends with Enter; Shift+Enter, and the Enter that ends an IME composition, do not', () => {
    const { elements, peek, composer, type } = setUp();
    composer.setReleased(['s']);
    composer.show(session);
    type('Run the tests');

    elements.box.fire('keydown', { key: 'Enter', shiftKey: true });
    elements.box.fire('keydown', { key: 'Enter', isComposing: true });
    expect(peek.send).not.toHaveBeenCalled();

    elements.box.fire('keydown', { key: 'Enter' });
    expect(peek.send).toHaveBeenCalledWith({ id: 's', text: 'Run the tests' });
    expect(elements.box.value).toBe('');
  });

  it('does not send with Enter while Send is off on a held session: the failure and the reply stay', () => {
    const { elements, peek, composer, type, reply } = setUp();
    composer.setReleased(['s']);
    composer.show(session);
    type('Try it');
    elements.form.fire('submit');
    composer.setReleased([]); // A terminal opened it during the reply.
    reply({ state: 'failed', problem: 'No answer in time, so the reply was stopped' });
    peek.send.mockClear();

    elements.box.fire('keydown', { key: 'Enter' });

    expect(elements.send.disabled).toBe(true);
    expect(peek.send).not.toHaveBeenCalled();
    expect(elements.box.value).toBe('Try it');
    expect(elements.noteText.textContent).toBe('No answer in time, so the reply was stopped');
  });

  it('sends one reply at a time', () => {
    const { elements, peek, composer, type } = setUp();
    composer.setReleased(['s']);
    composer.show(session);
    type('one');
    elements.form.fire('submit');
    type('two');
    elements.form.fire('submit');

    expect(peek.send).toHaveBeenCalledTimes(1);
    expect(elements.send.disabled).toBe(true);
    expect(elements.noteText.textContent).toBe('Working…');
  });

  it('says so when main could not take the reply, and puts it back', async () => {
    const { elements, peek, composer, type } = setUp();
    peek.send.mockReturnValueOnce(Promise.reject(new Error('gone')));
    composer.setReleased(['s']);
    composer.show(session);
    type('hello');
    elements.form.fire('submit');
    await flush();

    expect(elements.noteText.textContent).toBe('Couldn’t send this reply');
    expect(elements.box.value).toBe('hello');
  });

  it('keeps a failure in view while the session is held: the note, the reply back in the box, Send off until it is released', () => {
    const { elements, composer, type, reply } = setUp();
    composer.setReleased(['s']);
    composer.show(session);
    type('Try it');
    elements.form.fire('submit');
    composer.setReleased([]); // Held during the reply (its own claude, or a terminal).

    reply({ state: 'failed', problem: 'No answer in time, so the reply was stopped' });

    expect(elements.form.hidden).toBe(false);
    expect(elements.openFoot.hidden).toBe(true);
    expect(elements.noteText.textContent).toBe('No answer in time, so the reply was stopped');
    expect(elements.note.dataset.status).toBe('problem');
    expect(elements.box.value).toBe('Try it');
    expect(elements.send.disabled).toBe(true);

    composer.setReleased(['s']);
    expect(elements.send.disabled).toBe(false);
    expect(elements.noteText.textContent).toBe('No answer in time, so the reply was stopped');
  });

  it('drops the failure when the user leaves the thread: back on a held session, it shows Open Claude', () => {
    const { elements, composer, type, reply } = setUp();
    composer.setReleased(['s']);
    composer.show(session);
    type('Try it');
    elements.form.fire('submit');
    composer.setReleased([]);
    reply({ state: 'failed', problem: 'Claude Code couldn’t finish the reply' });

    composer.hide();
    composer.show(session);

    expect(elements.form.hidden).toBe(true);
    expect(elements.openFoot.hidden).toBe(false);
  });

  it('puts a failed reply back only when nothing new was typed meanwhile', () => {
    const { elements, composer, type, reply } = setUp();
    composer.setReleased(['s']);
    composer.show(session);
    type('first');
    elements.form.fire('submit');
    type('second');

    reply({ state: 'failed', problem: 'Claude Code couldn’t finish the reply' });

    expect(elements.box.value).toBe('second');
  });

  it('holds the Peek open only while the shown box holds text, and lets go when the thread is left', () => {
    const { peek, composer, type } = setUp();
    composer.setReleased(['s']);
    composer.show(session);

    type('half');
    type('');
    type('half a thought');
    composer.hide();

    expect(peek.draft.mock.calls).toEqual([[true], [false], [true], [false]]);
  });

  it("says the page's own hint when nothing is under way", () => {
    const { elements, composer } = setUp();
    elements.noteText.textContent = 'A hint from the page';
    composer.setReleased(['s']);
    composer.show(session);
    expect(elements.noteText.textContent).toBe('Sent with claude on your own account');
  });
});

describe("the composer for a new session's first turn (#64)", () => {
  const starting = { id: 's', canReply: false } as SessionSummary;

  it('shows the first message and its answer streaming, Working, then Done, as for a reply', () => {
    const { elements, composer, reply } = setUp();
    composer.started('s', 'Set up the project');
    composer.show(starting);

    expect(elements.form.hidden).toBe(false);
    expect(elements.noteText.textContent).toBe('Working…');
    expect(elements.pending.hidden).toBe(false);
    reply({ state: 'done', problem: null });
    expect(elements.noteText.textContent).toBe('Done');
  });

  it('takes an update main sent before the page knew the id', () => {
    const { elements, composer, reply } = setUp();
    reply({ state: 'done', problem: null }); // A fast first turn, over before the start was answered.

    composer.started('s', 'hi');
    composer.show(starting);

    expect(elements.noteText.textContent).toBe('Done');
  });

  it('puts the first message back with the reason when the early update is a failure (a fast not-signed-in start)', () => {
    const { elements, composer, reply } = setUp();
    reply({ state: 'failed', problem: 'Claude Code isn’t signed in. Run claude in a terminal to sign in.' });

    composer.started('s', 'Set up the project');
    composer.show(starting);

    expect(elements.noteText.textContent).toBe('Claude Code isn’t signed in. Run claude in a terminal to sign in.');
    expect(elements.box.value).toBe('Set up the project');
  });

  it('keeps the newest 8 early updates only: an older one is dropped, and its start shows Working', () => {
    const { elements, composer, replyFor } = setUp();
    for (let n = 0; n <= 8; n++) replyFor(`e${n}`, { state: 'done', problem: null });

    composer.started('e0', 'first');
    composer.show({ id: 'e0', canReply: false } as SessionSummary);
    expect(elements.noteText.textContent).toBe('Working…');

    composer.started('e1', 'second');
    composer.show({ id: 'e1', canReply: false } as SessionSummary);
    expect(elements.noteText.textContent).toBe('Done');
  });
});
