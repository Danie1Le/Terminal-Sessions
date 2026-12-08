import { describe, expect, it, vi } from 'vitest';
import { chooseHotkey, createHotkey, displayAccelerator, problemText, resumeHotkey, type Shortcuts } from './hotkey';

/**
 * Stands in for Electron's globalShortcut: one system-wide table of chords, some of them already
 * held by other apps, and chords Electron can't parse throw as the real one does.
 */
function fakeShortcuts(takenByOthers: string[] = []): Shortcuts & { press(accelerator: string): void; held(): string[] } {
  // Mutable so a test can have another app take a chord later.
  const ours = new Map<string, () => void>();
  return {
    register(accelerator, callback) {
      if (accelerator.includes('Bogus')) throw new Error(`conversion failure from ${accelerator}`);
      if (takenByOthers.includes(accelerator) || ours.has(accelerator)) return false;
      ours.set(accelerator, callback);
      return true;
    },
    unregister(accelerator) {
      ours.delete(accelerator);
    },
    press: (accelerator) => ours.get(accelerator)?.(),
    held: () => [...ours.keys()],
  };
}

describe('Global hotkey (#5)', () => {
  it('calls back on each press of the chord it holds', () => {
    const shortcuts = fakeShortcuts();
    const onPress = vi.fn();
    const hotkey = createHotkey(shortcuts, onPress);

    expect(hotkey.use('CommandOrControl+Shift+Space')).toEqual({ ok: true });
    shortcuts.press('CommandOrControl+Shift+Space');
    shortcuts.press('CommandOrControl+Shift+Space');

    expect(onPress).toHaveBeenCalledTimes(2);
    expect(hotkey.current()).toBe('CommandOrControl+Shift+Space');
  });

  it('says the chord is taken when another app holds it, and holds nothing', () => {
    const shortcuts = fakeShortcuts(['CommandOrControl+Shift+Space']);
    const hotkey = createHotkey(shortcuts, vi.fn());

    expect(hotkey.use('CommandOrControl+Shift+Space')).toEqual({ ok: false, problem: 'taken' });
    expect(hotkey.current()).toBeNull();
    expect(shortcuts.held()).toEqual([]);
  });

  it('says the chord is invalid when Electron cannot read it, rather than throwing', () => {
    const hotkey = createHotkey(fakeShortcuts(), vi.fn());

    expect(hotkey.use('Bogus+Q')).toEqual({ ok: false, problem: 'invalid' });
    expect(hotkey.current()).toBeNull();
  });

  it('moves to a new chord, letting the old one go', () => {
    const shortcuts = fakeShortcuts();
    const onPress = vi.fn();
    const hotkey = createHotkey(shortcuts, onPress);
    hotkey.use('CommandOrControl+Shift+Space');

    expect(hotkey.use('Alt+Shift+K')).toEqual({ ok: true });

    expect(shortcuts.held()).toEqual(['Alt+Shift+K']);
    shortcuts.press('CommandOrControl+Shift+Space');
    expect(onPress).not.toHaveBeenCalled();
  });

  it('keeps the old chord working when the new one is taken or invalid', () => {
    const shortcuts = fakeShortcuts(['Alt+Shift+K']);
    const onPress = vi.fn();
    const hotkey = createHotkey(shortcuts, onPress);
    hotkey.use('CommandOrControl+Shift+Space');

    expect(hotkey.use('Alt+Shift+K')).toEqual({ ok: false, problem: 'taken' });
    expect(hotkey.use('Bogus+Q')).toEqual({ ok: false, problem: 'invalid' });

    expect(hotkey.current()).toBe('CommandOrControl+Shift+Space');
    shortcuts.press('CommandOrControl+Shift+Space');
    expect(onPress).toHaveBeenCalledOnce();
  });

  it('accepts the chord it already holds again', () => {
    const shortcuts = fakeShortcuts();
    const hotkey = createHotkey(shortcuts, vi.fn());
    hotkey.use('CommandOrControl+Shift+Space');

    expect(hotkey.use('CommandOrControl+Shift+Space')).toEqual({ ok: true });
    expect(shortcuts.held()).toEqual(['CommandOrControl+Shift+Space']);
  });

  it('lets its chord go while paused, so Settings can record it, and takes it back on resume', () => {
    const shortcuts = fakeShortcuts();
    const onPress = vi.fn();
    const hotkey = createHotkey(shortcuts, onPress);
    hotkey.use('CommandOrControl+Shift+Space');

    hotkey.pause();
    expect(shortcuts.held()).toEqual([]);
    hotkey.resume();

    shortcuts.press('CommandOrControl+Shift+Space');
    expect(onPress).toHaveBeenCalledOnce();
  });

  it('ends a pause by choosing: a free chord replaces the paused one, a taken one gives it back', () => {
    const shortcuts = fakeShortcuts(['Alt+Shift+K']);
    const hotkey = createHotkey(shortcuts, vi.fn());
    hotkey.use('CommandOrControl+Shift+Space');

    hotkey.pause();
    expect(hotkey.use('Alt+Shift+K')).toEqual({ ok: false, problem: 'taken' });
    expect(shortcuts.held()).toEqual(['CommandOrControl+Shift+Space']);

    hotkey.pause();
    expect(hotkey.use('CommandOrControl+Shift+Space')).toEqual({ ok: true });
    expect(shortcuts.held()).toEqual(['CommandOrControl+Shift+Space']);

    hotkey.pause();
    expect(hotkey.use('Alt+Shift+J')).toEqual({ ok: true });
    expect(shortcuts.held()).toEqual(['Alt+Shift+J']);
    hotkey.resume(); // Nothing paused any more: no change.
    expect(shortcuts.held()).toEqual(['Alt+Shift+J']);
  });

  it('lets its chord go on release, so other apps can have it after quit', () => {
    const shortcuts = fakeShortcuts();
    const hotkey = createHotkey(shortcuts, vi.fn());
    hotkey.use('CommandOrControl+Shift+Space');

    hotkey.release();

    expect(shortcuts.held()).toEqual([]);
    expect(hotkey.current()).toBeNull();
  });
});

