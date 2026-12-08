import { ipcRenderer } from 'electron';
import { IPC } from '../shared/ipc';

/**
 * Draft detection for the Peek (#4): the only script the overlay puts into claude.ai.
 *
 * It runs in Electron's isolated world, so claude.ai's own scripts can neither see nor call it, and
 * it never changes the page. What it reads, and nothing else:
 *   - which element has keyboard focus (`document.activeElement`), to remember the text box the user
 *     last had focus in: a textarea, a contenteditable editor, or a non-password text input. No
 *     claude.ai-specific selectors, so a redesign doesn't silently break it;
 *   - whether that box still holds any non-whitespace text (and is still on the page).
 * It sends the main process one boolean, "draft is empty", when that changes. Never the text itself.
 *
 * It checks on a short interval as well as on `input`, `paste` and `focusin`: claude.ai focuses its
 * composer on load (so clicking it fires no `focusin`), its editor takes a paste without an `input`
 * event, and it clears the box on send without one either.
 */
const RECHECK_MS = 250;

let box: HTMLElement | null = null;
// Unknown at first, so each page load reports once: a reload drops any draft the last page held.
let lastEmpty: boolean | undefined;

/** The element, if it is a text box a reply can be typed into. */
function textBox(el: Element | null): HTMLElement | null {
  if (el instanceof HTMLTextAreaElement) return el;
  if (el instanceof HTMLInputElement) return el.type === 'password' ? null : el;
  if (el instanceof HTMLElement && el.isContentEditable) return el;
  return null;
}

function isEmpty(el: HTMLElement | null): boolean {
  if (!el?.isConnected) return true;
  // textContent, not innerText: no layout. Editor placeholders are CSS, so an empty editor reads "".
  const text = el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement ? el.value : (el.textContent ?? '');
  return text.trim() === '';
}

function report() {
  box = textBox(document.activeElement) ?? box;
  const empty = isEmpty(box);
  if (empty === lastEmpty) return;
  lastEmpty = empty;
  ipcRenderer.send(IPC.draftEmpty, empty);
}

for (const type of ['input', 'paste', 'focusin']) document.addEventListener(type, report, true);
setInterval(report, RECHECK_MS);
report();
