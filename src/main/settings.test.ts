import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearSetting, DEFAULT_HOTKEY, readSettings, writeSettings, type Settings } from './settings';

/** Set to make the next `renameSync` fail, as Windows does (EPERM) while something holds the target open. */
const rename = vi.hoisted(() => ({ fail: false }));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    renameSync: (from: string, to: string) => {
      if (rename.fail) throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
      fs.renameSync(from, to);
    },
  };
});

let dir: string;
let file: string;

/** A fresh install's settings. */
const defaults: Settings = { edge: 'right', launchAtLogin: true, hotkey: 'CommandOrControl+Shift+Space', claudeHooks: null, claudeHookEvents: null, codexHooks: null, codexHookEvents: null, theme: 'ink-ledger', lastFolder: null };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ts-settings-'));
  file = join(dir, 'settings.json');
});

afterEach(() => {
  rename.fail = false;
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('reading settings', () => {
  it('puts a fresh install, with no settings file yet, on the right edge, launching at login', () => {
    expect(readSettings(file)).toEqual(defaults);
  });

  it('reads back the settings it saved, across restarts', () => {
    writeSettings(file, { edge: 'left', hotkey: 'Alt+Shift+K' });
    expect(readSettings(file)).toEqual({ ...defaults, edge: 'left', hotkey: 'Alt+Shift+K' });

    writeSettings(file, { edge: 'right', hotkey: 'Alt+Shift+J' });
    expect(readSettings(file)).toEqual({ ...defaults, hotkey: 'Alt+Shift+J' });
  });

  it('reads each setting on its own, so one bad value keeps the others', () => {
    writeFileSync(file, '{"edge": "left", "hotkey": 42}');
    expect(readSettings(file)).toEqual({ ...defaults, edge: 'left' });

    writeFileSync(file, '{"edge": "top", "hotkey": "Alt+Shift+K"}');
    expect(readSettings(file)).toEqual({ ...defaults, hotkey: 'Alt+Shift+K' });
  });

  it.each([
    ['a corrupt file', '{"edge": "le'],
    ['an empty file', ''],
    ['an unknown edge', '{"edge": "top"}'],
    ['an edge of the wrong type', '{"edge": 1}'],
    ['no edge', '{}'],
    ['JSON null', 'null'],
    ['a bare string', '"left"'],
    ['an array', '["left"]'],
  ])('falls back to the right edge on %s', (_case, contents) => {
    writeFileSync(file, contents);
    expect(readSettings(file)).toEqual(defaults);
  });

  it('ignores the hook port of earlier versions (#65: hooks no longer use a port)', () => {
    writeFileSync(file, '{"hookPort": 40000}');
    expect(readSettings(file)).toEqual(defaults);
  });

  it('reads back launch at login turned off', () => {
    writeSettings(file, { launchAtLogin: false });
    expect(readSettings(file)).toEqual({ ...defaults, launchAtLogin: false });
  });

  it.each(['"false"', '0', 'null'])('launches at login when the saved choice is %s, not a boolean', (value) => {
    writeFileSync(file, `{"launchAtLogin": ${value}}`);
    expect(readSettings(file).launchAtLogin).toBe(true);
  });

  it.each([true, false])('reads back the Claude Code hooks choice %s (#7)', (claudeHooks) => {
    writeSettings(file, { claudeHooks });
    expect(readSettings(file)).toEqual({ ...defaults, claudeHooks });
  });

  it.each(['"true"', '1', '{}'])('has not asked about Claude Code hooks when the saved choice is %s, not a boolean', (value) => {
    writeFileSync(file, `{"claudeHooks": ${value}}`);
    expect(readSettings(file).claudeHooks).toBeNull();
  });

  it('reads back the Codex hooks choice and its events (#149), and has not asked for anything else', () => {
    writeSettings(file, { codexHooks: false });
    expect(readSettings(file)).toEqual({ ...defaults, codexHooks: false });
    writeSettings(file, { codexHooks: true, codexHookEvents: ['Stop'] });
    expect(readSettings(file)).toEqual({ ...defaults, codexHooks: true, codexHookEvents: ['Stop'] });

    writeFileSync(file, '{"codexHooks": "true", "codexHookEvents": [1]}');
    expect(readSettings(file)).toEqual(defaults);
  });

  it('reads back the hook events a yes covered, and none for anything but a list of names (#62)', () => {
    writeSettings(file, { claudeHooks: true, claudeHookEvents: ['SessionStart', 'Stop'] });
    expect(readSettings(file)).toEqual({ ...defaults, claudeHooks: true, claudeHookEvents: ['SessionStart', 'Stop'] });

    for (const value of ['"Stop"', '[1]', '{}']) {
      writeFileSync(file, `{"claudeHookEvents": ${value}}`);
      expect(readSettings(file).claudeHookEvents).toBeNull();
    }
  });

  it('reads back a hotkey changed in Settings, keeping the other settings (#5)', () => {
    writeFileSync(file, '{"edge": "left", "launchAtLogin": false, "futureSetting": 1}');

    writeSettings(file, { hotkey: 'Alt+Shift+K' });

    expect(readSettings(file)).toEqual({ ...defaults, edge: 'left', launchAtLogin: false, hotkey: 'Alt+Shift+K' });
    expect(JSON.parse(readFileSync(file, 'utf8')).futureSetting).toBe(1);
  });

  it.each(['""', '"   "', '42', 'null', `"${'K+'.repeat(60)}K"`])('uses the default hotkey when the saved one is %s', (value) => {
    writeFileSync(file, `{"hotkey": ${value}}`);
    expect(readSettings(file).hotkey).toBe(DEFAULT_HOTKEY);
  });

  it('keeps a saved hotkey of exactly 64 characters and refuses one of 65', () => {
    const longest = `Alt+${'K'.repeat(60)}`;
    writeFileSync(file, JSON.stringify({ hotkey: longest }));
    expect(readSettings(file).hotkey).toBe(longest);

    writeFileSync(file, JSON.stringify({ hotkey: `${longest}K` }));
    expect(readSettings(file).hotkey).toBe(DEFAULT_HOTKEY);
  });

  it.each(['"A"', '"Shift+K"', '"Control+Shift"', '"Control+"', '"Foo+K"', '"Control+Alt+K"', '"CommandOrControl+Alt+K"'])(
    'uses the default hotkey on Windows when the saved one is %s, keeping the other settings',
    (value) => {
      writeFileSync(file, `{"edge": "left", "hotkey": ${value}}`);
      expect(readSettings(file, 'win32')).toEqual({ ...defaults, edge: 'left' });
    },
  );

  it.each(['Control+Alt+Shift+K', 'Alt+Super+F9', 'Control+num5'])('keeps a saved hotkey of %s on Windows', (hotkey) => {
    writeFileSync(file, JSON.stringify({ hotkey }));
    expect(readSettings(file, 'win32').hotkey).toBe(hotkey);
  });

  it('keeps Ctrl+Alt on macOS, where there is no AltGr', () => {
    writeFileSync(file, JSON.stringify({ hotkey: 'Control+Alt+K' }));
    expect(readSettings(file, 'darwin').hotkey).toBe('Control+Alt+K');
  });

  it('falls back to the defaults when the path is not a readable file', () => {
    expect(readSettings(dir)).toEqual(defaults);
  });
});

describe('the Theme (#59)', () => {
  it('starts a fresh install on Ink ledger', () => {
    expect(readSettings(file).theme).toBe('ink-ledger');
  });

  it.each(['framed-sheet', 'terminal-dark', 'ink-ledger'] as const)('reads back %s, chosen in Settings, keeping the other settings', (theme) => {
    writeSettings(file, { edge: 'left' });
    writeSettings(file, { theme });
    expect(readSettings(file)).toEqual({ ...defaults, edge: 'left', theme });
  });

  it.each([
    ['an unknown Theme', '"solarized"'],
    ['its display name rather than its id', '"Terminal dark"'],
    ['an id in the wrong case', '"Terminal-Dark"'],
    ['an empty string', '""'],
    ['a number', '2'],
    ['null', 'null'],
    ['an object', '{"id": "terminal-dark"}'],
    ['an inherited property name', '"constructor"'],
  ])('falls back to Ink ledger on %s, keeping the other settings', (_case, value) => {
    writeFileSync(file, `{"edge": "left", "theme": ${value}}`);
    expect(readSettings(file)).toEqual({ ...defaults, edge: 'left' });
  });
});

describe('the last folder a session was started in (#64)', () => {
  it('reads back the folder saved, keeping the other settings', () => {
    writeSettings(file, { edge: 'left' });
    writeSettings(file, { lastFolder: '/Users/dan/my project' });
    expect(readSettings(file)).toEqual({ ...defaults, edge: 'left', lastFolder: '/Users/dan/my project' });
  });

  it.each([
    ['a number', '2'],
    ['an empty string', '""'],
    ['an object', '{"path": "/x"}'],
    ['a path of over 4096 characters', JSON.stringify('/'.repeat(4097))],
  ])('reads none for %s, keeping the other settings', (_case, value) => {
    writeFileSync(file, `{"edge": "left", "lastFolder": ${value}}`);
    expect(readSettings(file)).toEqual({ ...defaults, edge: 'left' });
  });
});

describe('writing settings', () => {
  it('replaces the file whole, leaving no temporary file behind', () => {
    writeSettings(file, { ...defaults, edge: 'left' });
    writeSettings(file, defaults);

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(defaults);
    expect(readdirSync(dir)).toEqual(['settings.json']);
  });

  it('changes only the settings it is given, keeping an edge already saved', () => {
    writeSettings(file, { edge: 'left' });

    writeSettings(file, { hotkey: 'Alt+Shift+K' });

    expect(readSettings(file)).toEqual({ ...defaults, edge: 'left', hotkey: 'Alt+Shift+K' });
  });

  it('keeps a hotkey set by hand when the edge is saved from the tray', () => {
    writeFileSync(file, '{"hotkey": "Alt+Shift+K"}');

    writeSettings(file, { edge: 'left' });

    expect(readSettings(file)).toEqual({ ...defaults, edge: 'left', hotkey: 'Alt+Shift+K' });
  });

  it('keeps the edge and a hand-set hotkey when launch at login is turned off from the tray', () => {
    writeFileSync(file, '{"edge": "left", "hotkey": "Alt+Shift+K"}');

    writeSettings(file, { launchAtLogin: false });

    expect(readSettings(file)).toEqual({ ...defaults, edge: 'left', hotkey: 'Alt+Shift+K', launchAtLogin: false });
  });

  it.each(['', '  \r\n\t'])('treats an empty file (%j) as nothing to lose, and writes it', (blank) => {
    writeFileSync(file, blank);

    expect(writeSettings(file, { edge: 'left' })).toBe(true);

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ edge: 'left' });
  });

  it('never overwrites a non-empty file that does not parse', () => {
    writeFileSync(file, '{"hotkey": "Alt+Shift+K",');

    expect(writeSettings(file, { edge: 'left' })).toBe(false);

    expect(readFileSync(file, 'utf8')).toBe('{"hotkey": "Alt+Shift+K",');
  });

  it('keeps keys it does not know, so a newer or hand-edited file loses nothing', () => {
    writeFileSync(file, '{"edge": "left", "futureSetting": [1, 2]}');

    writeSettings(file, { edge: 'right' });

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ edge: 'right', futureSetting: [1, 2] });
  });

  it.each([
    ['a corrupt file', '{"edge": "le'],
    ['a file that is not an object', '["left"]'],
  ])('never overwrites %s, which may hold a hand-set hook port: it skips the write and says why', (_case, contents) => {
    writeFileSync(file, contents);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(writeSettings(file, { edge: 'left' })).toBe(false);

    expect(readFileSync(file, 'utf8')).toBe(contents);
    expect(readdirSync(dir)).toEqual(['settings.json']);
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0][0])).toContain(file);
  });

  it('creates the folder if it is missing, and says it saved', () => {
    const nested = join(dir, 'missing', 'settings.json');
    expect(writeSettings(nested, { ...defaults, edge: 'left' })).toBe(true);
    expect(readSettings(nested).edge).toBe('left');
  });

  it('warns instead of throwing when the file cannot be written, keeping what was saved', () => {
    writeSettings(file, { ...defaults, edge: 'left' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // A file where the folder should be: nothing can be written under it.
    const blocked = join(file, 'settings.json');

    expect(writeSettings(blocked, defaults)).toBe(false);
    expect(warn).toHaveBeenCalledOnce();
    expect(readSettings(file).edge).toBe('left');
  });

  it('keeps the old file and leaves no temporary file when the rename fails', () => {
    writeSettings(file, { edge: 'left' });
    const before = readFileSync(file, 'utf8');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    rename.fail = true;

    writeSettings(file, { edge: 'right' });

    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(readdirSync(dir)).toEqual(['settings.json']);
  });
});