describe('Choosing a hotkey, at start or in Settings', () => {
  it('reports the chord in use, with no problem and no tray note', () => {
    const hotkey = createHotkey(fakeShortcuts(), vi.fn());
    const note = vi.fn();

    expect(chooseHotkey(hotkey, 'CommandOrControl+Shift+Space', 'win32', note)).toEqual({
      hotkey: 'Ctrl+Shift+Space',
      problem: null,
    });
    expect(note).toHaveBeenCalledWith(null);
  });

  it('says in the tray that there is no hotkey when the first chord is taken, so it never fails silently', () => {
    const hotkey = createHotkey(fakeShortcuts(['CommandOrControl+Shift+Space']), vi.fn());
    const note = vi.fn();

    expect(chooseHotkey(hotkey, 'CommandOrControl+Shift+Space', 'win32', note)).toEqual({
      hotkey: null,
      problem: 'Ctrl+Shift+Space is in use by another app',
    });
    expect(note).toHaveBeenCalledWith('Hotkey off: Ctrl+Shift+Space is in use by another app');
  });

  it('keeps the old chord and no tray note when a new one is taken, telling only Settings why', () => {
    const hotkey = createHotkey(fakeShortcuts(['Alt+Shift+K']), vi.fn());
    hotkey.use('CommandOrControl+Shift+Space');
    const note = vi.fn();

    expect(chooseHotkey(hotkey, 'Alt+Shift+K', 'darwin', note)).toEqual({
      hotkey: 'Cmd+Shift+Space',
      problem: 'Option+Shift+K is in use by another app',
    });
    expect(note).toHaveBeenCalledWith(null);
  });

  it('drops the tray note once a free chord is chosen', () => {
    const hotkey = createHotkey(fakeShortcuts(['CommandOrControl+Shift+Space']), vi.fn());
    const note = vi.fn();
    chooseHotkey(hotkey, 'CommandOrControl+Shift+Space', 'win32', note);

    expect(chooseHotkey(hotkey, 'Alt+Shift+K', 'win32', note)).toEqual({ hotkey: 'Alt+Shift+K', problem: null });
    expect(note).toHaveBeenLastCalledWith(null);
  });
});

describe('Ending a recording that chose nothing', () => {
  it('says the hotkey is off, in the tray and in Settings, when another app took the chord during the pause', () => {
    const taken: string[] = [];
    const hotkey = createHotkey(fakeShortcuts(taken), vi.fn());
    const note = vi.fn();
    const last = chooseHotkey(hotkey, 'CommandOrControl+Shift+Space', 'win32', note);
    hotkey.pause();
    taken.push('CommandOrControl+Shift+Space');

    expect(resumeHotkey(hotkey, last, 'win32', note)).toEqual({
      hotkey: null,
      problem: 'Ctrl+Shift+Space is in use by another app',
    });
    expect(hotkey.current()).toBeNull();
    expect(note).toHaveBeenLastCalledWith('Hotkey off: Ctrl+Shift+Space is in use by another app');
  });

  it('shows the chord taken back with no problem, dropping one about a chord not chosen', () => {
    const hotkey = createHotkey(fakeShortcuts(['Alt+Shift+K']), vi.fn());
    const note = vi.fn();
    chooseHotkey(hotkey, 'CommandOrControl+Shift+Space', 'win32', note);
    const last = chooseHotkey(hotkey, 'Alt+Shift+K', 'win32', note);
    hotkey.pause();
    note.mockClear();

    expect(resumeHotkey(hotkey, last, 'win32', note)).toEqual({ hotkey: 'Ctrl+Shift+Space', problem: null });
    expect(note).not.toHaveBeenCalled();
  });

  it('keeps saying why there is no hotkey when there was none to take back', () => {
    const hotkey = createHotkey(fakeShortcuts(['CommandOrControl+Shift+Space']), vi.fn());
    const note = vi.fn();
    const last = chooseHotkey(hotkey, 'CommandOrControl+Shift+Space', 'win32', note);
    hotkey.pause();
    note.mockClear();

    expect(resumeHotkey(hotkey, last, 'win32', note)).toBe(last);
    expect(note).not.toHaveBeenCalled();
  });
});

describe('Saying why a hotkey is unavailable', () => {
  it('names the chord and the reason', () => {
    expect(problemText('taken', 'Ctrl+Shift+Space')).toBe('Ctrl+Shift+Space is in use by another app');
    expect(problemText('invalid', 'Ctrl+Bogus')).toBe('Ctrl+Bogus is not a shortcut that can be used');
  });
});

describe('Showing a hotkey', () => {
  it('uses Windows key names on Windows', () => {
    expect(displayAccelerator('CommandOrControl+Shift+Space', 'win32')).toBe('Ctrl+Shift+Space');
    expect(displayAccelerator('Control+Alt+Super+K', 'win32')).toBe('Ctrl+Alt+Win+K');
  });

  it('uses Mac key names on macOS', () => {
    expect(displayAccelerator('CommandOrControl+Shift+Space', 'darwin')).toBe('Cmd+Shift+Space');
    expect(displayAccelerator('Control+Alt+Super+K', 'darwin')).toBe('Control+Option+Cmd+K');
  });
});
