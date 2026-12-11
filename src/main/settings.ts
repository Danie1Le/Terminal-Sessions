/**
 * The user's saved choices, kept in a small JSON file in the app's userData folder (#18).
 * Reading never fails: a missing, corrupt or unknown value falls back to the default, so a bad file
 * can't stop the app from starting. Writing replaces the file whole (write a temporary file, then
 * rename it over), so a crash mid-write leaves the old settings, not half a file.
 */
import { readFileSync } from 'node:fs';
import { writeFileAtomic } from './atomic-write';
import { MAX_PATH } from '../shared/folder';
import { isObject } from '../shared/is-object';
import { DEFAULT_THEME, isTheme, type Theme } from '../shared/themes';
import type { Edge } from './placement';

/** A fresh install's edge: a hard screen edge on most setups, where a second monitor sits to the left (#18). */
const DEFAULT_EDGE: Edge = 'right';

/**
 * The global hotkey a fresh install uses (#5): Ctrl+Shift+Space on Windows, Cmd+Shift+Space on
 * macOS. Neither OS assigns it (Win+…, Alt+Space, Ctrl+Space, Cmd+Space and Option+Space all are,
 * or are taken by launchers and Claude's own quick entry), it has no Ctrl+Alt, which Windows reads
 * as AltGr on many keyboard layouts, and Space is in the same place on every layout. README explains.
 */
export const DEFAULT_HOTKEY = 'CommandOrControl+Shift+Space';

/** Longer than any real chord; a longer saved value is a mistake, not a hotkey. */
const MAX_HOTKEY_LENGTH = 64;

/** What is saved across restarts. */
export interface Settings {
  /** Which edge of the primary display the Indicator lives on. */
  edge: Edge;
  /** Whether the app starts at login (#10): on unless the user turns it off from the tray. */
  launchAtLogin: boolean;
  /** The global hotkey that opens the Peek focused, as an Electron accelerator (#5). */
  hotkey: string;
  /**
   * Whether the user agreed to Terminal-Sessions' hooks in their Claude Code settings (#7): null
   * until the first-run consent screen gets an answer, then changed from Settings.
   */
  claudeHooks: boolean | null;
  /**
   * The hook events that yes covered (#62), so a version that installs more asks about only the new
   * ones. Null when none were saved: a yes from before #62, which covered every event but SessionStart.
   */
  claudeHookEvents: string[] | null;
  /** Whether the user agreed to Terminal-Sessions' hooks in Codex's hooks.json (#149): null until asked, as claudeHooks. */
  codexHooks: boolean | null;
  /** The Codex hook events that yes covered, as claudeHookEvents. */
  codexHookEvents: string[] | null;
  /** The Theme the Peek, the Done card and Settings draw in, chosen in Settings (#59). */
  theme: Theme;
  /**
   * The folder the last new session was started in from the Peek (#64), offered for the next one.
   * Checked again before use (folder-choice.ts): it may be gone, or hand-edited.
   */
  lastFolder: string | null;
}


/**
 * The JSON object saved in `file`: an empty one if there is no file yet or it is blank, or null if there is one
 * that can't be read or holds no object (a hand-edit typo). Null is never written over: it may still
 * hold the edge, hotkey or hooks choice the user would want back once it is fixed.
 */
function readSaved(file: string): Record<string, unknown> | null {
  try {
    const text = readFileSync(file, 'utf8');
    if (text.trim() === '') return {}; // Nothing in it to lose, so it is writable.
    const saved: unknown = JSON.parse(text);
    return isObject(saved) ? saved : null;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? {} : null;
  }
}

/** A saved list of hook event names, or null for anything else. */
const eventNames = (value: unknown) => (Array.isArray(value) && value.every((event) => typeof event === 'string') ? value : null);

