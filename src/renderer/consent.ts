import type { CodexTrustWhy, ConsentApi, ConsentQuestions, HooksStatus } from '../shared/ipc';
import { byId, element } from './element';
import { hookRows, offUntilAdded } from './hook-rows';
import { CLAUDE_CODE, CODEX, type HookProviderKey } from '../shared/provider-keys';
import { drawStatus } from './status-line';

declare global {
  interface Window {
    consent: ConsentApi;
  }
}

// The hooks consent screen (#7): shows exactly what would be added, then asks: about the Claude Code
// hooks, the Codex hooks (#149), or both, each its own choice. The main process closes the window
// once every question it asks is answered; a file it can't change keeps it open and says why.
// Closing it, or Esc, adds nothing and takes nothing out (#137 ruling; main's hookChoice.closedUnanswered).

/** What the page asks about one Provider's hooks: its section, its choice in the footer, and the elements it draws into. */
interface Question {
  provider: HookProviderKey;
  section: HTMLElement;
  choice: HTMLElement;
  buttons: HTMLButtonElement[];
  status: HTMLElement;
  file: HTMLElement;
  json: HTMLElement;
  entries: HTMLElement;
  answer(yes: boolean): Promise<HooksStatus>;
  /** Drawn once already: later draws keep its focus and title. */
  drawn: boolean;
}

/** The question whose section is `section`, its choice `<section>-choice`, and its other elements' ids start with `prefix`. */
const question = (provider: HookProviderKey, section: string, prefix: string, answer: (yes: boolean) => Promise<HooksStatus>): Question => ({
  provider,
  section: byId(section),
  choice: byId(`${section}-choice`),
  buttons: [byId(`${prefix}decline`), byId(`${prefix}accept`)] as HTMLButtonElement[],
  status: byId(`${prefix}status`),
  file: byId(`${prefix}file`),
  json: byId(`${prefix}json`),
  entries: byId(`${prefix}entries`),
  answer,
  drawn: false,
});
const claude = question(CLAUDE_CODE, 'claude', '', (yes) => window.consent.answer(yes));
const codex = question(CODEX, 'codex', 'codex-', (yes) => window.consent.answerCodex(yes));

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

/** Draws `next` into `q`'s section and choice, and makes its buttons answerable. */
function draw(q: Question, next: HooksStatus) {
  if (q === claude && !q.drawn && next.newEntries) {
    asked = next.newEntries;
    askAboutNew(Object.keys(asked));
  }
  const hooks = (q === claude && asked) || next.entries;
  q.section.hidden = q.choice.hidden = false;
  q.file.textContent = next.file;
  q.json.textContent = JSON.stringify({ hooks }, null, 2);
  q.entries.replaceChildren(
    ...hookRows(hooks, q.provider).map((row) => {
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
  drawStatus(q.status, next.problem);
  // Answerable only now that the entries are drawn; focus starts on the first choice of the first question.
  q.buttons.forEach((button) => (button.disabled = false));
  if (!claude.drawn && !codex.drawn) q.buttons[0].focus();
  q.drawn = true;
  labelChoices();
}

/** Names the question each choice answers only while the footer shows both. */
const labelChoices = () => (claude.choice.parentElement!.dataset.both = String(!claude.choice.hidden && !codex.choice.hidden));

/** What the window says once the Codex hooks are in hooks.json: added by a yes, or updated at start for where the app is now. */
const TRUST: Record<CodexTrustWhy, string> = {
  added: 'Added. Now trust them in Codex: Settings > Hooks (or /hooks in the CLI). Codex runs them only once you do.',
  updated: 'Updated for where Terminal-Sessions is now. Now trust them again in Codex: Settings > Hooks (or /hooks in the CLI). Codex runs them only once you do.',
};
/** Whether the Codex choice shows TRUST and Close, not its question. */
let trusting = false;

/** After a Codex yes, or an update at start, the window stays open (main), saying where to trust the hooks, until the user closes it. */
function codexAdded(why: CodexTrustWhy) {
  trusting = true;
  codex.buttons.forEach((button) => (button.hidden = true));
  const close = byId('codex-close');
  close.hidden = false;
  close.focus();
  drawStatus(codex.status, null, TRUST[why]);
}

for (const q of [claude, codex]) {
  q.buttons.forEach((button) =>
    button.addEventListener('click', () => {
      const yes = button.id.endsWith('accept');
      q.buttons.forEach((b) => (b.disabled = true)); // One answer at a time.
      void q.answer(yes).then((next) => {
        draw(q, next);
        if (next.problem !== null) return;
        if (q === codex && yes) codexAdded('added');
        else q.choice.hidden = true; // Answered; main closes the window once nothing else is asked.
        labelChoices();
      });
    }),
  );
}
byId('codex-close').addEventListener('click', () => window.close());

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') window.close();
});

/**
 * Draws each question the window asks and doesn't show yet (not drawn, or answered and asked again),
 * and the Codex trust note while main says to show it: put up, or taken down once they are off.
 */
const drawQuestions = ({ claude: claudeStatus, codex: codexStatus, codexTrust }: ConsentQuestions) => {
  if (claudeStatus && claude.choice.hidden) draw(claude, claudeStatus);
  if (codexStatus && codex.choice.hidden) draw(codex, codexStatus);
  if (codexTrust && !trusting) {
    draw(codex, codexTrust.status);
    codexAdded(codexTrust.why);
    if (codexTrust.why === 'updated' && !claudeStatus) {
      byId('title').textContent = 'Trust the updated Codex hooks';
      byId('codex-lede').textContent =
        'Terminal-Sessions moved or was updated, so it changed its Codex hooks to run it where it is now. Codex runs a changed hook only once you trust it again; until then, Codex sessions show the Status their files tell.';
    }
  } else if (!codexTrust && !codexStatus && trusting) {
    trusting = false;
    codex.choice.hidden = true;
    labelChoices();
  }
};
const readQuestions = () => void window.consent.questions().then(drawQuestions);
window.consent.onAsked(readQuestions);
readQuestions();
