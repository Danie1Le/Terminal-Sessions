import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { removeOldClaudeData } from './old-claude-data';

/** Set to make the next `rm` fail. */
const failRm = vi.hoisted(() => ({ next: false }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...fs,
    rm: (...args: Parameters<typeof fs.rm>) => {
      if (!failRm.next) return fs.rm(...args);
      failRm.next = false;
      return Promise.reject(Object.assign(new Error('EBUSY: resource busy or locked, rm'), { code: 'EBUSY' }));
    },
  };
});

let userData: string;
let outside: string;
const logLine = () => vi.fn<(...data: unknown[]) => void>();
let log: { info: ReturnType<typeof logLine>; warn: ReturnType<typeof logLine> };
const partitions = () => join(userData, 'Partitions');
const claude = () => join(partitions(), 'claude');

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'ts-old-claude-'));
  outside = mkdtempSync(join(tmpdir(), 'ts-old-claude-outside-'));
  log = { info: logLine(), warn: logLine() };
});

afterEach(() => {
  rmSync(userData, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe('removing the old claude.ai sign-in data (#61)', () => {
  it('deletes the claude partition folder and all it holds, leaves every other partition, and logs it in one line', async () => {
    mkdirSync(join(claude(), 'Network'), { recursive: true });
    writeFileSync(join(claude(), 'Network', 'Cookies'), 'sign-in');
    mkdirSync(join(partitions(), 'other'));

    expect(await removeOldClaudeData(userData, log)).toBe('removed');

    expect(existsSync(claude())).toBe(false);
    expect(existsSync(join(partitions(), 'other'))).toBe(true);
    expect(log.info).toHaveBeenCalledOnce();
    expect(String(log.info.mock.calls[0][0])).toContain(claude());
  });

  it('removes only the link when the folder is a link, never what it points to', async () => {
    writeFileSync(join(outside, 'keep.txt'), 'keep');
    mkdirSync(partitions());
    symlinkSync(outside, claude(), 'junction');

    expect(await removeOldClaudeData(userData, log)).toBe('link removed');

    expect(existsSync(claude())).toBe(false);
    expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('keep');
    expect(log.info).toHaveBeenCalledOnce();
  });

  it('does nothing but log one line when Partitions is itself a link, so nothing outside userData is touched', async () => {
    mkdirSync(join(outside, 'claude'));
    writeFileSync(join(outside, 'claude', 'keep.txt'), 'keep');
    symlinkSync(outside, partitions(), 'junction'); // A dir symlink off Windows.

    expect(await removeOldClaudeData(userData, log)).toBe('not a folder');

    expect(readFileSync(join(outside, 'claude', 'keep.txt'), 'utf8')).toBe('keep');
    expect(log.info).toHaveBeenCalledOnce();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('removes a link nested inside the folder as a link, never what it points to', async () => {
    writeFileSync(join(outside, 'keep.txt'), 'keep');
    mkdirSync(join(claude(), 'Network'), { recursive: true });
    symlinkSync(outside, join(claude(), 'Network', 'inner'), 'junction');

    expect(await removeOldClaudeData(userData, log)).toBe('removed');

    expect(existsSync(claude())).toBe(false);
    expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('keep');
  });

  it('does nothing, and logs nothing, when there is no such folder', async () => {
    expect(await removeOldClaudeData(userData, log)).toBe('absent');

    expect(log.info).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('leaves a file of that name alone', async () => {
    mkdirSync(partitions());
    writeFileSync(claude(), 'not ours');

    expect(await removeOldClaudeData(userData, log)).toBe('not a folder');

    expect(readFileSync(claude(), 'utf8')).toBe('not ours');
    expect(log.info).not.toHaveBeenCalled();
  });

  it('logs a failure and resolves anyway, so the app still starts', async () => {
    mkdirSync(claude(), { recursive: true });
    failRm.next = true; // As Windows does (EBUSY) while a file in it is held open.

    expect(await removeOldClaudeData(userData, log)).toBe('failed');

    expect(log.warn).toHaveBeenCalledOnce();
    expect(log.info).not.toHaveBeenCalled();
  });
});
