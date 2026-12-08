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

/** The Status each hook event gives a Code session (README "Claude Code hooks"), drawn with its dot. */
const MEANINGS: Record<string, { status: 'working' | 'done' | 'needs-approval' | 'idle'; text: string }> = {
  UserPromptSubmit: { status: 'working', text: 'Working' },
  Stop: { status: 'done', text: 'Done' },
  StopFailure: { status: 'done', text: 'Done, on an error' },
  Notification: { status: 'needs-approval', text: 'Needs approval' },
  PostToolUse: { status: 'working', text: 'Working again' },
  SessionEnd: { status: 'idle', text: 'Code session forgotten' },
};

type Group = { matcher?: string; hooks: { url: string; timeout: number }[] };

/** Text-only elements: nothing from the main process is ever parsed as markup. */
const element = (tag: string, className: string, text = '') => Object.assign(document.createElement(tag), { className, textContent: text });

function draw(next: HooksStatus) {
  const { hooks } = JSON.parse(next.entries) as { hooks: Record<string, Group[]> };
  document.getElementById('file')!.textContent = next.file;
  document.getElementById('json')!.textContent = next.entries;
  const handler = Object.values(hooks)[0][0].hooks[0];
  document.getElementById('handler')!.textContent = handler.url;
  document.getElementById('timeout')!.textContent = String(handler.timeout);
  document.getElementById('entries')!.replaceChildren(
    ...Object.entries(hooks).map(([event, [group]]) => {
      const meaning = MEANINGS[event];
      const row = element('li', 'entry');
      const dot = element('span', `dot ${meaning?.status ?? 'idle'}`);
      dot.ariaHidden = 'true'; // The words say the same.
      row.append(
        dot,
        element('code', 'event', group.matcher ? `${event} (${group.matcher})` : event),
        element('span', 'meaning', meaning?.text ?? ''),
      );
      return row;
    }),
  );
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
