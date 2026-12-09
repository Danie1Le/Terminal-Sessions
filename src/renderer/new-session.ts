import { MAX_REPLY_CHARS, type FolderChoice, type PeekApi } from '../shared/ipc';
import { byId, element } from './element';

/** What the note says while a start runs. */
const STARTING = 'Starting Claude Code…';
const NO_FOLDER = 'No folder chosen';
/** What it says when main could not take the start at all. */
const NOT_STARTED = 'Couldn’t start Claude Code';
const CHOOSE_FAILED = 'Couldn’t open the folder dialog';

/** The page elements the form draws in and listens to: the page's own by default, a test's stand-ins otherwise. */
export interface NewSessionElements {
  view: HTMLElement;
  form: HTMLFormElement;
  folderPath: HTMLElement;
  choose: HTMLButtonElement;
  box: HTMLTextAreaElement;
  start: HTMLButtonElement;
  note: HTMLElement;
  noteText: HTMLElement;
}

const pageElements = (): NewSessionElements => ({
  view: byId('new'),
  form: byId('new-form') as HTMLFormElement,
  folderPath: byId('folder-path'),
  choose: byId('choose-folder') as HTMLButtonElement,
  box: byId('first-message') as HTMLTextAreaElement,
  start: byId('start') as HTMLButtonElement,
  note: byId('new-note'),
  noteText: byId('new-note-text'),
});

/**
 * The New session form (#64): a project folder, picked only in the system's folder dialog that main
 * runs (the page never names a path), and the first message, which is required. Start runs one
 * Claude Code turn there; once main answers with the new session's id, `onStarted` shows its thread.
 * A problem says why in the note and leaves the message in the box to try again. The message stays
 * across Back and the Peek closing, until a start takes it. While open, the form holds the Peek open
 * (`hold`): the dialog takes the pointer and focus away from it.
 */
export function createNewSession(
  peek: PeekApi,
  hold: (held: boolean) => void,
  onStarted: (id: string, text: string) => void,
  { view, form, folderPath, choose, box, start, note, noteText }: NewSessionElements = pageElements(),
) {
  const hint = noteText.textContent ?? '';
  box.maxLength = MAX_REPLY_CHARS;

  let folder: string | null = null;
  /** Whether the dialog, or a start, is under way: nothing else can be pressed meanwhile. */
  let choosing = false;
  let starting = false;

  /** The folder, the note (a problem, Starting…, or the hint) and what can be pressed. */
  function draw(problem: string | null = null) {
    folderPath.dataset.empty = String(folder === null);
    // A <bdi>: a path drawn right to left (to keep its end in view) still reads left to right.
    folderPath.replaceChildren(folder === null ? NO_FOLDER : element('bdi', '', folder));
    folderPath.title = folder ?? '';
    const busy = choosing || starting;
    note.dataset.status = problem !== null ? 'problem' : starting ? 'working' : '';
    note.querySelector<HTMLElement>('.status-dot')!.dataset.status = starting ? 'working' : 'idle';
    noteText.textContent = problem ?? (starting ? STARTING : hint);
    choose.disabled = busy;
    box.readOnly = busy;
    start.disabled = busy || folder === null || box.value.trim() === '';
  }

  const take = (choice: FolderChoice) => {
    folder = choice.folder;
    return choice.problem;
  };

  choose.addEventListener('click', async () => {
    choosing = true;
    draw();
    const problem = await peek.chooseFolder().then(take, () => CHOOSE_FAILED);
    choosing = false;
    draw(problem);
  });
  box.addEventListener('input', () => draw());
  // Enter starts, as Send does in the composer; Shift+Enter is a new line. Not the Enter that ends an IME composition.
  box.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    form.requestSubmit();
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (start.disabled) return;
    const text = box.value;
    starting = true;
    draw();
    const { id, problem } = await peek.start({ text }).catch(() => ({ id: null, problem: NOT_STARTED }));
    starting = false;
    if (id === null) return draw(problem ?? NOT_STARTED);
    box.value = '';
    draw();
    onStarted(id, text);
  });

  return {
    isShown: () => !view.hidden,
    /**
     * Opens the form on the folder main has now, with `problem` in the note (a start that failed
     * after it ran, #64) and `text` back in the box, if given.
     */
    async show(problem: string | null = null, text?: string) {
      view.hidden = false;
      hold(true);
      if (text !== undefined && box.value === '') box.value = text;
      draw(problem);
      box.focus();
      const answer = await peek.folder().catch((): FolderChoice => ({ folder: null, problem: null }));
      if (!choosing) folder = answer.folder;
      draw(problem);
    },
    hide() {
      view.hidden = true;
      hold(false);
    },
  };
}
