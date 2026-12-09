// Lets the app under test start the fake `claude` (test/fixtures/fake-claude) on Windows, and
// records how it started it. The app finds claude.cmd first on PATH, as a shell would; Node never
// starts a .cmd without a shell, so here, and only here, that one spawn is turned into Electron
// running the fake's script as Node. Every other program runs as asked. Anything named claude
// outside the fake's folder is refused, so a smoke run can never reach the real Claude Code.
// Each claude start is kept on globalThis.claudeSpawns: the command, its arguments and `shell`.
const childProcess = require('node:child_process');
const { basename, dirname, join } = require('node:path');

const fakeFolder = join(__dirname, '..', 'fixtures', 'fake-claude');
const spawn = childProcess.spawn;
globalThis.claudeSpawns = [];
childProcess.spawn = function (command, args = [], options = {}) {
  if (!/^claude(\.\w+)?$/i.test(basename(String(command)))) return spawn.call(this, command, args, options);
  globalThis.claudeSpawns.push({ command, args, shell: options.shell });
  if (dirname(String(command)).toLowerCase() !== fakeFolder.toLowerCase()) throw new Error(`smoke: refused to start ${command}`);
  if (!String(command).toLowerCase().endsWith('.cmd')) return spawn.call(this, command, args, options);
  return spawn.call(this, process.execPath, [join(fakeFolder, 'fake-claude.cjs'), ...args], { ...options, env: { ...options.env, ELECTRON_RUN_AS_NODE: '1' } });
};
