import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// One smoke run per computer at a time (#97). The app under test registers the system-wide hotkey
// and the Global hotkey tests press real keys, so two runs at once (two worktrees, or an agent
// beside you) reach each other's app: one run's Ctrl+Shift+Space summons the other run's Peek,
// which then stays open whatever its tests do, and every test after it fails. A run that finds
// another under way waits for it; a lock left by a run that died is taken over.

/** Shared by every checkout on this computer: tmpdir is per user, not per folder. */
const LOCK = join(tmpdir(), 'terminal-sessions-smoke.lock');
/** Longer than any whole run, so a run that hangs can't block the next one for ever. */
const MAX_WAIT_MS = 20 * 60_000;

/** Whether process `pid` is still running (EPERM: it is, as another user). */
function running(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The process id the lock holds, as written; '' if there is none. */
const holderOf = () => {
  try {
    return readFileSync(LOCK, 'utf8');
  } catch {
    return '';
  }
};

/** Takes the lock, waiting while another live run holds it. */
export async function setup() {
  const until = Date.now() + MAX_WAIT_MS;
  let told = false;
  for (;;) {
    try {
      writeFileSync(LOCK, String(process.pid), { flag: 'wx' });
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const holder = Number(holderOf());
    // Not yet written (holder NaN) or just let go (0): look again in a moment.
    if (holder > 0 && !running(holder)) {
      rmSync(LOCK, { force: true }); // Left by a run that died.
      continue;
    }
    if (Date.now() > until) throw new Error(`Another smoke run (process ${holder}) has held ${LOCK} for 20 minutes`);
    if (!told) console.log(`Waiting for another smoke run (process ${holder}) to finish…`);
    told = true;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

/** Lets the next run go. */
export function teardown() {
  if (holderOf() === String(process.pid)) rmSync(LOCK);
}
