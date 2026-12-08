import { describe, expect, it } from 'vitest';
import { chordFromKey, type KeyPress } from './chord';

const press = (code: string, mods: Partial<KeyPress> = {}): KeyPress => ({
  code,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...mods,
});

describe('Recording a hotkey in Settings (#5)', () => {
  it('turns a pressed chord into an Electron accelerator, by key position', () => {
    expect(chordFromKey(press('KeyK', { ctrlKey: true, shiftKey: true }))).toBe('Control+Shift+K');
    expect(chordFromKey(press('Digit1', { altKey: true }))).toBe('Alt+1');
    expect(chordFromKey(press('Space', { metaKey: true, shiftKey: true }))).toBe('Shift+Super+Space');
    expect(chordFromKey(press('F9', { ctrlKey: true, altKey: true, shiftKey: true, metaKey: true }))).toBe(
      'Control+Alt+Shift+Super+F9',
    );
    expect(chordFromKey(press('ArrowUp', { ctrlKey: true }))).toBe('Control+Up');
    expect(chordFromKey(press('Period', { ctrlKey: true }))).toBe('Control+.');
    expect(chordFromKey(press('Numpad5', { altKey: true }))).toBe('Alt+num5');
  });

  it('waits while only modifiers are down', () => {
    expect(chordFromKey(press('ControlLeft', { ctrlKey: true }))).toBeNull();
    expect(chordFromKey(press('ShiftRight', { ctrlKey: true, shiftKey: true }))).toBeNull();
    expect(chordFromKey(press('MetaLeft', { metaKey: true }))).toBeNull();
  });

  it('needs Ctrl, Alt or Cmd/Win, so the hotkey never swallows plain typing', () => {
    expect(chordFromKey(press('KeyK'))).toBeNull();
    expect(chordFromKey(press('KeyK', { shiftKey: true }))).toBeNull();
    expect(chordFromKey(press('F9'))).toBeNull();
  });

  it('ignores keys an accelerator cannot name', () => {
    expect(chordFromKey(press('IntlBackslash', { ctrlKey: true }))).toBeNull();
    expect(chordFromKey(press('', { ctrlKey: true }))).toBeNull();
  });
});
