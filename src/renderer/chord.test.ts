import { describe, expect, it } from 'vitest';
import { chordFromKey, type KeyPress } from './chord';

/** A key press as a US layout types it, unless `key` says otherwise. */
const press = (code: string, mods: Partial<KeyPress> = {}): KeyPress => ({
  code,
  key: /^Key[A-Z]$/.test(code) ? code.slice(3).toLowerCase() : /^Digit\d$/.test(code) ? code.slice(5) : code,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...mods,
});

const WINDOWS = false;
const MAC = true;

describe('Recording a hotkey in Settings (#5)', () => {
  it.each([WINDOWS, MAC])('turns a pressed chord into an Electron accelerator (mac: %s)', (mac) => {
    expect(chordFromKey(press('KeyK', { ctrlKey: true, shiftKey: true, key: 'K' }), mac)).toBe('Control+Shift+K');
    expect(chordFromKey(press('Digit1', { altKey: true }), mac)).toBe('Alt+1');
    expect(chordFromKey(press('Space', { metaKey: true, shiftKey: true, key: ' ' }), mac)).toBe('Shift+Super+Space');
    expect(
      chordFromKey(press('F9', { ctrlKey: true, altKey: true, shiftKey: true, metaKey: true }), mac),
    ).toBe('Control+Alt+Shift+Super+F9');
  });

  it.each([
    ['Space', 'Space'],
    ['Enter', 'Enter'],
    ['Tab', 'Tab'],
    ['Backspace', 'Backspace'],
    ['Delete', 'Delete'],
    ['Insert', 'Insert'],
    ['Home', 'Home'],
    ['End', 'End'],
    ['PageUp', 'PageUp'],
    ['PageDown', 'PageDown'],
    ['ArrowUp', 'Up'],
    ['ArrowDown', 'Down'],
    ['ArrowLeft', 'Left'],
    ['ArrowRight', 'Right'],
    ['F1', 'F1'],
    ['F24', 'F24'],
    ['Numpad0', 'num0'],
    ['Numpad9', 'num9'],
  ])('names the key at %s as %s, by position, on both platforms', (code, name) => {
    // The typed character is ignored for named keys: a layout can't move them.
    for (const mac of [WINDOWS, MAC]) expect(chordFromKey(press(code, { ctrlKey: true, key: 'x' }), mac)).toBe(`Control+${name}`);
  });

  it.each([
    ['Minus', '-'],
    ['Equal', '='],
    ['Comma', ','],
    ['Period', '.'],
    ['Slash', '/'],
    ['Semicolon', ';'],
    ['Quote', "'"],
    ['BracketLeft', '['],
    ['BracketRight', ']'],
    ['Backslash', '\\'],
    ['Backquote', '`'],
  ])('names the punctuation key at %s as %s', (code, name) => {
    expect(chordFromKey(press(code, { ctrlKey: true, key: name }), WINDOWS)).toBe(`Control+${name}`);
    expect(chordFromKey(press(code, { ctrlKey: true, key: 'x' }), MAC)).toBe(`Control+${name}`);
  });

  it('refuses keys accelerators cannot name', () => {
    for (const mac of [WINDOWS, MAC]) {
      expect(chordFromKey(press('F25', { ctrlKey: true }), mac)).toBeNull();
      expect(chordFromKey(press('NumpadAdd', { ctrlKey: true, key: '+' }), mac)).toBeNull();
      expect(chordFromKey(press('IntlBackslash', { ctrlKey: true, key: '<' }), mac)).toBeNull();
      expect(chordFromKey(press('', { ctrlKey: true, key: '' }), mac)).toBeNull();
    }
  });

  it('on Windows, takes letters and punctuation from the layout, so AZERTY saves the key the user pressed', () => {
    expect(chordFromKey(press('KeyQ', { ctrlKey: true, shiftKey: true, key: 'A' }), WINDOWS)).toBe('Control+Shift+A');
    expect(chordFromKey(press('KeyA', { altKey: true, key: 'q' }), WINDOWS)).toBe('Alt+Q');
    expect(chordFromKey(press('Semicolon', { ctrlKey: true, key: 'm' }), WINDOWS)).toBe('Control+M');
    expect(chordFromKey(press('KeyM', { ctrlKey: true, key: ',' }), WINDOWS)).toBe('Control+,');
  });

  it('on Windows, names a digit-row key by its digit when Shift or the layout types a symbol there', () => {
    expect(chordFromKey(press('Digit1', { ctrlKey: true, shiftKey: true, key: '!' }), WINDOWS)).toBe('Control+Shift+1');
    expect(chordFromKey(press('Digit1', { ctrlKey: true, key: '&' }), WINDOWS)).toBe('Control+1');
  });

  it('on Windows, refuses a dead key or a character accelerators cannot name', () => {
    expect(chordFromKey(press('BracketLeft', { ctrlKey: true, key: 'Dead' }), WINDOWS)).toBeNull();
    expect(chordFromKey(press('Semicolon', { ctrlKey: true, key: 'é' }), WINDOWS)).toBeNull();
    expect(chordFromKey(press('Minus', { ctrlKey: true, shiftKey: true, key: '_' }), WINDOWS)).toBeNull();
  });

  it('on macOS, takes printable keys by position, as Electron reads accelerators there', () => {
    expect(chordFromKey(press('KeyQ', { metaKey: true, key: 'a' }), MAC)).toBe('Super+Q');
    expect(chordFromKey(press('KeyA', { altKey: true, key: 'å' }), MAC)).toBe('Alt+A');
  });

  it('on Windows, refuses Ctrl+Alt alone, which is AltGr on many layouts', () => {
    expect(chordFromKey(press('KeyQ', { ctrlKey: true, altKey: true, key: '@' }), WINDOWS)).toBeNull();
    expect(chordFromKey(press('F9', { ctrlKey: true, altKey: true }), WINDOWS)).toBeNull();
    expect(chordFromKey(press('KeyK', { ctrlKey: true, altKey: true, shiftKey: true, key: 'K' }), WINDOWS)).toBe(
      'Control+Alt+Shift+K',
    );
    expect(chordFromKey(press('KeyK', { ctrlKey: true, altKey: true }), MAC)).toBe('Control+Alt+K');
  });

  it('waits while only modifiers are down', () => {
    for (const mac of [WINDOWS, MAC]) {
      expect(chordFromKey(press('ControlLeft', { ctrlKey: true, key: 'Control' }), mac)).toBeNull();
      expect(chordFromKey(press('ShiftRight', { ctrlKey: true, shiftKey: true, key: 'Shift' }), mac)).toBeNull();
      expect(chordFromKey(press('MetaLeft', { metaKey: true, key: 'Meta' }), mac)).toBeNull();
    }
  });

  it('needs Ctrl, Alt or Cmd/Win, so the hotkey never swallows plain typing', () => {
    for (const mac of [WINDOWS, MAC]) {
      expect(chordFromKey(press('KeyK'), mac)).toBeNull();
      expect(chordFromKey(press('KeyK', { shiftKey: true, key: 'K' }), mac)).toBeNull();
      expect(chordFromKey(press('F9'), mac)).toBeNull();
    }
  });
});
