import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeFileAtomic } from './atomic-write';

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
let temporary: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ts-atomic-'));
  file = join(dir, 'out.json');
  temporary = `${file}.terminal-sessions-tmp`;
});

afterEach(() => {
  rename.fail = false;
  rmSync(dir, { recursive: true, force: true });
});

describe('writeFileAtomic', () => {
  it('replaces the whole file and leaves no temporary file', () => {
    writeFileSync(file, 'old and longer than the new text');
    writeFileAtomic(file, 'new');
    expect(readFileSync(file, 'utf8')).toBe('new');
    expect(readdirSync(dir)).toEqual(['out.json']);
  });

  it('creates the folder when it is missing', () => {
    const nested = join(dir, 'a', 'b', 'out.json');
    writeFileAtomic(nested, 'x');
    expect(readFileSync(nested, 'utf8')).toBe('x');
  });

  it('keeps the old file and leaves no temporary file when the rename fails', () => {
    writeFileSync(file, 'old');
    rename.fail = true;
    expect(() => writeFileAtomic(file, 'new')).toThrow(/EPERM/);
    expect(readFileSync(file, 'utf8')).toBe('old');
    expect(existsSync(temporary)).toBe(false);
  });

  it('writes over a temporary file a crashed write left behind', () => {
    // A read-only leftover makes a plain write fail on Windows, so this fails there without the fix.
    writeFileSync(temporary, 'half');
    chmodSync(temporary, 0o444);
    writeFileAtomic(file, 'new');
    expect(readFileSync(file, 'utf8')).toBe('new');
    expect(existsSync(temporary)).toBe(false);
  });

  // File permission bits are only observable on POSIX.
  describe.skipIf(process.platform === 'win32')('mode', () => {
    it('gives a new file the requested permissions', () => {
      writeFileAtomic(file, 'x', 0o600);
      expect(statSync(file).mode & 0o777).toBe(0o600);
    });

    it('gives the file the requested permissions even when a stale temporary file has others', () => {
      writeFileSync(temporary, 'half', { mode: 0o666 });
      chmodSync(temporary, 0o666);
      writeFileAtomic(file, 'x', 0o600);
      expect(statSync(file).mode & 0o777).toBe(0o600);
    });
  });
});
