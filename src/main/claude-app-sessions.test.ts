import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ARCHIVED_IN_APP, claudeAppDataFolders, findAppSession, NOT_IN_APP, SHARED_TITLE } from './claude-app-sessions';

let data: string;
beforeEach(() => {
  data = mkdtempSync(path.join(tmpdir(), 'ts-app-data-'));
});
afterEach(() => rmSync(data, { recursive: true, force: true }));

/** Writes one app session record, as the Claude app keeps it. */
function record(name: string, fields: object, root = data) {
  const folder = path.join(root, 'claude-code-sessions', 'account', 'org');
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, `local_${name}.json`), JSON.stringify(fields));
}

describe('findAppSession', () => {
  it("names the app's sidebar entry for a Claude Code session, current or earlier", async () => {
    record('a', { title: 'Fix the login page', cliSessionId: 'cli-now', priorCliSessionIds: ['cli-before'] });
    record('b', { title: 'Other work', cliSessionId: 'cli-other' });
    expect(await findAppSession([data], 'cli-now')).toEqual({ title: 'Fix the login page' });
    expect(await findAppSession([data], 'cli-before')).toEqual({ title: 'Fix the login page' });
  });

  it('says so when the app has no such session, or it has no title', async () => {
    record('a', { title: 'Fix the login page', cliSessionId: 'cli-now' });
    record('b', { title: '  ', cliSessionId: 'cli-untitled' });
    expect(await findAppSession([data], 'cli-missing')).toEqual({ problem: NOT_IN_APP });
    expect(await findAppSession([data], 'cli-untitled')).toEqual({ problem: NOT_IN_APP });
    expect(await findAppSession([path.join(data, 'nothing-here')], 'cli-now')).toEqual({ problem: NOT_IN_APP });
  });

  it('refuses an archived session, which the sidebar no longer lists', async () => {
    record('a', { title: 'Old work', cliSessionId: 'cli-now', isArchived: true });
    expect(await findAppSession([data], 'cli-now')).toEqual({ problem: ARCHIVED_IN_APP });
  });

  it('refuses a title another listed session shares, so a reply never lands in the wrong one', async () => {
    record('a', { title: 'Same name', cliSessionId: 'cli-now' });
    record('b', { title: 'Same name', cliSessionId: 'cli-other' });
    expect(await findAppSession([data], 'cli-now')).toEqual({ problem: SHARED_TITLE });
  });

  it('lets an archived twin be: only listed sessions can be clicked', async () => {
    record('a', { title: 'Same name', cliSessionId: 'cli-now' });
    record('b', { title: 'Same name', cliSessionId: 'cli-other', isArchived: true });
    expect(await findAppSession([data], 'cli-now')).toEqual({ title: 'Same name' });
  });

  it('counts the same session recorded in two data folders as one, not as a twin', async () => {
    const store = path.join(data, 'store');
    record('a', { title: 'Same name', cliSessionId: 'cli-now' });
    record('a', { title: 'Same name', cliSessionId: 'cli-now' }, store);
    expect(await findAppSession([data, store], 'cli-now')).toEqual({ title: 'Same name' });
  });

  it("prefers the record whose current session is the id over one that only lists it as earlier", async () => {
    const store = path.join(data, 'store');
    record('old', { title: 'Old name', cliSessionId: 'cli-gone', priorCliSessionIds: ['cli-now'] });
    record('new', { title: 'New name', cliSessionId: 'cli-now' }, store);
    expect(await findAppSession([data, store], 'cli-now')).toEqual({ title: 'New name' });
  });

  it('skips a record that is not JSON', async () => {
    record('a', { title: 'Fix the login page', cliSessionId: 'cli-now' });
    writeFileSync(path.join(data, 'claude-code-sessions', 'account', 'org', 'local_bad.json'), '{ half');
    expect(await findAppSession([data], 'cli-now')).toEqual({ title: 'Fix the login page' });
  });
});

describe('claudeAppDataFolders', () => {
  it("looks in the installer's and each Store package's data folder", async () => {
    mkdirSync(path.join(data, 'Claude-Data', 'claude_abc'), { recursive: true });
    writeFileSync(path.join(data, 'Claude-Data', 'stray.txt'), '');
    expect(await claudeAppDataFolders({ APPDATA: path.join(data, 'Roaming'), LOCALAPPDATA: data })).toEqual([
      path.join(data, 'Roaming', 'Claude'),
      path.join(data, 'Claude-Data', 'claude_abc'),
    ]);
  });

  it('uses only TS_CLAUDE_APP_DATA when it is set', async () => {
    expect(await claudeAppDataFolders({ TS_CLAUDE_APP_DATA: data, LOCALAPPDATA: data })).toEqual([data]);
  });
});
