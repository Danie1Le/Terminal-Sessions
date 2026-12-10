// Lets the app under test start the fake `claude` (test/fixtures/fake-claude) on Windows, and
// records how it started it. The app finds claude.cmd first on PATH, as a shell would; Node never
// starts a .cmd without a shell, so here, and only here, that one spawn is turned into Electron
// running the fake's script as Node. Every other program runs as asked. Anything named claude
// outside the fake's folder is refused, so a smoke run can never reach the real Claude Code.
// Each claude start is kept on globalThis.claudeSpawns: the command, its arguments and `shell`;
// globalThis.killClaudeRuns() ends the ones still running.
const childProcess = require('node:child_process');
const { basename, dirname, join } = require('node:path');

const fakeFolder = join(__dirname, '..', 'fixtures', 'fake-claude');
const spawn = childProcess.spawn;
globalThis.claudeSpawns = [];
/** Every fake claude started, so a test's cleanup can end the ones still running. */
const runs = [];
childProcess.spawn = function (command, args = [], options = {}) {
  if (!/^claude(\.\w+)?$/i.test(basename(String(command)))) return spawn.call(this, command, args, options);
  globalThis.claudeSpawns.push({ command, args, shell: options.shell });
  if (dirname(String(command)).toLowerCase() !== fakeFolder.toLowerCase()) throw new Error(`smoke: refused to start ${command}`);
  const run = !String(command).toLowerCase().endsWith('.cmd')
    ? spawn.call(this, command, args, options)
    : spawn.call(this, process.execPath, [join(fakeFolder, 'fake-claude.cjs'), ...args], { ...options, env: { ...options.env, ELECTRON_RUN_AS_NODE: '1' } });
  runs.push(run);
  return run;
};

/**
 * Ends every fake claude still running and resolves once they are gone (or 5 s pass): a test that
 * failed mid-run must leave nothing that blocks the next one's cleanup. On Windows, taskkill /T ends
 * what each started too (a hook still waiting holds the run's folder open there, so rmdir fails with
 * EBUSY); elsewhere only the fake claude itself is killed, as a folder in use can still be removed.
 */
globalThis.killClaudeRuns = () =>
  Promise.all(
    runs.splice(0).filter((run) => run.exitCode === null && run.signalCode === null).map((run) => {
      const gone = new Promise((resolve) => (run.once('exit', resolve), setTimeout(resolve, 5_000)));
      if (process.platform === 'win32') spawn(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(run.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      else run.kill('SIGKILL');
      return gone;
    }),
  );