describe('clearing a setting', () => {
  it('takes the key out, back to its default, keeping every other key', () => {
    writeFileSync(file, '{"claudeHooks": false, "edge": "left", "futureSetting": 1}');

    expect(clearSetting(file, 'claudeHooks')).toBe(true);

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ edge: 'left', futureSetting: 1 });
    expect(readSettings(file).claudeHooks).toBeNull();
  });

  it('does not create a settings file that is not there', () => {
    expect(clearSetting(file, 'claudeHooks')).toBe(true);

    expect(readdirSync(dir)).toEqual([]);
  });

  it('does not rewrite a file without the key', () => {
    writeFileSync(file, '{ "edge":"left" }');

    expect(clearSetting(file, 'claudeHooks')).toBe(true);

    expect(readFileSync(file, 'utf8')).toBe('{ "edge":"left" }');
  });

  it('leaves a corrupt file untouched: the key already reads as its default', () => {
    writeFileSync(file, '{"claudeHooks": tr');

    expect(clearSetting(file, 'claudeHooks')).toBe(true);

    expect(readFileSync(file, 'utf8')).toBe('{"claudeHooks": tr');
    expect(readSettings(file).claudeHooks).toBeNull();
  });

  it('says so when the file cannot be written', () => {
    writeFileSync(file, '{"claudeHooks": true}');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    rename.fail = true;

    expect(clearSetting(file, 'claudeHooks')).toBe(false);
    expect(readSettings(file).claudeHooks).toBe(true);
  });
});

describe('a settings file from a version that embedded claude.ai (#61)', () => {
  // As #8-#60 builds saved it: the claude.ai page last viewed, and #6's hook port. Nothing reads either now.
  const old = JSON.stringify(
    { edge: 'left', hotkey: 'Alt+Shift+K', claudeHooks: true, lastPage: 'https://claude.ai/code/session_abc', hookPort: 47615 },
    null,
    2,
  );

  it('reads the settings it still has and ignores the dead keys, without rewriting the file', () => {
    writeFileSync(file, old);

    expect(readSettings(file)).toEqual({ ...defaults, edge: 'left', hotkey: 'Alt+Shift+K', claudeHooks: true });
    expect(readFileSync(file, 'utf8')).toBe(old);
  });

  it('keeps the dead keys when it saves a change, as it keeps any key it does not know', () => {
    writeFileSync(file, old);

    expect(writeSettings(file, { edge: 'right' })).toBe(true);

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ ...JSON.parse(old), edge: 'right' });
  });
});
