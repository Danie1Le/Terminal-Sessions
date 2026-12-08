import { ipcRenderer } from 'electron';
import { IPC } from '../shared/ipc';
import { createDraftTracker } from './draft';

/**
 * Draft detection for the Peek (#4): the only script the overlay puts into claude.ai.
 *
 * It runs in Electron's isolated world, so claude.ai's own scripts can neither see nor call it, and
 * it never changes the page. What it reads, and nothing else:
 *   - which element has keyboard focus (`document.activeElement`), to remember every text box the
 *     user has had focus in: a textarea, a contenteditable editor, or a text-like input (draft.ts).
 *     No claude.ai-specific selectors, so a redesign doesn't silently break it;
 *   - whether any of those boxes still on the page holds non-whitespace text.
 * It sends the main process one boolean, "draft is empty", when that changes. Never the text itself.
 *
 * It checks on a short interval as well as on `input`, `paste` and `focusin`: claude.ai focuses its
 * composer on load (so clicking it fires no `focusin`), its editor takes a paste without an `input`
 * event, and it clears the box on send without one either.
 */
const RECHECK_MS = 250;

const drafts = createDraftTracker();
// Unknown at first, so each page load reports once: a reload drops any draft the last page held.
let lastEmpty: boolean | undefined;

function report() {
  const empty = !drafts.hasDraft(document.activeElement);
  if (empty === lastEmpty) return;
  lastEmpty = empty;
  ipcRenderer.send(IPC.draftEmpty, empty);
}

for (const type of ['input', 'paste', 'focusin']) document.addEventListener(type, report, true);
setInterval(report, RECHECK_MS);
report();
