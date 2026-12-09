import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FolderChoice, PeekApi, Started } from '../shared/ipc';
import { createNewSession, type NewSessionElements } from './new-session';

// The New session form (#64), driven through its page elements: small stand-ins that keep what the
// form sets and fire the listeners it adds, as composer.test.ts does, so no DOM is needed.
type Listener = (event: Record<string, unknown>) => void;
function fake<T extends object>(fields: T) {
  const listeners = new Map<string, Listener[]>();
  return Object.assign(fields, {
    addEventListener: (type: string, listener: Listener) => listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    fire: (type: string, event: Record<string, unknown> = {}) => {
      const fired = { preventDefault: vi.fn(), ...event };
      listeners.get(type)?.forEach((listener) => listener(fired));
      return fired;
    },
  });
}

const HINT = 'Runs claude in this folder on your own account';
const FOLDER = 'C:\\Users\\dan\\garden planner';
const flush = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => vi.stubGlobal('document', { createElement: (tag: string) => ({ tag }) }));
afterEach(() => vi.unstubAllGlobals());

function setUp({ folder = null as string | null } = {}) {
  const dot = { dataset: {} as Record<string, string> };
  const form = fake({ requestSubmit: () => form.fire('submit') });
  const folderPath = { dataset: {} as Record<string, string>, title: '', shown: [] as unknown[], replaceChildren: (...nodes: unknown[]) => (folderPath.shown = nodes) };
  const elements = {
    view: { hidden: true },
    form,
    folderPath,
    choose: fake({ disabled: false }),
    box: fake({ value: '', readOnly: false, maxLength: 0, focus: vi.fn() }),
    start: { disabled: true },
    note: { dataset: {} as Record<string, string>, querySelector: () => dot },
    noteText: { textContent: HINT },
  };
  const peek = {
    folder: vi.fn(async (): Promise<FolderChoice> => ({ folder, problem: null })),
    chooseFolder: vi.fn(async (): Promise<FolderChoice> => ({ folder: FOLDER, problem: null })),
    start: vi.fn(async (): Promise<Started> => ({ id: 'new-id', problem: null })),
  };
  const hold = vi.fn();
  const onStarted = vi.fn();
  const form$ = createNewSession(peek as unknown as PeekApi, hold, onStarted, elements as unknown as NewSessionElements);
  const type = (text: string) => {
    elements.box.value = text;
    elements.box.fire('input');
  };
  /** What the folder field shows: its text, or the folder in its <bdi>. */
  const shownFolder = () => {
    const [shown] = folderPath.shown as (string | { textContent: string })[];
    return typeof shown === 'string' ? shown : shown?.textContent;
  };
  return { elements, peek, hold, onStarted, form: form$, type, shownFolder };
}