/** Reads the settings at `file`, using the default for anything missing or not understood. */
export function readSettings(file: string, platform: NodeJS.Platform = process.platform): Settings {
  // Keys an earlier version saved and nothing reads now (#8's `lastPage`, #6's `hookPort`) are
  // left in the file, unread, until a write carries them along with any other unknown key (#61).
  const { edge, launchAtLogin, hotkey, claudeHooks, claudeHookEvents, codexHooks, codexHookEvents, theme, lastFolder } = readSaved(file) ?? {};
  return {
    edge: edge === 'left' || edge === 'right' ? edge : DEFAULT_EDGE,
    launchAtLogin: launchAtLogin !== false,
    hotkey: isHotkeyText(hotkey, platform) ? hotkey : DEFAULT_HOTKEY,
    claudeHooks: typeof claudeHooks === 'boolean' ? claudeHooks : null,
    claudeHookEvents: eventNames(claudeHookEvents),
    codexHooks: typeof codexHooks === 'boolean' ? codexHooks : null,
    codexHookEvents: eventNames(codexHookEvents),
    theme: isTheme(theme) ? theme : DEFAULT_THEME,
    lastFolder: typeof lastFolder === 'string' && lastFolder !== '' && lastFolder.length <= MAX_PATH ? lastFolder : null,
  };
}

/** Accelerator modifiers, and those that keep a hotkey from swallowing plain typing in every app. */
const MODIFIERS = new Set(['Shift', 'AltGr', 'Control', 'Ctrl', 'Alt', 'Option', 'Super', 'Meta', 'Command', 'Cmd', 'CommandOrControl', 'CmdOrCtrl']);
const TYPING_SAFE = ['Control', 'Ctrl', 'Alt', 'Option', 'Super', 'Meta', 'Command', 'Cmd', 'CommandOrControl', 'CmdOrCtrl'];
const CONTROL = new Set(['Control', 'Ctrl', 'CommandOrControl', 'CmdOrCtrl']);

/**
 * True for a string that could be a hotkey: not absurdly long, modifiers then one key, with Ctrl,
 * Alt or Cmd/Win among them, and on Windows not Ctrl+Alt alone (AltGr, which types characters on
 * many layouts). The same rules as the Settings recorder (renderer/chord.ts), checked again here
 * for the page's input and a hand-edited settings.json. Whether the OS gives us the chord is known
 * when it is registered (hotkey.ts).
 */
export function isHotkeyText(value: unknown, platform: NodeJS.Platform = process.platform): value is string {
  if (typeof value !== 'string' || value.length > MAX_HOTKEY_LENGTH) return false;
  const modifiers = value.split('+');
  const key = modifiers.pop()!;
  if (key.trim() === '' || MODIFIERS.has(key) || !modifiers.every((m) => MODIFIERS.has(m))) return false;
  if (!modifiers.some((m) => TYPING_SAFE.includes(m))) return false;
  if (platform === 'darwin') return true;
  const held = new Set(modifiers.map((m) => (CONTROL.has(m) ? 'Control' : m)));
  return !(held.size === 2 && held.has('Control') && held.has('Alt'));
}

/**
 * Saves `changes` to `file`, keeping every other key already there (keys an earlier or
 * a newer version wrote). Returns whether it saved. A failure is logged, never thrown: the choice
 * still applies until the app quits, and the previous file is left intact. A file that exists but
 * can't be read is never replaced (it would lose every other setting); the write is skipped and
 * logged until the user fixes it (#8 review).
 */
export function writeSettings(file: string, changes: Partial<Settings>): boolean {
  const saved = readSaved(file);
  if (saved === null) {
    console.warn(`Not saving settings: ${file} can't be read as a JSON object; fix or delete it.`);
    return false;
  }
  return save(file, { ...saved, ...changes });
}

/**
 * Takes `key` out of `file`, so it reads as its default again (`--remove-hooks` forgets the hooks
 * choice, #7). A missing file, one without the key, or one that can't be read (every key already
 * reads as its default) is left as it is. Returns false if it couldn't save.
 */
export function clearSetting(file: string, key: keyof Settings): boolean {
  const { [key]: cleared, ...rest } = readSaved(file) ?? {};
  return cleared === undefined || save(file, rest);
}

function save(file: string, saved: Record<string, unknown>): boolean {
  try {
    writeFileAtomic(file, JSON.stringify(saved, null, 2));
    return true;
  } catch (error) {
    console.warn(`Could not save settings to ${file}:`, error);
    return false;
  }
}
