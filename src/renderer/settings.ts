import type { HooksStatus, HotkeyStatus, SettingsApi } from '../shared/ipc';
import { isTheme } from '../shared/themes';
import { chordFromKey } from './chord';
import { element, isMac } from './element';
import { drawStatus } from './status-line';
import { drawTheme } from './theme';

declare global {
  interface Window {
    settings: SettingsApi;
  }
}

// The hotkey recorder (#5): click the field, press a chord, and the main process tries it. It is
// saved only if the OS gives it to us; otherwise the old one stays and the status line says why.
const field = document.getElementById('hotkey') as HTMLButtonElement;
const status = document.getElementById('hotkey-status')!;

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
// status line says why; so does a start-up update (new hook port, Remote Control header) that failed.
const hooks = document.getElementById('hooks') as HTMLButtonElement;
const hooksStatus = document.getElementById('hooks-status')!;

function drawHooks(next: HooksStatus, saved = false) {
  hooks.disabled = false;
  hooks.setAttribute('aria-checked', String(next.on === true));
  document.getElementById('hooks-file')!.textContent = next.file;
  drawStatus(hooksStatus, next.problem, saved ? (next.on ? 'Hooks added' : 'Hooks removed') : '');
}

hooks.addEventListener('click', () => {
  hooks.disabled = true; // One change at a time.
  void window.settings.setHooks(hooks.getAttribute('aria-checked') !== 'true').then((next) => drawHooks(next, next.problem === null));
});

const readHooks = () => void window.settings.hooksStatus().then((next) => drawHooks(next));
window.addEventListener('focus', readHooks);
readHooks();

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
