import type { ConsentApi, HooksStatus } from '../shared/ipc';
import { hookRows } from './hook-rows';

declare global {
  interface Window {
    consent: ConsentApi;
  }
}

// The first-run hooks consent screen (#7): shows exactly what would be added, then asks. The main
// process closes the window once the answer is saved; a file it can't change keeps it open and says why.
// Closing it, or Esc, is the same as Don't add.
const buttons = [document.getElementById('decline'), document.getElementById('accept')] as HTMLButtonElement[];
const status = document.getElementById('status')!;
let drawn = false;

/** Text-only elements: nothing from the main process is ever parsed as markup. */
const element = (tag: string, className: string, text = '') => Object.assign(document.createElement(tag), { className, textContent: text });

function draw(next: HooksStatus) {
  const hooks = next.entries;
  document.getElementById('file')!.textContent = next.file;
  document.getElementById('json')!.textContent = JSON.stringify({ hooks }, null, 2);
  document.getElementById('entries')!.replaceChildren(
    ...hookRows(hooks).map((row) => {
      const item = element('li', 'entry');
      const dot = element('span', `dot ${row.status}`);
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
  status.dataset.tone = next.problem ? 'problem' : 'quiet';
  status.textContent = next.problem ?? '';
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
