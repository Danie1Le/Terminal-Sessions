import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearSetting, DEFAULT_HOOK_PORT, DEFAULT_HOTKEY, readSettings, writeSettings, type Settings } from './settings';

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
const defaults: Settings = { edge: 'right', hookPort: DEFAULT_HOOK_PORT, launchAtLogin: true, hotkey: 'CommandOrControl+Shift+Space', claudeHooks: null, lastPage: null };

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
  it('puts a fresh install, with no settings file yet, on the right edge with hooks on the default port, launching at login', () => {
    expect(readSettings(file)).toEqual(defaults);
  });

  it('uses a hook port outside the range the OS hands out to outgoing connections', () => {
    // Windows' and macOS's ephemeral ports start at 49152; below 1024 needs admin rights.
    expect(DEFAULT_HOOK_PORT).toBeGreaterThanOrEqual(1024);
    expect(DEFAULT_HOOK_PORT).toBeLessThan(49152);
  });

  it('reads back the settings it saved, across restarts', () => {
    writeSettings(file, { edge: 'left', hookPort: 40000 });
    expect(readSettings(file)).toEqual({ ...defaults, edge: 'left', hookPort: 40000 });

    writeSettings(file, { edge: 'right', hookPort: 65535 });
    expect(readSettings(file)).toEqual({ ...defaults, hookPort: 65535 });
  });

  it('reads each setting on its own, so one bad value keeps the others', () => {
    writeFileSync(file, '{"edge": "left", "hookPort": "nope"}');
    expect(readSettings(file)).toEqual({ ...defaults, edge: 'left' });

    writeFileSync(file, '{"edge": "top", "hookPort": 40000}');
    expect(readSettings(file)).toEqual({ ...defaults, hookPort: 40000 });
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

  it.each([
    ['a port that is not a number', '"47615"'],
    ['a fractional port', '47615.5'],
    ['port 0 (any port: hooks could not find it)', '0'],
    ['a port that needs admin rights', '1023'],
    ['a port past the last one', '65536'],
    ['a negative port', '-1'],
  ])('falls back to the default hook port on %s', (_case, port) => {
    writeFileSync(file, `{"hookPort": ${port}}`);
    expect(readSettings(file).hookPort).toBe(DEFAULT_HOOK_PORT);
  });

  it.each([1024, 65535])('accepts hook port %i', (port) => {
    writeFileSync(file, `{"hookPort": ${port}}`);
    expect(readSettings(file).hookPort).toBe(port);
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

  it('reads back a hotkey changed in Settings, keeping the other settings (#5)', () => {
    writeFileSync(file, '{"edge": "left", "hookPort": 40000, "futureSetting": 1}');

    writeSettings(file, { hotkey: 'Alt+Shift+K' });

    expect(readSettings(file)).toEqual({ ...defaults, edge: 'left', hookPort: 40000, hotkey: 'Alt+Shift+K' });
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

describe('writing settings', () => {
  it('replaces the file whole, leaving no temporary file behind', () => {
    writeSettings(file, { ...defaults, edge: 'left' });
    writeSettings(file, defaults);

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(defaults);
    expect(readdirSync(dir)).toEqual(['settings.json']);
  });

  it('changes only the settings it is given, keeping an edge already saved', () => {
    writeSettings(file, { edge: 'left' });

    writeSettings(file, { hookPort: 40000 });

    expect(readSettings(file)).toEqual({ ...defaults, edge: 'left', hookPort: 40000 });
  });

  it('keeps a hook port set by hand when the edge is saved from the tray', () => {
    writeFileSync(file, '{"hookPort": 40000}');

    writeSettings(file, { edge: 'left' });

    expect(readSettings(file)).toEqual({ ...defaults, edge: 'left', hookPort: 40000 });
  });

  it('keeps the edge and a hand-set hook port when launch at login is turned off from the tray', () => {
    writeFileSync(file, '{"edge": "left", "hookPort": 40000}');

    writeSettings(file, { launchAtLogin: false });

    expect(readSettings(file)).toEqual({ ...defaults, edge: 'left', hookPort: 40000, launchAtLogin: false });
  });

  it.each(['', '  \r\n\t'])('treats an empty file (%j) as nothing to lose, and writes it', (blank) => {
    writeFileSync(file, blank);

    expect(writeSettings(file, { edge: 'left' })).toBe(true);

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ edge: 'left' });
  });

  it('never overwrites a non-empty file that does not parse', () => {
    writeFileSync(file, '{"hookPort": 40000,');

    expect(writeSettings(file, { edge: 'left' })).toBe(false);

    expect(readFileSync(file, 'utf8')).toBe('{"hookPort": 40000,');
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

    expect(writeSettings(file, { lastPage: 'https://claude.ai/code' })).toBe(false);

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

describe('the page last viewed in the Peek (#8)', () => {
  it('reads back a claude.ai conversation page saved before a restart', () => {
    writeSettings(file, { lastPage: 'https://claude.ai/chat/0b5a1c2e-1111-2222-3333-444455556666' });

    expect(readSettings(file).lastPage).toBe('https://claude.ai/chat/0b5a1c2e-1111-2222-3333-444455556666');
  });

  it.each([
    ['another site', 'https://evil.example/'],
    ['a claude.ai page off the allowlist', 'https://claude.ai/settings/billing'],
    ['plain http', 'http://claude.ai/code'],
    ['no string', 42],
  ])('reads %s, edited into the file by hand, as none', (_case, lastPage) => {
    writeFileSync(file, JSON.stringify({ edge: 'left', lastPage }));

    expect(readSettings(file)).toEqual({ ...defaults, edge: 'left', lastPage: null });
  });

  it('keeps the other settings when it saves the page', () => {
    writeSettings(file, { edge: 'left', hookPort: 40000 });

    writeSettings(file, { lastPage: 'https://claude.ai/code' });

    expect(readSettings(file)).toEqual({ ...defaults, edge: 'left', hookPort: 40000, lastPage: 'https://claude.ai/code' });
  });
});
