/**
 * Turning a key press in the Settings window into a hotkey (#5). The result is an Electron
 * accelerator; Super is Win on Windows, Cmd on macOS.
 *
 * Printable keys must name the key the user pressed in the OS's terms. On Windows, Electron turns
 * an accelerator letter into a virtual-key code, which follows the active layout, so they come from
 * the typed character (`KeyboardEvent.key`): on AZERTY the key labelled A gives 'A', not the 'Q' its
 * `code` says. On macOS, Electron maps accelerator letters to US key positions, and Option changes
 * the typed character, so there they come from the position (`code`). Named keys (F-keys, Space,
 * arrows...) always come from `code`.
 */

/** The parts of a KeyboardEvent that make up a chord. */
export type KeyPress = Pick<KeyboardEvent, 'code' | 'key' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>;

/** Named keys whose `code` is already their accelerator name. */
const SAME_NAME = new Set(['Space', 'Enter', 'Tab', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown']);

/** Named keys whose accelerator name differs from their `code`. */
const NAMED: Record<string, string> = {
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
};

/** Printable keys by US position (`code`), as macOS reads accelerators. */
const PUNCTUATION: Record<string, string> = {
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

/** Typed characters that are accelerator keys as they are. */
const TYPED = /^[A-Za-z0-9\-=,./;'[\]\\`]$/;

/** The accelerator name of a named key at `code` (F1-F24, Space, arrows, numpad digits...), or null. */
function namedKey(code: string): string | null {
  const match = /^(?:(F(?:[1-9]|1\d|2[0-4]))|Numpad(\d))$/.exec(code);
  if (match) return match[1] ?? `num${match[2]}`;
  return SAME_NAME.has(code) ? code : (NAMED[code] ?? null);
}

/** The accelerator name of a printable key, or null for a modifier, dead key or character accelerators can't name. */
function printableKey({ code, key }: KeyPress, mac: boolean): string | null {
  const position = /^(?:Key([A-Z])|Digit(\d))$/.exec(code);
  if (mac) return position ? (position[1] ?? position[2]) : (PUNCTUATION[code] ?? null);
  if (TYPED.test(key)) return key.toUpperCase();
  // Shift turns a digit into a symbol ('!' on US, '1' on AZERTY), and the digit row is the
  // same keys on every layout, so its position names it.
  return position?.[2] ?? null;
}

/**
 * The accelerator for `press`, or null while it isn't a whole chord yet: only modifiers down, no
 * Ctrl, Alt or Cmd/Win (a global hotkey of a plain or Shift key would swallow typing in every
 * app), on Windows only Ctrl+Alt (that is AltGr, which types characters on many layouts), or a
 * key accelerators can't name.
 */
export function chordFromKey(press: KeyPress, mac: boolean): string | null {
  const key = namedKey(press.code) ?? printableKey(press, mac);
  if (key === null || !(press.ctrlKey || press.altKey || press.metaKey)) return null;
  if (!mac && press.ctrlKey && press.altKey && !press.shiftKey && !press.metaKey) return null;
  const modifiers = [
    press.ctrlKey && 'Control',
    press.altKey && 'Alt',
    press.shiftKey && 'Shift',
    press.metaKey && 'Super',
  ].filter(Boolean);
  return [...modifiers, key].join('+');
}
