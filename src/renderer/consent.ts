import type { ConsentApi, HooksStatus } from '../shared/ipc';
import { byId, element } from './element';
import { hookRows, offUntilAdded } from './hook-rows';
import { drawStatus } from './status-line';

declare global {
  interface Window {
    consent: ConsentApi;
  }
}

// The first-run hooks consent screen (#7): shows exactly what would be added, then asks. The main
// process closes the window once the answer is saved; a file it can't change keeps it open and says why.
// Closing it, or Esc, adds nothing and takes nothing out (#137 ruling; main's hookChoice.closedUnanswered).
const buttons = [byId('decline'), byId('accept')] as HTMLButtonElement[];
const status = byId('status');
let drawn = false;
/**
 * The new events' entries the page first drew, if it asks about only those (#62): kept, so a failed
 * Add redraws the same list with the problem under it, never every entry under this title.
 */
let asked: HooksStatus['newEntries'] = null;

/**
 * Asks about only the events a newer version adds (#62) when there are any: the hooks already there
 * stay, and Not now (or closing it) leaves everything as it is until the next start asks again.
 */
function askAboutNew(events: string[]) {
  byId('title').textContent = 'Add the new Code session hooks?';
  byId('lede').textContent = `This version of Terminal-Sessions uses more Claude Code hooks than you added. Only the entries below are added; the hooks you have stay as they are. Until they are, ${offUntilAdded(events)}.`;
  byId('decline').textContent = 'Not now';
  byId('accept').textContent = 'Add';
  byId('closing').textContent = 'Closing this window is the same as Not now: nothing changes, and Terminal-Sessions asks again next start.';
}

function draw(next: HooksStatus) {
  if (!drawn && next.newEntries) {
    asked = next.newEntries;
    askAboutNew(Object.keys(asked));
  }
  const hooks = asked ?? next.entries;
  byId('file').textContent = next.file;
  byId('json').textContent = JSON.stringify({ hooks }, null, 2);
  byId('entries').replaceChildren(
    ...hookRows(hooks).map((row) => {
      const item = element('li', 'entry');
      const dot = element('span', 'status-dot');
      dot.dataset.status = row.status;
      dot.ariaHidden = 'true'; // The words say the same.
      item.append(
        dot,
        element('code', 'event', row.label),
        element('span', 'meaning', row.meaning),
        ...row.handlers.map((handler) => element('code', 'handler', handler)),
      );
      return item;
    }),
  );
  drawStatus(status, next.problem);
  // Answerable only now that the entries are drawn; focus starts on the first choice.
  buttons.forEach((button) => (button.disabled = false));
  if (!drawn) buttons[0].focus();
  drawn = true;
}

buttons.forEach((button) =>
  button.addEventListener('click', () => {
    buttons.forEach((b) => (b.disabled = true)); // One answer at a time.
    void window.consent.answer(button.id === 'accept').then(draw);
  }),
);

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') window.close();
});

void window.consent.hooksStatus().then(draw);
