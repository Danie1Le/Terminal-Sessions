import { spawn } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClaudeCodeProvider, type ClaudeCodeOptions } from './claude-code';
import { findClaude, installFolders } from './claude-code-runner';
import type { ThreadItem } from './provider';

// Watched, never replaced: each test sees exactly how the runner started `claude`.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

// Sending a reply (#62), tested through the Provider interface on a copy of the fixture config folder
// and the fake `claude` (test/fixtures/fake-claude), started by node directly: no shell, no tokens.
const FIXTURES = join(import.meta.dirname, '..', '..', 'test', 'fixtures');
const FAKE = join(FIXTURES, 'fake-claude', 'fake-claude.cjs');
/** The fixture session run in a terminal, in C:\work\terminal-sessions. */
const TERMINAL = '2b7d4e10-8c3f-4a5b-9d6e-7f8a9b0c1d22';
/** The fixture session run in the Claude desktop app. */
const DESKTOP = '1f0c6a52-3a6e-4c7e-9b1e-5d2a4f0e8a11';

let configDir: string;
let scratch: string;
let project: string;
const log = () => join(scratch, 'calls.jsonl');
const modeFile = () => join(scratch, 'mode.json');
/** Every call the fake took, oldest first. */
const calls = (): { args: string[]; cwd: string; stdin: string; claudeEnv: string[]; replyMarker: string | null }[] =>
  existsSync(log()) ? readFileSync(log(), 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
const setMode = (mode: object) => writeFileSync(modeFile(), JSON.stringify(mode));
const transcript = () => join(configDir, 'projects', 'C--work-terminal-sessions', `${TERMINAL}.jsonl`);

beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), 'ts-send-config-'));
  cpSync(join(FIXTURES, 'claude-config'), configDir, { recursive: true });
  // realpath: macOS's temp folder is a link (/var -> /private/var), and a child's cwd reads as the real path.
  scratch = realpathSync(mkdtempSync(join(tmpdir(), 'ts-send-')));
  // The terminal session's folder, as its transcript names it, made real so the reply can run in it.
  project = join(scratch, 'terminal-sessions');
  mkdirSync(project);
  writeFileSync(transcript(), readFileSync(transcript(), 'utf8').replaceAll('C:\\\\work\\\\terminal-sessions', project.replaceAll('\\', '\\\\')));
});
afterEach(() => {
  // A stopped claude's tool can hold its folder a moment longer on Windows (EBUSY): retry.
  rmSync(configDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  vi.mocked(spawn).mockClear();
});

/** The Provider with the fake `claude` run by node, its log and mode file, and these options. */
function provider(options: Partial<ClaudeCodeOptions> = {}) {
  return createClaudeCodeProvider(configDir, {
    claude: () => ({ command: process.execPath, args: [FAKE] }),
    env: { ...process.env, CLAUDE_CONFIG_DIR: configDir, FAKE_CLAUDE_LOG: log(), FAKE_CLAUDE_MODE_FILE: modeFile() },
    ...options,
  });
}

/** Sends `text` to session `id`, keeping every set of steps the reply streamed. */
async function send(id: string, text: string, options: Partial<ClaudeCodeOptions> = {}, marker?: string) {
  const updates: ThreadItem[][] = [];
  const claude = provider(options);
  await claude.list(); // The Peek sends only to a session it listed.
  const problem = await claude.send(id, text, (items) => updates.push(items), marker);
  return { problem, updates };
}

describe('Claude Code Provider: send (#62)', () => {
  it('resumes the session with the unmodified claude in its own folder, the reply on stdin, streaming its steps', async () => {
    setMode({ reply: 'All tests pass now.' });

    const { problem, updates } = await send(TERMINAL, 'Run the tests again');

    expect(problem).toBeNull();
    expect(calls()).toHaveLength(1);
    const [call] = calls();
    expect(call.args).toEqual(['-p', '--resume', TERMINAL, '--output-format', 'stream-json', '--verbose']);
    expect(call.cwd.toLowerCase()).toBe(project.toLowerCase());
    expect(call.stdin).toBe('Run the tests again');
    expect(updates.at(-1)).toEqual([
      { kind: 'agent', text: 'All tests ' },
      { kind: 'agent', text: 'pass now.' },
    ]);
    expect(updates[0]).toEqual([{ kind: 'agent', text: 'All tests ' }]);
  });

  it('never starts it through a shell, and hides its window', async () => {
    await send(TERMINAL, 'hi');

    expect(spawn).toHaveBeenCalledTimes(1);
    const [, , options] = vi.mocked(spawn).mock.calls[0];
    expect(options).toMatchObject({ shell: false, windowsHide: true });
  });

  /** This test process's own environment less any CLAUDE* variable (the agent running it may set some). */
  const withoutClaude = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^CLAUDE/i.test(name)));

  it("starts claude with the send's marker, which its hooks pass on, and none it inherited (#62)", async () => {
    await send(TERMINAL, 'hi', { env: { ...withoutClaude, CLAUDE_CONFIG_DIR: configDir, FAKE_CLAUDE_LOG: log(), TERMINAL_SESSIONS_REPLY: 'ffffffffffffffff' } }, '0123456789abcdef');
    await send(TERMINAL, 'hi', { env: { ...withoutClaude, CLAUDE_CONFIG_DIR: configDir, FAKE_CLAUDE_LOG: log(), TERMINAL_SESSIONS_REPLY: 'ffffffffffffffff' } });

    expect(calls().map(({ replyMarker }) => replyMarker)).toEqual(['0123456789abcdef', null]);
  });

  it('gives claude none of the variables a Claude Code host passes its children (session, messaging, child mark, entrypoint), only the user settings', async () => {
    await send(TERMINAL, 'hi', {
      env: { ...withoutClaude, CLAUDE_CONFIG_DIR: configDir, FAKE_CLAUDE_LOG: log(), CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'claude-desktop', CLAUDE_CODE_CHILD_SESSION: '1', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_SESSION_ID: 'host', CLAUDE_CODE_MESSAGING_TOKEN: 'secret', CLAUDE_PID: '42', CLAUDE_AGENT_SDK_VERSION: '1', CLAUDE_CODE_GIT_BASH_PATH: 'C:\\Git\\bin\\bash.exe' },
    });

    expect(calls()[0].claudeEnv.sort()).toEqual(['CLAUDE_CODE_GIT_BASH_PATH', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CONFIG_DIR']);
  });

  it.each([
    ['quotes', 'He said "don\'t" and `rm -rf` $HOME %PATH% \\" ^&|<>'],
    ['newlines', 'line one\nline two\r\n\n  indented\ttab'],
    ['a leading dash', '-p --dangerously-skip-permissions'],
    ['what looks like an option', '--resume x'],
    ['10k characters', `${'abcdefghij'.repeat(999)}0123456789`],
    ['any script', 'Привет, 世界, مرحبا, 🙂👍🏽'],
  ])('passes %s through unchanged, as the reply alone', async (_case, text) => {
    const { problem } = await send(TERMINAL, text);

    expect(problem).toBeNull();
    expect(calls()[0].stdin).toBe(text);
    expect(calls()[0].args).toEqual(['-p', '--resume', TERMINAL, '--output-format', 'stream-json', '--verbose']);
  });

  it('runs one send per session at a time: a second while the first runs is refused, and claude runs once', async () => {
    setMode({ reply: 'Slow answer', delayMs: 300 });
    const claude = provider();
    await claude.list();

    const first = claude.send(TERMINAL, 'one', () => {});
    const second = await claude.send(TERMINAL, 'two', () => {});

    expect(second).toBe('A reply to this session is still running');
    expect(await first).toBeNull();
    expect(calls().map((call) => call.stdin)).toEqual(['one']);
    expect(await claude.send(TERMINAL, 'three', () => {})).toBeNull(); // Free again once it ends.
  });

  it('the reply lands in the transcript, so the thread shows it once the run is over', async () => {
    setMode({ reply: 'Landed.' });
    const claude = provider();
    await claude.list();

    await claude.send(TERMINAL, 'Did it land?', () => {});

    expect((await claude.thread(TERMINAL)).items.slice(-2)).toEqual([
      { kind: 'you', text: 'Did it land?' },
      { kind: 'agent', text: 'Landed.' },
    ]);
  });
});

describe('Claude Code Provider: send refuses (#62)', () => {
  it.each([
    ['run in the desktop app', DESKTOP],
    ['it never listed', 'not-a-session'],
  ])('a session %s, without starting claude', async (_case, id) => {
    const { problem } = await send(id, 'hi');

    expect(problem).toBe('Replies from here go only to sessions run in a terminal');
    expect(spawn).not.toHaveBeenCalled();
  });

  it('an empty or blank reply, without starting claude', async () => {
    for (const text of ['', ' \n\t ']) expect((await send(TERMINAL, text)).problem).toBe('Nothing to send');
    expect(spawn).not.toHaveBeenCalled();
  });

  it("a session whose folder is gone, without starting claude", async () => {
    rmSync(project, { recursive: true });

    expect((await send(TERMINAL, 'hi')).problem).toBe('This session’s folder isn’t there any more');
    expect(spawn).not.toHaveBeenCalled();
  });

  it('a session whose id is no UUID, such as one that reads as an option, without starting claude', async () => {
    const dashed = join(configDir, 'projects', 'C--work-terminal-sessions', '-p.jsonl');
    writeFileSync(dashed, readFileSync(transcript(), 'utf8').replaceAll(TERMINAL, '-p'));

    expect((await send('-p', 'hi')).problem).toBe('Replies from here go only to sessions run in a terminal');
    expect(spawn).not.toHaveBeenCalled();
  });

  it('a large session the desktop app ran somewhere in its middle, beyond the ends the list reads, without starting claude', async () => {
    const lines = readFileSync(transcript(), 'utf8').trimEnd().split('\n');
    const desktop = lines[0].replace(/"entrypoint":"[^"]*"/, '"entrypoint":"claude-desktop"');
    const filler = Array.from({ length: 4000 }, () => lines[1]).join('\n');
    writeFileSync(transcript(), [lines[0], filler, desktop, filler, ...lines.slice(1)].join('\n') + '\n');
    expect(readFileSync(transcript()).length).toBeGreaterThan(600_000); // Past the 64 KB + 256 KB the list reads.

    expect((await send(TERMINAL, 'hi')).problem).toBe('Replies from here go only to sessions run in a terminal');
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('Claude Code Provider: send fails with a short note (#62)', () => {
  it('when claude is not installed', async () => {
    expect((await send(TERMINAL, 'hi', { claude: () => null })).problem).toBe('Claude Code isn’t installed here: no claude program found');
  });

  it('when the program found cannot be started', async () => {
    const { problem } = await send(TERMINAL, 'hi', { claude: () => ({ command: join(scratch, 'no-such-claude.exe'), args: [] }) });

    expect(problem).toBe('Claude Code isn’t installed here: no claude program found');
  });

  it.runIf(process.platform === 'win32')('when the claude found is a script, which Node never starts without a shell (an npm install)', async () => {
    const { problem } = await send(TERMINAL, 'hi', { claude: () => ({ command: join(FIXTURES, 'fake-claude', 'claude.cmd'), args: [] }) });

    expect(problem).toBe('Couldn’t start Claude Code');
    expect(calls()).toEqual([]);
  });

  it('when claude is not signed in', async () => {
    setMode({ mode: 'signed-out' });
    expect((await send(TERMINAL, 'hi')).problem).toBe('Claude Code isn’t signed in. Run claude in a terminal to sign in.');
  });

  it('when claude crashes midway', async () => {
    setMode({ mode: 'crash' });
    expect((await send(TERMINAL, 'hi')).problem).toBe('Claude Code stopped before it was done (exit code 3)');
  });

  it('when claude exits with an error: the first line it wrote to stderr says why', async () => {
    setMode({ mode: 'exit' });
    expect((await send(TERMINAL, 'hi')).problem).toBe('Error: something went wrong');

    setMode({ mode: 'exit', stderr: '' });
    expect((await send(TERMINAL, 'hi')).problem).toBe('Claude Code stopped before it was done (exit code 2)');
  });

  it('when claude gives an error it does not know: the first line of its stderr, at most 200 characters, else a short note', async () => {
    setMode({ mode: 'error' });
    expect((await send(TERMINAL, 'hi')).problem).toBe('Claude Code couldn’t finish');

    setMode({ mode: 'error', stderr: '\n  \r\n  Rate limited: try again in 5 minutes  \r\nat line 2\n' });
    expect((await send(TERMINAL, 'hi')).problem).toBe('Rate limited: try again in 5 minutes');

    setMode({ mode: 'exit', stderr: `${'x'.repeat(500)}\nsecond` });
    expect((await send(TERMINAL, 'hi')).problem).toBe(`${'x'.repeat(199)}…`);
  });

  it('when claude takes too long: it is stopped, and the session can be sent to again', async () => {
    // The timeout is a fake timer, run out only once claude has started: a slow start on a busy
    // machine can't make either send run out of time (it flaked with a real 500 ms one).
    const realTimeout = globalThis.setTimeout;
    setMode({ mode: 'hang' });
    const claude = provider({ timeoutMs: 30 * 60_000 });
    await claude.list();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const sent = claude.send(TERMINAL, 'hi', () => {});
      while (calls().length === 0) await new Promise((resolve) => realTimeout(resolve, 20));
      vi.advanceTimersByTime(30 * 60_000);
      expect(await sent).toBe('No answer in time, so Claude Code was stopped');

      setMode({ reply: 'Back.' });
      expect(await claude.send(TERMINAL, 'again', () => {})).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('when claude takes too long: what it started (a tool, a build) is stopped with it', async () => {
    const toolPidFile = join(configDir, 'tool.pid');
    const realTimeout = globalThis.setTimeout;
    setMode({ mode: 'hang', toolPidFile });
    const claude = provider({ timeoutMs: 30 * 60_000 });
    await claude.list();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const sent = claude.send(TERMINAL, 'hi', () => {});
      while (!existsSync(toolPidFile)) await new Promise((resolve) => realTimeout(resolve, 20));
      vi.advanceTimersByTime(30 * 60_000);
      expect(await sent).toBe('No answer in time, so Claude Code was stopped');
    } finally {
      vi.useRealTimers();
    }
    const tool = Number(readFileSync(toolPidFile, 'utf8'));
    const running = () => {
      try {
        process.kill(tool, 0);
        return true;
      } catch {
        return false;
      }
    };
    try {
      await expect.poll(running, { timeout: 3_000 }).toBe(false);
    } finally {
      if (running()) process.kill(tool);
    }
  });

  it('when the app stops it (quitting)', async () => {
    setMode({ mode: 'hang' });
    const quit = new AbortController();
    const claude = provider({ signal: quit.signal });
    await claude.list();

    const sent = claude.send(TERMINAL, 'hi', () => {});
    setTimeout(() => quit.abort(), 300);

    expect(await sent).toBe('Claude Code was stopped');
  });
});

describe('findClaude (#62)', () => {
  /** A folder holding `names`, each an empty file, executable off Windows. */
  function folder(...names: string[]) {
    const dir = mkdtempSync(join(scratch, 'bin-'));
    for (const name of names) {
      writeFileSync(join(dir, name), '');
      chmodSync(join(dir, name), 0o755);
    }
    return dir;
  }

  it('looks in the install folders after PATH: an app started from the Dock or Finder gets a PATH without them', () => {
    const name = process.platform === 'win32' ? 'claude.exe' : 'claude';
    const installed = folder(name);
    const onPath = folder(name);
    const launchd = process.platform === 'win32' ? 'C:\\Windows\\System32' : '/usr/bin:/bin:/usr/sbin:/sbin';

    expect(findClaude({ PATH: launchd }, process.platform, [installed])).toBe(join(installed, name));
    expect(findClaude({ PATH: onPath }, process.platform, [installed])).toBe(join(onPath, name)); // PATH first, as a shell.
    expect(findClaude({ PATH: launchd }, process.platform, ['relative/bin'])).toBeNull();
  });

  it("names Claude Code's install folders: its native installer's and its local install's, and Homebrew's and /usr/local's off Windows", () => {
    expect(installFolders('darwin', '/Users/me')).toEqual(['/Users/me/.local/bin', '/Users/me/.claude/local', '/opt/homebrew/bin', '/usr/local/bin']);
    expect(installFolders('linux', '/home/me')).toEqual(['/home/me/.local/bin', '/home/me/.claude/local', '/opt/homebrew/bin', '/usr/local/bin']);
    expect(installFolders('win32', 'C:\\Users\\me')).toEqual(['C:\\Users\\me\\.local\\bin', 'C:\\Users\\me\\.claude\\local']);
  });

  it('takes the first claude on PATH, as a shell would', () => {
    const empty = folder();
    const first = folder(process.platform === 'win32' ? 'claude.exe' : 'claude');
    const second = folder(process.platform === 'win32' ? 'claude.exe' : 'claude');

    expect(findClaude({ PATH: [empty, first, second].join(delimiter) }, process.platform)).toBe(join(first, process.platform === 'win32' ? 'claude.exe' : 'claude'));
    expect(findClaude({ PATH: empty }, process.platform)).toBeNull();
    expect(findClaude({}, process.platform)).toBeNull();
  });

  it('skips a relative PATH folder: claude starts in the session\'s project, so it could be the project\'s own', () => {
    const home = folder(process.platform === 'win32' ? 'claude.exe' : 'claude');
    const name = process.platform === 'win32' ? 'claude.exe' : 'claude';
    const before = process.cwd();
    process.chdir(home);
    try {
      expect(findClaude({ PATH: ['.', 'bin', home].join(delimiter) }, process.platform)).toBe(join(home, name));
      expect(findClaude({ PATH: '.' }, process.platform)).toBeNull();
    } finally {
      process.chdir(before);
    }
  });

  it.runIf(process.platform === 'win32')('on Windows, follows PATHEXT and stops at the first hit, even a script it cannot start without a shell', () => {
    const script = folder('claude.cmd');
    const exe = folder('claude.exe');

    // Never past a claude.cmd to a claude.exe further on: that one may be the real Claude Code.
    expect(findClaude({ Path: [script, exe].join(';'), PATHEXT: '.COM;.EXE;.BAT;.CMD' }, 'win32')).toBe(join(script, 'claude.cmd'));
    expect(findClaude({ Path: exe }, 'win32')).toBe(join(exe, 'claude.exe'));
  });

  it.runIf(process.platform !== 'win32')('off Windows, skips a claude that is not executable', () => {
    const plain = folder('claude');
    chmodSync(join(plain, 'claude'), 0o644);
    const exe = folder('claude');

    expect(findClaude({ PATH: [plain, exe].join(':') }, process.platform)).toBe(join(exe, 'claude'));
  });
});