describe('the New session form (#64)', () => {
  it('says No folder chosen, and Start waits for a folder and a message', async () => {
    const { elements, form, type, shownFolder } = setUp();
    await form.show();

    expect(shownFolder()).toBe('No folder chosen');
    expect(elements.folderPath.dataset.empty).toBe('true');
    type('Plan the garden');
    expect(elements.start.disabled).toBe(true);
  });

  it('keeps Start disabled for a blank or whitespace message once a folder is chosen', async () => {
    const { elements, form, type } = setUp({ folder: FOLDER });
    await form.show();

    for (const blank of ['', '  \n\t ']) {
      type(blank);
      expect(elements.start.disabled).toBe(true);
    }
    type('Plan the garden');
    expect(elements.start.disabled).toBe(false);
  });

  it('is busy while the dialog is open: nothing else can be pressed; then shows the folder', async () => {
    const { elements, peek, form, shownFolder } = setUp();
    await form.show();
    let answer: (choice: FolderChoice) => void = () => {};
    peek.chooseFolder.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));

    elements.choose.fire('click');
    expect(elements.choose.disabled).toBe(true);
    expect(elements.box.readOnly).toBe(true);
    expect(elements.start.disabled).toBe(true);
    answer({ folder: FOLDER, problem: null });
    await flush();

    expect(elements.choose.disabled).toBe(false);
    expect(elements.box.readOnly).toBe(false);
    expect(shownFolder()).toBe(FOLDER);
  });

  it('says why a folder was refused', async () => {
    const { elements, peek, form } = setUp();
    await form.show();
    peek.chooseFolder.mockResolvedValueOnce({ folder: null, problem: 'Choose a folder on this computer, not a network or device path' });

    elements.choose.fire('click');
    await flush();

    expect(elements.noteText.textContent).toBe('Choose a folder on this computer, not a network or device path');
    expect(elements.note.dataset.status).toBe('problem');
  });

  it('says so when the folder dialog could not open', async () => {
    const { elements, peek, form } = setUp();
    await form.show();
    peek.chooseFolder.mockRejectedValueOnce(new Error('no window'));

    elements.choose.fire('click');
    await flush();

    expect(elements.noteText.textContent).toBe('Couldn’t open the folder dialog');
    expect(elements.choose.disabled).toBe(false);
  });

  it('starts with Enter; Shift+Enter, and the Enter that ends an IME composition, do not', async () => {
    const { elements, peek, form, type } = setUp({ folder: FOLDER });
    await form.show();
    type('Plan the garden');

    expect(elements.box.fire('keydown', { key: 'Enter', shiftKey: true }).preventDefault).not.toHaveBeenCalled();
    expect(elements.box.fire('keydown', { key: 'Enter', isComposing: true }).preventDefault).not.toHaveBeenCalled();
    expect(peek.start).not.toHaveBeenCalled();
    expect(elements.box.fire('keydown', { key: 'Enter' }).preventDefault).toHaveBeenCalled();
    expect(peek.start).toHaveBeenCalledWith({ text: 'Plan the garden' });
  });

  it('shows Starting while main starts it, then clears the box and opens its thread', async () => {
    const { elements, peek, onStarted, form, type } = setUp({ folder: FOLDER });
    await form.show();
    type('Plan the garden');
    let answer: (started: Started) => void = () => {};
    peek.start.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));

    elements.form.fire('submit');
    expect(elements.noteText.textContent).toBe('Starting Claude Code…');
    expect(elements.note.dataset.status).toBe('working');
    expect(elements.start.disabled).toBe(true);
    expect(elements.box.readOnly).toBe(true);
    answer({ id: 'new-id', problem: null });
    await flush();

    expect(elements.box.value).toBe('');
    expect(onStarted).toHaveBeenCalledWith('new-id', 'Plan the garden');
  });

  it('says why main refused the start, keeping the message', async () => {
    const { elements, peek, onStarted, form, type } = setUp({ folder: FOLDER });
    await form.show();
    type('Plan the garden');
    peek.start.mockResolvedValueOnce({ id: null, problem: 'Claude Code isn’t signed in. Run claude in a terminal to sign in.' });

    elements.form.fire('submit');
    await flush();

    expect(elements.noteText.textContent).toBe('Claude Code isn’t signed in. Run claude in a terminal to sign in.');
    expect(elements.box.value).toBe('Plan the garden');
    expect(onStarted).not.toHaveBeenCalled();
  });

  it('says Couldn’t start Claude Code when the start call itself fails, keeping the message', async () => {
    const { elements, peek, form, type } = setUp({ folder: FOLDER });
    await form.show();
    type('Plan the garden');
    peek.start.mockRejectedValueOnce(new Error('no handler'));

    elements.form.fire('submit');
    await flush();

    expect(elements.noteText.textContent).toBe('Couldn’t start Claude Code');
    expect(elements.box.value).toBe('Plan the garden');
    expect(elements.start.disabled).toBe(false);
  });

  it('shows a failed start’s reason and message, but never over a message typed since', async () => {
    const { elements, form, type } = setUp({ folder: FOLDER });
    await form.show('Claude Code isn’t signed in. Run claude in a terminal to sign in.', 'First try');
    expect(elements.box.value).toBe('First try');
    expect(elements.noteText.textContent).toBe('Claude Code isn’t signed in. Run claude in a terminal to sign in.');

    type('Something new');
    await form.show('Claude Code isn’t signed in. Run claude in a terminal to sign in.', 'First try');

    expect(elements.box.value).toBe('Something new');
  });

  it('holds the Peek open while shown', async () => {
    const { hold, form, elements } = setUp();
    await form.show();
    expect(hold).toHaveBeenLastCalledWith(true);
    expect(form.isShown()).toBe(true);

    form.hide();

    expect(hold).toHaveBeenLastCalledWith(false);
    expect(elements.view.hidden).toBe(true);
  });
});
