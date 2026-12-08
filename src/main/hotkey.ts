/**
 * The global hotkey (#5): one system-wide chord that opens the Peek focused from any app.
 * Electron's globalShortcut is passed in, so this is tested without Electron.
 */
import type { HotkeyStatus } from '../shared/ipc';

/** The parts of Electron's `globalShortcut` used here. */
export interface Shortcuts {
  /** False when another app already holds the chord; throws when Electron can't read it. */
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): void;
}

/** Why a chord could not be used: another app holds it, or it isn't a chord Electron understands. */
export type HotkeyProblem = 'taken' | 'invalid';

/** Whether a chord could be used, and if not, why. */
export type HotkeyResult = { ok: true } | { ok: false; problem: HotkeyProblem };

/** The app's global hotkey: at most one chord held at a time. */
export interface Hotkey {
  /**
   * Holds `accelerator` in place of the current chord, and ends a pause. If it can't be had, the
   * current chord stays (or is taken back), so a bad choice never leaves the user without a hotkey.
   */
  use(accelerator: string): HotkeyResult;
  /** The chord in use, or null if none could be had. */
  current(): string | null;
  /**
   * Lets the chord go while Settings records a new one: the OS hands a held chord to its owner
   * before any window sees it, so otherwise pressing it there would open the Peek instead.
   */
  pause(): void;
  /** Takes the paused chord back, if the pause wasn't ended by `use`. */
  resume(): void;
  /** Lets the chord go, so other apps can have it once this one quits. */
  release(): void;
}

/** Creates the global hotkey; `onPress` runs on each press of the chord it holds. */
export function createHotkey(shortcuts: Shortcuts, onPress: () => void): Hotkey {
  let current: string | null = null;
  let paused = false;

  function register(accelerator: string): HotkeyResult {
    try {
      return shortcuts.register(accelerator, onPress) ? { ok: true } : { ok: false, problem: 'taken' };
    } catch {
      return { ok: false, problem: 'invalid' };
    }
  }

  function resume() {
    if (!paused) return;
    paused = false;
    if (current !== null && !register(current).ok) current = null; // Taken by another app meanwhile.
  }

  function use(accelerator: string): HotkeyResult {
    // Registering the held chord again would report it taken.
    if (accelerator === current && !paused) return { ok: true };
    const result = register(accelerator);
    if (!result.ok) {
      resume();
      return result;
    }
    if (current !== null && !paused) shortcuts.unregister(current);
    current = accelerator;
    paused = false;
    return result;
  }

  function pause() {
    if (paused || current === null) return;
    shortcuts.unregister(current);
    paused = true;
  }

  function release() {
    if (current !== null && !paused) shortcuts.unregister(current);
    current = null;
    paused = false;
  }

  return { use, current: () => current, pause, resume, release };
}

/**
 * Tries `accelerator` as the hotkey, at start or from Settings, and says how it went: the chord
 * now held and, if `accelerator` couldn't be had, why. `note` gets the tray's hotkey note: one
 * only while there is no hotkey at all, since a kept old chord still works.
 */
export function chooseHotkey(
  hotkey: Hotkey,
  accelerator: string,
  platform: NodeJS.Platform,
  note: (text: string | null) => void,
): HotkeyStatus {
  const result = hotkey.use(accelerator);
  const problem = result.ok ? null : problemText(result.problem, displayAccelerator(accelerator, platform));
  const current = hotkey.current();
  note(current === null && problem !== null ? `Hotkey off: ${problem}` : null);
  return { hotkey: current && displayAccelerator(current, platform), problem };
}

/** Why the chord shown as `shown` can't be used, for the tray and the Settings window. */
export function problemText(problem: HotkeyProblem, shown: string): string {
  return problem === 'taken' ? `${shown} is in use by another app` : `${shown} is not a shortcut that can be used`;
}

/** Each accelerator modifier as the platform's keyboards label it. */
const KEY_NAMES: Record<'win32' | 'darwin', Record<string, string>> = {
  win32: { CommandOrControl: 'Ctrl', CmdOrCtrl: 'Ctrl', Control: 'Ctrl', Super: 'Win', Meta: 'Win' },
  darwin: { CommandOrControl: 'Cmd', CmdOrCtrl: 'Cmd', Command: 'Cmd', Super: 'Cmd', Meta: 'Cmd', Alt: 'Option' },
};

/** `accelerator` as the user's keyboard labels it, e.g. "Ctrl+Shift+Space" on Windows, "Cmd+Shift+Space" on macOS. */
export function displayAccelerator(accelerator: string, platform: NodeJS.Platform): string {
  const names = KEY_NAMES[platform === 'darwin' ? 'darwin' : 'win32'];
  return accelerator
    .split('+')
    .map((key) => names[key] ?? key)
    .join('+');
}
