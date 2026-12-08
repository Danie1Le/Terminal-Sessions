/**
 * Turning a key press in the Settings window into a hotkey (#5). Keys are read by position
 * (`KeyboardEvent.code`), not by the character typed, so a layout or a held Shift can't change
 * which key is saved. The result is an Electron accelerator; Super is Win on Windows, Cmd on macOS.
 */

/** The parts of a KeyboardEvent that make up a chord. */
export type KeyPress = Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>;

/** Keys whose `code` is already their accelerator name. */
const SAME_NAME = new Set(['Space', 'Enter', 'Tab', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown']);

/** Keys whose accelerator name differs from their `code`. */
const RENAMED: Record<string, string> = {
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Minus: '-',
  Equal: '=',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Semicolon: ';',
  Quote: "'",
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Backquote: '`',
};

/** The accelerator name of the key at `code`, or null for a modifier or a key accelerators can't name. */
function keyName(code: string): string | null {
  const match = /^(?:Key([A-Z])|Digit(\d)|(F(?:[1-9]|1\d|2[0-4]))|Numpad(\d))$/.exec(code);
  if (match) {
    const [, letter, digit, fKey, numpad] = match;
    return letter ?? digit ?? fKey ?? `num${numpad}`;
  }
  return SAME_NAME.has(code) ? code : (RENAMED[code] ?? null);
}

/**
 * The accelerator for `press`, or null while it isn't a whole chord yet: only modifiers down, no
 * Ctrl, Alt or Cmd/Win (a global hotkey of a plain or Shift key would swallow typing in every
 * app), or a key accelerators can't name.
 */
export function chordFromKey(press: KeyPress): string | null {
  const key = keyName(press.code);
  if (key === null || !(press.ctrlKey || press.altKey || press.metaKey)) return null;
  const modifiers = [
    press.ctrlKey && 'Control',
    press.altKey && 'Alt',
    press.shiftKey && 'Shift',
    press.metaKey && 'Super',
  ].filter(Boolean);
  return [...modifiers, key].join('+');
}
