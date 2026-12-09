import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClaudeCodeProvider, type ClaudeCodeOptions } from './claude-code';
import type { ThreadItem } from './provider';

// Watched, never replaced: each test sees exactly how the runner started `claude`.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

// Starting a new Code session (#64), tested through the Provider interface on a copy of the fixture
// config folder and the fake `claude` (test/fixtures/fake-claude), started by node directly: no
// shell, no tokens.
const FIXTURES = join(import.meta.dirname, '..', '..', 'test', 'fixtures');
const FAKE = join(FIXTURES, 'fake-claude', 'fake-claude.cjs');
const ID = '6a4f0c2e-1b3d-4e5f-8a9b-0c1d2e3f4a5b';
/** A fixture session, already listed. */
const LISTED = '2b7d4e10-8c3f-4a5b-9d6e-7f8a9b0c1d22';

let configDir: string;
let scratch: string;
let folder: string;
const log = () => join(scratch, 'calls.jsonl');
const modeFile = () => join(scratch, 'mode.json');
/** Every call the fake took, oldest first. */
const calls = (): { args: string[]; cwd: string; stdin: string; replyMarker: string | null }[] =>
  existsSync(log()) ? readFileSync(log(), 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
const setMode = (mode: object) => writeFileSync(modeFile(), JSON.stringify(mode));
const START_ARGS = ['-p', '--session-id', ID, '--output-format', 'stream-json', '--verbose'];

beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), 'ts-start-config-'));
  cpSync(join(FIXTURES, 'claude-config'), configDir, { recursive: true });
  scratch = mkdtempSync(join(tmpdir(), 'ts-start-'));
  folder = join(scratch, 'my project');
  mkdirSync(folder);
});
afterEach(() => {
  rmSync(configDir, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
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

/** Starts session `id` in `cwd` with `text`, keeping every set of steps its answer streamed. */
async function start(text: string, { cwd = folder, id = ID, options = {}, marker }: { cwd?: string; id?: string; options?: Partial<ClaudeCodeOptions>; marker?: string } = {}) {
  const updates: ThreadItem[][] = [];
  const claude = provider(options);
  await claude.list();
  const problem = await claude.start(id, cwd, text, (items) => updates.push(items), marker);
  return { problem, updates, claude };
}

describe('Claude Code Provider: start (#64)', () => {
  it('runs one headless turn with the unmodified claude in the chosen folder: our id, the first message on stdin, streaming its steps', async () => {
    setMode({ reply: 'Hello there.' });

    const { problem, updates } = await start('Set up the project', { marker: '0123456789abcdef' });

    expect(problem).toBeNull();
    expect(calls()).toHaveLength(1);
    const [call] = calls();
    expect(call.args).toEqual(START_ARGS);
    expect(call.cwd.toLowerCase()).toBe(folder.toLowerCase());
    expect(call.stdin).toBe('Set up the project');
    expect(call.replyMarker).toBe('0123456789abcdef');
    expect(updates.at(-1)).toEqual([
      { kind: 'agent', text: 'Hello ' },
      { kind: 'agent', text: 'there.' },
    ]);
  });

  it('never starts it through a shell, and hides its window', async () => {
    await start('hi');

    expect(spawn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(spawn).mock.calls[0][2]).toMatchObject({ shell: false, windowsHide: true });
  });

  it('lists the session at once, as Working under the first line of its message, then from its transcript once the turn is over', async () => {
    setMode({ reply: 'Done it.', delayMs: 400 });
    const claude = provider();
    await claude.list();

    const run = claude.start(ID, folder, 'Write the README\nwith a usage section', () => {});
    const starting = (await claude.list()).find(({ id }) => id === ID);

    expect(starting).toMatchObject({ id: ID, provider: 'Claude Code', mark: 'CC', title: 'Write the README with a usage section', project: 'my project', replying: true, problem: null });
    expect(await run).toBeNull();
    const listed = (await claude.list()).find(({ id }) => id === ID);
    expect(listed).toMatchObject({ replying: false, canReply: true });
    expect((await claude.thread(ID)).items).toEqual([
      { kind: 'you', text: 'Write the README\nwith a usage section' },
      { kind: 'agent', text: 'Done' },
      { kind: 'agent', text: ' it.' },
    ]);
  });

  it('shows a session still starting as an empty thread, not a gone one', async () => {
    setMode({ mode: 'hang' });
    const quit = new AbortController();
    const claude = provider({ signal: quit.signal, env: { ...process.env, FAKE_CLAUDE_LOG: log(), FAKE_CLAUDE_MODE_FILE: modeFile() } });
    await claude.list();

    const run = claude.start(ID, folder, 'hi', () => {});

    expect(await claude.thread(ID)).toEqual({ items: [], earlier: false, problem: null });
    quit.abort();
    await run;
  });

  it('takes the list and the watch with it: a start that ends with no transcript leaves no row', async () => {
    setMode({ mode: 'hang' });
    const quit = new AbortController();
    // No config folder for the fake, so it writes no transcript.
    const claude = provider({ signal: quit.signal, env: { ...process.env, FAKE_CLAUDE_LOG: log(), FAKE_CLAUDE_MODE_FILE: modeFile() } });
    await claude.list();
    const changes = vi.fn();
    const stop = claude.watch(changes);
    await vi.waitFor(() => expect(changes).toHaveBeenCalledTimes(1));

    const run = claude.start(ID, folder, 'hi', () => {});
    await vi.waitFor(() => expect(changes).toHaveBeenCalledTimes(2), { timeout: 3_000 });
    expect((await claude.list()).some(({ id }) => id === ID)).toBe(true);
    quit.abort();
    await run;
    await vi.waitFor(() => expect(changes).toHaveBeenCalledTimes(3), { timeout: 3_000 });
    stop();

    expect((await claude.list()).some(({ id }) => id === ID)).toBe(false);
    expect(readdirSync(join(configDir, 'projects')).flatMap((name) => readdirSync(join(configDir, 'projects', name))).some((name) => name.startsWith(ID))).toBe(false);
  });

  it.each([
    ['spaces', 'my project'],
    ['unicode', 'Проект 世界 café'],
    ['a leading dash', '-p --resume'],
  ])('starts in a folder whose name has %s, never as an argument', async (_case, name) => {
    const odd = join(scratch, name);
    mkdirSync(odd, { recursive: true });

    expect((await start('hi', { cwd: odd })).problem).toBeNull();
    expect(calls()[0].cwd.toLowerCase()).toBe(odd.toLowerCase());
    expect(calls()[0].args).toEqual(START_ARGS);
  });

  it.each([
    ['quotes', 'He said "don\'t" and `rm -rf` $HOME %PATH% \\" ^&|<>'],
    ['newlines', 'line one\nline two\r\n\n  indented\ttab'],
    ['a leading dash', '-p --dangerously-skip-permissions'],
    ['10k characters', `${'abcdefghij'.repeat(999)}0123456789`],
  ])('passes a first message with %s through unchanged, as the message alone', async (_case, text) => {
    expect((await start(text)).problem).toBeNull();
    expect(calls()[0].stdin).toBe(text);
    expect(calls()[0].args).toEqual(START_ARGS);
  });
});

describe('Claude Code Provider: start refuses, without starting claude (#64)', () => {
  it('a blank first message', async () => {
    for (const text of ['', ' \n\t ']) expect((await start(text)).problem).toBe('Nothing to send');
    expect(spawn).not.toHaveBeenCalled();
  });

  it('a folder that is not there', async () => {
    rmSync(folder, { recursive: true });

    expect((await start('hi')).problem).toBe('This folder isn’t there any more');
    expect(spawn).not.toHaveBeenCalled();
  });

  it.each([
    ['no UUID', '-p'],
    ['the id of a session already listed', LISTED],
  ])('an id that is %s', async (_case, id) => {
    expect((await start('hi', { id })).problem).toBe('Couldn’t start Claude Code');
    expect(spawn).not.toHaveBeenCalled();
  });

  it('an id already starting', async () => {
    setMode({ reply: 'Slow', delayMs: 300 });
    const claude = provider();
    await claude.list();

    const first = claude.start(ID, folder, 'one', () => {});
    expect(await claude.start(ID, folder, 'two', () => {})).toBe('Couldn’t start Claude Code');
    expect(await first).toBeNull();
    expect(calls().map(({ stdin }) => stdin)).toEqual(['one']);
  });

  it('when claude is not installed, leaving no row', async () => {
    const { problem, claude } = await start('hi', { options: { claude: () => null } });

    expect(problem).toBe('Claude Code isn’t installed here: no claude program found');
    expect((await claude.list()).some(({ id }) => id === ID)).toBe(false);
  });
});

describe('Claude Code Provider: start fails with a short note (#64)', () => {
  it('when claude is not signed in, leaving no row', async () => {
    setMode({ mode: 'signed-out' });
    const { problem, claude } = await start('hi');

    expect(problem).toBe('Claude Code isn’t signed in. Run claude in a terminal to sign in.');
    expect((await claude.list()).some(({ id }) => id === ID)).toBe(false);
  });

  it('when claude crashes midway: the session it wrote stays listed', async () => {
    setMode({ mode: 'crash' });
    const { problem, claude } = await start('hi');

    expect(problem).toBe('Claude Code stopped before the reply was done (exit code 3)');
    expect((await claude.list()).find(({ id }) => id === ID)).toMatchObject({ title: 'hi', replying: true });
  });

  it('when the folder disappears before claude starts in it', async () => {
    const { problem } = await start('hi', {
      options: {
        claude: () => {
          rmSync(folder, { recursive: true }); // Gone between the check and the start.
          return { command: process.execPath, args: [FAKE] };
        },
      },
    });

    expect(problem).toBe('This folder isn’t there any more');
  });
});
