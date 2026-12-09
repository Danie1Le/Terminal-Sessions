import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { folderProblem, normalFolder } from './folder-choice';

// The folder a new session starts in (#64): only an existing, plain local folder.
let scratch: string;
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'ts-folder-'));
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

const platform = process.platform;
const GONE = 'This folder isn’t there any more';
const NOT_LOCAL = 'Choose a folder on this computer, not a network or device path';

describe('folderProblem (#64)', () => {
  it.each([
    ['spaces', 'my project'],
    ['unicode', 'Проект 世界 café'],
    ['a leading dash', '-p --resume'],
  ])('takes an existing folder whose name has %s', (_case, name) => {
    const folder = join(scratch, name);
    mkdirSync(folder);

    expect(folderProblem(folder, platform)).toBeNull();
  });

  it('refuses a folder that is not there, and a file', () => {
    const file = join(scratch, 'notes.txt');
    writeFileSync(file, 'x');

    expect(folderProblem(join(scratch, 'missing'), platform)).toBe(GONE);
    expect(folderProblem(file, platform)).toBe(GONE);
  });

  it.each([
    ['a UNC share', '\\\\server\\share\\project'],
    ['a UNC share with forward slashes', '//server/share/project'],
    ['a device path', '\\\\?\\C:\\work'],
    ['a device namespace path', '\\\\.\\C:\\work'],
    ['a long UNC path', '\\\\?\\UNC\\server\\share'],
    ['a drive-relative path', 'C:work'],
    ['a rooted path with no drive', '\\work'],
    ['a relative path', 'work\\project'],
    ['an empty path', ''],
    ['a path holding a NUL', 'C:\\work\0\\x'],
  ])('on Windows, refuses %s without looking at the disk', (_case, path) => {
    const looked: string[] = [];
    const fs = { isDirectory: (p: string) => (looked.push(p), true), realpath: (p: string) => p };

    expect(folderProblem(path, 'win32', fs)).toBe(NOT_LOCAL);
    expect(looked).toEqual([]);
  });

  it.each([
    ['a network share', '//server/share'],
    ['a relative path', 'work/project'],
    ['an empty path', ''],
  ])('elsewhere, refuses %s without looking at the disk', (_case, path) => {
    const fs = { isDirectory: () => true, realpath: (p: string) => p };

    expect(folderProblem(path, 'darwin', fs)).toBe(NOT_LOCAL);
  });

  it('refuses a drive letter mapped to a network share, or a link to one: its real path is a UNC path', () => {
    const fs = { isDirectory: () => true, realpath: () => '\\\\server\\share\\project' };

    expect(folderProblem('Z:\\project', 'win32', fs)).toBe(NOT_LOCAL);
  });

  it('takes a plain local folder on either platform', () => {
    const fs = { isDirectory: () => true, realpath: (p: string) => p };

    expect(folderProblem('C:\\Users\\dan\\my project', 'win32', fs)).toBeNull();
    expect(folderProblem('/Users/dan/my project', 'darwin', fs)).toBeNull();
  });

  it('refuses anything but a string, and an absurdly long path', () => {
    expect(folderProblem(42, platform)).toBe(NOT_LOCAL);
    expect(folderProblem(`${scratch}${'x'.repeat(5_000)}`, platform)).toBe(NOT_LOCAL);
  });
});

describe('normalFolder (#64)', () => {
  it.each([
    ['a trailing separator', 'C:\\Users\\dan\\work\\', '/Users/dan/work/'],
    ['a .. segment', 'C:\\Users\\dan\\work\\src\\..', '/Users/dan/work/src/..'],
    ['both, and a . segment', 'C:\\Users\\dan\\.\\work\\src\\..\\', '/Users/dan/./work/src/../'],
  ])('gives the folder a child would see as its cwd, for a path with %s', (_case, windows, posix) => {
    expect(normalFolder(windows, 'win32')).toBe('C:\\Users\\dan\\work');
    expect(normalFolder(posix, 'darwin')).toBe('/Users/dan/work');
  });

  it('then takes the folder it leads to', () => {
    const folder = join(scratch, 'work');
    mkdirSync(join(folder, 'src'), { recursive: true });

    for (const path of [`${folder}${sep}`, `${join(folder, 'src')}${sep}..`]) {
      expect(normalFolder(path, platform)).toBe(folder);
      expect(folderProblem(normalFolder(path, platform), platform)).toBeNull();
    }
  });

  it('leaves a path that is not plain local as it is, for folderProblem to refuse, never resolving it against the app', () => {
    for (const path of ['work\\..', '\\\\server\\share\\a\\..', 'C:work', 42]) {
      expect(normalFolder(path, 'win32')).toBe(path);
      expect(folderProblem(normalFolder(path, 'win32'), 'win32')).toBe(NOT_LOCAL);
    }
  });
});
