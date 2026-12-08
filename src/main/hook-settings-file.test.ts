import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addHooks, removeHooks } from './hook-installer';
import { BACKUP_SUFFIX, changeSettingsFile } from './hook-settings-file';

// Every test works on a settings.json in a fresh temp folder, never the user's real Claude Code settings.
let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ts-hooks-'));
  file = join(dir, '.claude', 'settings.json');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** The forwarder the entries run (#65), and the app after it moved. */
const FWD = { command: '/apps/terminal-sessions', args: ['--terminal-sessions-hook', '/data/hook-channel'] };
const MOVED = { ...FWD, command: '/moved/terminal-sessions' };
const install = () => changeSettingsFile(file, (text) => addHooks(text, FWD));
const uninstall = () => changeSettingsFile(file, removeHooks);

describe('changeSettingsFile', () => {
  it('creates the folder and file when Claude Code has none yet, with no backup', () => {
    expect(install()).toEqual({ ok: true });

    expect(JSON.parse(readFileSync(file, 'utf8')).hooks.Stop).toHaveLength(1);
    expect(existsSync(file + BACKUP_SUFFIX)).toBe(false);
  });

  it('keeps the original as a backup beside it, and leaves no temporary file', () => {
    mkdirSync(join(dir, '.claude'));
    writeFileSync(file, '{"model":"opus"}');

    expect(install()).toEqual({ ok: true });

    expect(readFileSync(file + BACKUP_SUFFIX, 'utf8')).toBe('{"model":"opus"}');
    expect(readdirSync(join(dir, '.claude')).sort()).toEqual(['settings.json', `settings.json${BACKUP_SUFFIX}`]);
  });

  it('keeps the backup of the file as it was before the first change, not a later one', () => {
    mkdirSync(join(dir, '.claude'));
    writeFileSync(file, '{"model":"opus"}');

    install();
    uninstall();
    changeSettingsFile(file, (text) => addHooks(text, MOVED));

    expect(readFileSync(file + BACKUP_SUFFIX, 'utf8')).toBe('{"model":"opus"}');
  });

  it('install, re-install and removal: the file before and after each', () => {
    mkdirSync(join(dir, '.claude'));
    const before = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } }, null, 2);
    writeFileSync(file, before);

    install();
    const installed = readFileSync(file, 'utf8');
    expect(JSON.parse(installed).hooks.Stop).toEqual([
      { hooks: [{ type: 'command', command: 'say done' }] },
      { hooks: [{ type: 'command', ...FWD, timeout: 5 }] },
    ]);

    expect(install()).toEqual({ ok: true });
    expect(readFileSync(file, 'utf8')).toBe(installed);

    expect(uninstall()).toEqual({ ok: true });
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('does not write at all when nothing changes', () => {
    expect(uninstall()).toEqual({ ok: true });

    expect(existsSync(file)).toBe(false);
  });

  it('reports a file it cannot parse and leaves it byte for byte', () => {
    mkdirSync(join(dir, '.claude'));
    const commented = '{\n  // mine\n  "model": "opus",\n}\n';
    writeFileSync(file, commented);

    const result = install();

    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ problem: expect.stringContaining('not plain JSON') });
    expect(readFileSync(file, 'utf8')).toBe(commented);
    expect(readdirSync(join(dir, '.claude'))).toEqual(['settings.json']);
  });

  it('refuses a read-only file before any backup, writing nothing', () => {
    mkdirSync(join(dir, '.claude'));
    writeFileSync(file, '{"model":"opus"}');
    chmodSync(file, 0o444); // The read-only attribute on Windows.

    try {
      expect(install()).toEqual({ ok: false, problem: `Didn't change ${file}: it is read-only. Nothing was written.` });

      expect(readFileSync(file, 'utf8')).toBe('{"model":"opus"}');
      expect(readdirSync(join(dir, '.claude'))).toEqual(['settings.json']);
    } finally {
      chmodSync(file, 0o644); // So the temp folder can be removed.
    }
  });

  it('leaves a read-only file alone without complaint when nothing would change', () => {
    mkdirSync(join(dir, '.claude'));
    writeFileSync(file, '{"model":"opus"}');
    chmodSync(file, 0o444);

    try {
      expect(uninstall()).toEqual({ ok: true });
    } finally {
      chmodSync(file, 0o644);
    }
  });

  it('reports a file it cannot read', () => {
    mkdirSync(file, { recursive: true }); // A folder where the file should be.

    expect(install()).toMatchObject({ ok: false });
  });
});
