import type { HooksStatus, HotkeyStatus, SettingsApi } from '../shared/ipc';
import { isTheme } from '../shared/themes';
import { chordFromKey } from './chord';
import { byId, element } from './element';
import { isMac } from './platform';
import { drawStatus } from './status-line';
import { drawTheme } from './theme';

declare global {
  interface Window {
    settings: SettingsApi;
  }
}

// The hotkey recorder (#5): click the field, press a chord, and the main process tries it. It is
// saved only if the OS gives it to us; otherwise the old one stays and the status line says why.
const field = byId('hotkey') as HTMLButtonElement;
const status = byId('hotkey-status');

/** Fills the field with one keycap per key, or a prompt while recording. Text only, never markup. */
function drawField(text: string | null) {
  field.replaceChildren(
    ...(text === null
      ? [document.createTextNode('None')]
      : text.split('+').map((key) => element('kbd', '', key))),
  );
}

function draw(next: HotkeyStatus, saved = false) {
  delete field.dataset.recording;
  drawField(next.hotkey);
  drawStatus(status, next.problem, saved ? 'Saved' : '');
}

function stopRecording() {
  if (field.dataset.recording === undefined) return;
  delete field.dataset.recording;
  // The status as it is now: the paused chord may have been taken by another app meanwhile.
  void window.settings.setRecording(false).then((next) => draw(next));
}

field.addEventListener('click', () => {
  if (field.dataset.recording !== undefined) return;
  void window.settings.setRecording(true);
  field.dataset.recording = '';
  field.textContent = 'Press a shortcut…';
  drawStatus(status, null, 'Use Ctrl, Alt or the Windows/Cmd key with another key. Esc cancels.');
});

field.addEventListener('keydown', (event) => {
  if (field.dataset.recording === undefined) return; // Enter and Space press the button as usual.
  event.preventDefault();
  if (event.key === 'Escape') return stopRecording();
  // Electron reads accelerator letters by layout on Windows, by position on macOS (chord.ts).
  const chord = chordFromKey(event, isMac);
  if (chord === null) return; // Not a whole chord yet: keep listening.
  delete field.dataset.recording; // Chosen: the answer, not a blur, ends this recording.
  void window.settings.chooseHotkey(chord).then((next) => draw(next, next.problem === null));
});

field.addEventListener('blur', stopRecording);

void window.settings.hotkeyStatus().then((next) => draw(next));

// Claude Code hooks on/off (#7). The switch shows whether our entries are in the Claude Code
// settings file, read again whenever this window gains focus (they may have been taken out by hand
// or by --remove-hooks). A change that couldn't be written leaves the file as it was, and the
// status line says why; so does a failed start-up update (moving the forwarder, taking out an
// earlier version's http hooks, #65).
// The Codex hooks (#149) work the same, in their own switch; once added, the status line says where
// to trust them, as Codex runs them only after that.
/** The hooks switch whose ids start with `prefix`, over `status` and `set`; `added` is what it says once they are in. */
function hooksSwitch(prefix: string, status: () => Promise<HooksStatus>, set: (on: boolean) => Promise<HooksStatus>, added: string) {
  const toggle = byId(prefix) as HTMLButtonElement;
  const line = byId(`${prefix}-status`);
  const draw = (next: HooksStatus, saved = false) => {
    toggle.disabled = false;
    toggle.setAttribute('aria-checked', String(next.on === true));
    byId(`${prefix}-file`).textContent = next.file;
    drawStatus(line, next.problem, saved ? (next.on ? added : 'Hooks removed') : '');
  };
  toggle.addEventListener('click', () => {
    toggle.disabled = true; // One change at a time.
    void set(toggle.getAttribute('aria-checked') !== 'true').then((next) => draw(next, next.problem === null));
  });
  const read = () => void status().then((next) => draw(next));
  window.addEventListener('focus', read);
  read();
}
hooksSwitch('hooks', window.settings.hooksStatus, window.settings.setHooks, 'Hooks added');
hooksSwitch('codex-hooks', window.settings.codexHooksStatus, window.settings.setCodexHooks, 'Hooks added. Now trust them in Codex: Settings > Hooks.');

// The Theme (#59): picking one applies it at once, in every window, and saves it. This page draws
// in it too, and checks the one in use.
const themeChoices = [...document.querySelectorAll<HTMLInputElement>('input[name="theme"]')];
window.settings.onTheme((theme) => {
  drawTheme(theme);
  for (const choice of themeChoices) choice.checked = choice.value === theme;
});
for (const choice of themeChoices) {
  choice.addEventListener('change', () => {
    if (isTheme(choice.value)) void window.settings.chooseTheme(choice.value);
  });
}
