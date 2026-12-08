import type { ConsentApi, HooksStatus } from '../shared/ipc';

declare global {
  interface Window {
    consent: ConsentApi;
  }
}

// The first-run hooks consent screen (#7): shows exactly what would be added, then asks. The main
// process closes the window once the answer is saved; a file it can't change keeps it open and says why.
const buttons = [document.getElementById('decline'), document.getElementById('accept')] as HTMLButtonElement[];
const status = document.getElementById('status')!;

function draw(next: HooksStatus) {
  document.getElementById('file')!.textContent = next.file;
  document.getElementById('entries')!.textContent = next.entries;
  status.dataset.tone = next.problem ? 'problem' : 'quiet';
  status.textContent = next.problem ?? '';
  buttons.forEach((button) => (button.disabled = false));
}

buttons.forEach((button) =>
  button.addEventListener('click', () => {
    buttons.forEach((b) => (b.disabled = true)); // One answer at a time.
    void window.consent.answer(button.id === 'accept').then(draw);
  }),
);

void window.consent.hooksStatus().then(draw);
