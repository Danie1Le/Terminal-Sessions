import { linkSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';

// One smoke run per computer at a time (#97). The app under test registers the system-wide hotkey
// and the Global hotkey tests press real keys, so two runs at once (two worktrees, or an agent
// beside you) reach each other's app: one run's Ctrl+Shift+Space summons the other run's Peek,
// which then stays open whatever its tests do, and every test after it fails. A run that finds
// another under way waits for it.
//
// The lock is a file holding the run's pid, its mtime kept fresh by a heartbeat. It is live only
// while both hold: the heartbeat is recent and the pid is running. Anything else (a dead or reused
// pid with no heartbeat, an empty or garbled file) is stale and is taken over.

/** Per user: tmpdir is shared on Linux, and nobody else's file may hold our runs up. */
export const LOCK = join(tmpdir(), `terminal-sessions-smoke-${userInfo().username}.lock`);
/** How often the holder touches its lock. */
const HEARTBEAT_MS = 5_000;
/** A lock not touched for this long is stale, whatever pid it names: Windows reuses pids quickly. */
export const STALE_MS = 30_000;
/** Longer than any whole run, so a run that hangs can't block the next one for ever. */
const MAX_WAIT_MS = 20 * 60_000;

/** Whether process `pid` is still running (EPERM: it is, as another user). */
export function running(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** What a lock file holds and when it was last touched; null if there is none. */
function read(lock: string) {
  try {
    return { text: readFileSync(lock, 'utf8'), mtimeMs: statSync(lock).mtimeMs };
  } catch {
    return null;
  }
}

/** Creates `lock` holding `pid`, whole or not at all: written aside, then linked into place. */
function create(lock: string, pid: number) {
  const aside = `${lock}.${pid}.new`;
  writeFileSync(aside, String(pid), { mode: 0o600 });
  try {
    linkSync(aside, lock);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    return false;
  } finally {
    rmSync(aside, { force: true });
  }
}

export type Attempt = { taken: true } | { taken: false; holder: number };

/**
 * One try at taking `lock` for `pid`. A stale lock is taken over atomically: the waiters that saw
 * the same stale file race to create one claim file named after it (exclusive create), and only
 * the winner, having checked the lock is still that file, removes it. So two waiters never both
 * win, and a live holder's lock is never removed.
 */
export function attempt(lock: string, pid: number, now = Date.now(), isRunning = running): Attempt {
  if (create(lock, pid)) return { taken: true };
  const seen = read(lock);
  if (seen === null) return { taken: false, holder: 0 }; // Just let go: try again.
  const holder = /^[1-9]\d*$/.test(seen.text) ? Number(seen.text) : 0;
  if (holder > 0 && now - seen.mtimeMs < STALE_MS && isRunning(holder)) return { taken: false, holder };
  const claim = `${lock}.${Math.round(seen.mtimeMs)}-${holder}.claim`;
  try {
    writeFileSync(claim, String(pid), { flag: 'wx', mode: 0o600 });
  } catch {
    return { taken: false, holder }; // Another waiter is taking this one over.
  }
  try {
    const still = read(lock);
    if (still?.text === seen.text && still.mtimeMs === seen.mtimeMs) rmSync(lock);
    return create(lock, pid) ? { taken: true } : { taken: false, holder };
  } finally {
    rmSync(claim, { force: true });
  }
}

let heartbeat: NodeJS.Timeout | undefined;

/** Takes the lock, waiting while another live run holds it, and keeps it fresh. */
export async function setup() {
  const until = Date.now() + MAX_WAIT_MS;
  let told = false;
  for (;;) {
    const result = attempt(LOCK, process.pid);
    if (result.taken) break;
    if (Date.now() > until) throw new Error(`Another smoke run (process ${result.holder}) has held ${LOCK} for 20 minutes`);
    if (!told && result.holder > 0) console.log(`Waiting for another smoke run (process ${result.holder}) to finish…`);
    told ||= result.holder > 0;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  heartbeat = setInterval(() => {
    if (read(LOCK)?.text !== String(process.pid)) return; // Ours no longer: never touch another run's.
    const now = new Date();
    utimesSync(LOCK, now, now);
  }, HEARTBEAT_MS);
  heartbeat.unref();
}

/** Lets the next run go. */
export function teardown() {
  clearInterval(heartbeat);
  if (read(LOCK)?.text === String(process.pid)) rmSync(LOCK);
}
