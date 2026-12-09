import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { attempt, STALE_MS } from './one-run';

// The smoke run lock (#97). Runs in the unit project: no app, only files in a temp folder.
let dir: string;
let lock: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ts-one-run-'));
  lock = join(dir, 'smoke.lock');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const alive = () => true;
const dead = () => false;
/** Writes a lock holding `text`, last touched `ago` ms before `now`. */
function lockWith(text: string, now: number, ago = 0) {
  writeFileSync(lock, text);
  const when = new Date(now - ago);
  utimesSync(lock, when, when);
}

describe('attempt', () => {
  it('takes a free lock, holding its pid, and leaves nothing else beside it', () => {
    expect(attempt(lock, 101)).toEqual({ taken: true });
    expect(readFileSync(lock, 'utf8')).toBe('101');
    expect(readdirSync(dir)).toEqual(['smoke.lock']);
  });

  it('waits on a live lock: fresh heartbeat and a running pid', () => {
    const now = Date.now();
    lockWith('202', now, STALE_MS - 1_000);
    expect(attempt(lock, 101, now, alive)).toEqual({ taken: false, holder: 202 });
    expect(readFileSync(lock, 'utf8')).toBe('202');
  });

  it('takes over a reused pid whose heartbeat has stopped', () => {
    const now = Date.now();
    lockWith('202', now, STALE_MS + 1_000);
    expect(attempt(lock, 101, now, alive)).toEqual({ taken: true });
    expect(readFileSync(lock, 'utf8')).toBe('101');
  });

  it('takes over a fresh lock whose pid is gone', () => {
    const now = Date.now();
    lockWith('202', now);
    expect(attempt(lock, 101, now, dead)).toEqual({ taken: true });
  });

  it.each(['', 'garbage', '0', '-5', '12abc'])('takes over a lock holding %j, however fresh', (text) => {
    const now = Date.now();
    lockWith(text, now);
    expect(attempt(lock, 101, now, alive)).toEqual({ taken: true });
    expect(readFileSync(lock, 'utf8')).toBe('101');
  });

  it('lets only one waiter win while another holds the claim on the same stale lock', () => {
    const now = Date.now();
    lockWith('202', now, STALE_MS + 1_000);
    writeFileSync(`${lock}.${Math.round(now - STALE_MS - 1_000)}-202.claim`, '303'); // Waiter 303, mid-takeover.
    expect(attempt(lock, 101, now, alive)).toEqual({ taken: false, holder: 202 });
    expect(readFileSync(lock, 'utf8')).toBe('202');
  });

  it("never removes a lock another waiter took over after this one saw it stale", () => {
    const now = Date.now();
    lockWith('202', now, STALE_MS + 1_000);
    expect(attempt(lock, 303, now, alive)).toEqual({ taken: true }); // The first waiter wins.
    // A late waiter that read the old stale file: the lock is now 303's, fresh and running.
    expect(attempt(lock, 101, now, (pid) => pid === 303)).toEqual({ taken: false, holder: 303 });
    expect(readFileSync(lock, 'utf8')).toBe('303');
  });

  it('lets exactly one of several processes racing for one stale lock win', async () => {
    // As .mts, so Node runs it as an ES module with its types stripped (the package is CommonJS).
    const one = join(dir, 'one-run.mts');
    copyFileSync(join(import.meta.dirname, 'one-run.ts'), one);
    for (let round = 0; round < 3; round++) {
      lockWith('999999', Date.now(), STALE_MS + 1_000);
      const startAt = Date.now() + 1_500; // All try at once, after every process has started.
      const script = `import { attempt } from ${JSON.stringify(`file:///${one.replaceAll('\\', '/')}`)};
        while (Date.now() < ${startAt});
        console.log(attempt(${JSON.stringify(lock)}, process.pid).taken);
        setTimeout(() => {}, 2_000); // The winner stays running while the others look.`;
      const results = await Promise.all(
        Array.from({ length: 6 }, () => {
          const child = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', script]);
          let out = '';
          child.stdout.on('data', (chunk) => (out += chunk));
          return new Promise<string>((resolve) => child.on('close', () => resolve(out.trim())));
        }),
      );
      expect(results.filter((taken) => taken === 'true')).toHaveLength(1);
      expect(results.filter((taken) => taken === 'false')).toHaveLength(5);
      rmSync(lock);
      expect(existsSync(lock)).toBe(false);
    }
  }, 30_000);
});
