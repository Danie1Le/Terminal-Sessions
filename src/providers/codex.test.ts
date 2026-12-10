import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createZstdDecompress, zstdCompressSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { codexHome, createCodexProvider } from './codex';
import { providerContract } from './provider-contract';
import { createProviderSet } from './provider-set';
import { createClaudeCodeProvider } from './claude-code';

// The decompressor stays the real one, watched, so a test can count how often a file is decompressed.
vi.mock('node:zlib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:zlib')>();
  return { ...actual, createZstdDecompress: vi.fn(actual.createZstdDecompress) };
});

// The Codex Provider (#133), tested through the Provider interface on a copy of the synthetic
// fixture CODEX_HOME (research 0004's documented rollout schema), never the user's own.
const FIXTURE = join(import.meta.dirname, '..', '..', 'test', 'fixtures', 'codex-home');
/** The fixture's threads: a Done terminal one, a Working desktop one, a cold one, a sub-agent of A's. */
const A = '0193f2a0-7c1e-7a10-9b2c-3d4e5f601a01';
const B = '0193f2b4-1d2e-7f30-8a4b-5c6d7e8f9b02';
const C = '0193c8e1-5a6b-7c70-9d8e-0f1a2b3c4d03';
let home: string;
const day = (date: string) => join(home, 'sessions', ...date.split('-'));
const cold = () => join(day('2026-11-28'), `rollout-2026-11-28T16-05-44-${C}.jsonl`);
const working = () => join(day('2026-12-08'), `rollout-2026-12-08T10-40-15-${B}.jsonl`);

/** Compresses `file` in place to `file.zst`, as Codex does to a rollout untouched for 7 days. */
function compress(file: string) {
  writeFileSync(`${file}.zst`, zstdCompressSync(readFileSync(file)));
  rmSync(file);
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'ts-codex-home-'));
  cpSync(FIXTURE, home, { recursive: true });
  compress(cold());
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  vi.mocked(createZstdDecompress).mockClear();
});

describe('codexHome', () => {
  it('is ~/.codex by default', () => {
    expect(codexHome({}, join('/', 'home', 'dan'))).toBe(join('/', 'home', 'dan', '.codex'));
  });

  it('follows CODEX_HOME, as Codex does', () => {
    expect(codexHome({ CODEX_HOME: join('/', 'tmp', 'cx') }, join('/', 'home', 'dan'))).toBe(join('/', 'tmp', 'cx'));
  });
});

describe('Codex Provider: list', () => {
  it('lists each thread once as a Codex row, newest first, plain and compressed, without the sub-agent thread', async () => {
    const sessions = await createCodexProvider(home).list();

    expect(sessions.map(({ id }) => id)).toEqual([B, A, C]);
    for (const session of sessions) expect(session).toMatchObject({ provider: 'Codex', mark: 'CX', canReply: false, canAnswer: false, claudeApp: false, problem: null });
  });

  it('names a thread by its newest name in session_index.jsonl, with its folder, last activity and last reply', async () => {
    const a = (await createCodexProvider(home).list()).find(({ id }) => id === A);

    expect(a).toMatchObject({
      title: 'Invoice webhook retries',
      project: 'billing-api',
      lastActivity: Date.parse('2026-12-08T09:12:11.100Z'),
      replying: false,
      preview: 'Added three retries around sendInvoice. The tests pass.',
    });
  });

  it("names an unnamed thread by the user's first message, past the context Codex injects, and reads Working from a turn not ended", async () => {
    const b = (await createCodexProvider(home).list()).find(({ id }) => id === B);

    expect(b).toMatchObject({
      title: 'Why does the sync test flake on CI?',
      project: 'notes-app',
      replying: true,
      preview: 'The test reads the clock twice, so a slow runner crosses a second boundary.',
    });
  });

  it("reads a compressed thread, and counts an interrupted turn as over, with no reply and not Done: never an older turn's reply", async () => {
    const c = (await createCodexProvider(home).list()).find(({ id }) => id === C);

    expect(c).toMatchObject({
      title: 'Summarise the open TODOs in src/',
      project: 'terminal-sessions',
      lastActivity: Date.parse('2026-11-28T16:06:12.000Z'),
      replying: false,
      interrupted: true,
      preview: null,
    });
  });

  it('goes from Working to interrupted when the user stops the turn', async () => {
    const provider = createCodexProvider(home);
    expect((await provider.list()).find(({ id }) => id === B)).toMatchObject({ replying: true, interrupted: false });

    appendFileSync(working(), `${JSON.stringify({ timestamp: '2026-12-08T10:45:00.000Z', type: 'event_msg', payload: { type: 'turn_aborted', turn_id: 'turn-b2', reason: 'interrupted' } })}\n`);

    expect((await provider.list()).find(({ id }) => id === B)).toMatchObject({ replying: false, interrupted: true, preview: null });
  });

  it('lists nothing, without failing, when there is no Codex folder', async () => {
    expect(await createCodexProvider(join(home, 'missing')).list()).toEqual([]);
  });
});

/** One rollout line, `{timestamp, type, payload}`. */
const line = (type: string, payload: unknown, timestamp = '2026-12-09T08:00:00.000Z') => `${JSON.stringify({ timestamp, type, payload })}\n`;
const meta = (id: string, cwd = 'C:\\work\\x', extra: object = {}) => line('session_meta', { id, cwd, originator: 'codex_cli_rs', source: 'cli', ...extra });
const said = (role: string, words: string, timestamp?: string) =>
  line('response_item', { type: 'message', role, content: [{ type: role === 'assistant' ? 'output_text' : 'input_text', text: words }] }, timestamp);
const event = (payload: object, timestamp?: string) => line('event_msg', payload, timestamp);
/** A rollout of thread `id` in sessions/2026/12/09, named as Codex names them. */
const rollout = (id: string, suffix = '') => join(day('2026-12-09'), `rollout-2026-12-09T08-00-00-${id}${suffix}.jsonl`);
const E = '0193f300-0000-7000-8000-00000000000e';
const write = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const row = async (id: string) => (await createCodexProvider(home).list()).find((session) => session.id === id);

describe('Codex Provider: which rollout is a thread', () => {
  it('takes the plain file over its compressed copy: Codex reopened it', async () => {
    write(rollout(E), meta(E) + said('user', 'Plain and current'));
    writeFileSync(`${rollout(E)}.zst`, zstdCompressSync(meta(E) + said('user', 'Compressed and stale')));
    utimesSync(rollout(E), new Date('2026-12-01T08:00:00Z'), new Date('2026-12-01T08:00:00Z')); // Even when the copy looks newer.

    expect((await row(E))?.title).toBe('Plain and current');
  });

  it("takes the newest of a reverted thread's rollouts, as one row", async () => {
    write(rollout(E), meta(E) + said('user', 'Before the revert'));
    write(rollout(E, '_0193f301-0000-7000-8000-000000000001'), meta(E) + said('user', 'After the revert'));
    write(rollout(E, '_0193f301-0000-7000-8000-000000000002'), meta(E) + said('user', 'Reverted away'));
    utimesSync(rollout(E), new Date('2026-12-09T08:00:00Z'), new Date('2026-12-09T08:00:00Z'));
    utimesSync(rollout(E, '_0193f301-0000-7000-8000-000000000002'), new Date('2026-12-09T09:00:00Z'), new Date('2026-12-09T09:00:00Z'));

    const sessions = await createCodexProvider(home).list();

    expect(sessions.filter(({ id }) => id === E).map(({ title }) => title)).toEqual(['After the revert']);
  });

  it('skips an empty file, a folder named like a rollout, and files not named like one', async () => {
    write(rollout(E), '');
    mkdirSync(rollout('0193f300-0000-7000-8000-00000000000f'));
    write(join(day('2026-12-09'), 'notes.jsonl'), meta(E) + said('user', 'Not a rollout'));

    expect((await createCodexProvider(home).list()).map(({ id }) => id)).toEqual([B, A, C]);
  });
});

describe('Codex Provider: never reads outside its folder, nor follows a link', () => {
  let outside: string;
  beforeEach(() => {
    outside = mkdtempSync(join(tmpdir(), 'ts-codex-outside-'));
  });
  afterEach(() => rmSync(outside, { recursive: true, force: true }));
  /** A rollout of E outside CODEX_HOME, in `folder` under it. */
  const elsewhere = (folder = '') => {
    const file = join(outside, folder, `rollout-2026-12-09T08-00-00-${E}.jsonl`);
    write(file, meta(E) + said('user', 'Outside CODEX_HOME'));
    return file;
  };
  const ids = async () => (await createCodexProvider(home).list()).map(({ id }) => id);

  it('skips a linked folder (a junction on Windows) that points outside', async () => {
    elsewhere();
    symlinkSync(outside, day('2026-12-10'), 'junction');

    expect(await ids()).toEqual([B, A, C]);
    expect((await createCodexProvider(home).thread(E)).problem).toBe('This session’s file is gone');
  });

  it('finishes at once on linked folders that loop back, listing the rest', async () => {
    symlinkSync(join(home, 'sessions'), join(home, 'sessions', '2026', 'loop'), 'junction');
    symlinkSync(join(home, 'sessions'), day('2026-12-10'), 'junction');
    symlinkSync(join(home, 'sessions', '2026'), join(home, 'sessions', '2027'), 'junction');
    const started = performance.now();

    expect(await ids()).toEqual([B, A, C]);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('reads nothing when the sessions folder itself is a link to outside', async () => {
    elsewhere(join('sessions', '2026', '12', '09'));
    rmSync(join(home, 'sessions'), { recursive: true });
    symlinkSync(join(outside, 'sessions'), join(home, 'sessions'), 'junction');

    expect(await ids()).toEqual([]);
  });

  it('still reads a CODEX_HOME that is itself a link, as Codex would', async () => {
    const real = join(outside, 'codex');
    renameSync(home, real);
    symlinkSync(real, home, 'junction');

    expect(await ids()).toEqual([B, A, C]);
    rmSync(home);
    renameSync(real, home);
  });

  it('skips a linked rollout file pointing outside', async (context) => {
    const target = elsewhere();
    mkdirSync(day('2026-12-09'), { recursive: true });
    try {
      symlinkSync(target, rollout(E), 'file');
    } catch {
      context.skip(); // Windows lets only an administrator or developer mode link a file.
    }

    expect(await ids()).toEqual([B, A, C]);
  });

  it('only looks in the sessions/YYYY/MM/DD folders Codex writes', async () => {
    write(join(home, 'sessions', `rollout-2026-12-09T08-00-00-${E}.jsonl`), meta(E) + said('user', 'Too shallow'));
    write(join(day('2026-12-09'), 'deeper', `rollout-2026-12-09T08-00-00-${E}.jsonl`), meta(E) + said('user', 'Too deep'));

    expect(await ids()).toEqual([B, A, C]);
  });
});

describe('Codex Provider: rows from awkward files', () => {
  it('skips unknown lines, lines of an unknown shape and a half-written last line', async () => {
    write(rollout(E), meta(E) + line('world_state', { x: 1 }) + '[1,2]\n' + line('response_item', 'not an object') + said('user', 'Still read') + '{"timestamp":"2026-12-09T09');

    expect(await row(E)).toMatchObject({ title: 'Still read', project: 'x', problem: null, replying: false });
  });

  it('lists a file it cannot read, or with nothing readable in it, with a short note', async () => {
    mkdirSync(day('2026-12-09'), { recursive: true });
    writeFileSync(`${rollout(E)}.zst`, Buffer.from('not zstd'));
    const F = '0193f300-0000-7000-8000-00000000001f';
    write(rollout(F), 'garbage\nmore garbage\n');

    const sessions = await createCodexProvider(home).list();

    for (const id of [E, F]) expect(sessions.find((session) => session.id === id)).toMatchObject({ title: 'Untitled session', problem: 'Couldn’t read this session’s file', replying: null });
    expect(sessions).toHaveLength(5);
  });

  it('reads Working from the newest turn by its id: an older turn ending after it started leaves it going', async () => {
    write(rollout(E), meta(E) + said('user', 'Two turns') + event({ type: 'task_started', turn_id: 't1' }) + event({ type: 'turn_started', turn_id: 't2' }) + event({ type: 'task_complete', turn_id: 't1' }));
    expect((await row(E))?.replying).toBe(true);

    appendFileSync(rollout(E), event({ type: 'turn_complete', turn_id: 't2' }));
    expect((await row(E))?.replying).toBe(false);
  });

  it('names a rollout with no user message yet Untitled, and not Working', async () => {
    write(rollout(E), meta(E));

    expect(await row(E)).toMatchObject({ title: 'Untitled session', replying: false, preview: null });
  });

  it("reads a huge live file's ends only, list and Thread: its folder and first message from the start, Working from the end", async () => {
    const filler = line('response_item', { type: 'function_call_output', call_id: 'c', output: 'x'.repeat(10_000) }).repeat(2_800); // ~28 MB
    write(rollout(E), meta(E, 'C:\\work\\big-repo') + said('user', 'Port the parser') + event({ type: 'task_started', turn_id: 't1' }) + filler + event({ type: 'task_complete', turn_id: 't1', last_agent_message: 'Ported.' }) + event({ type: 'task_started', turn_id: 't2' }, '2026-12-09T09:30:00.000Z'));

    const started = performance.now();
    expect(await row(E)).toMatchObject({ title: 'Port the parser', project: 'big-repo', replying: true, preview: 'Ported.', lastActivity: Date.parse('2026-12-09T09:30:00.000Z') });
    expect(await createCodexProvider(home).thread(E)).toMatchObject({ earlier: true, problem: null });
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it("doesn't know whether a huge file's turn is going when its end holds no turn event", async () => {
    const filler = line('response_item', { type: 'function_call_output', call_id: 'c', output: 'x'.repeat(10_000) }).repeat(100); // ~1 MB
    write(rollout(E), meta(E) + said('user', 'Long turn') + event({ type: 'task_started', turn_id: 't1' }) + filler);

    expect((await row(E))?.replying).toBeNull();
  });

  it('reads a huge compressed file, keeping only its ends', async () => {
    const filler = line('response_item', { type: 'function_call_output', call_id: 'c', output: 'y'.repeat(10_000) }).repeat(2_000); // ~20 MB decompressed
    write(rollout(E), meta(E, '/srv/cold') + said('user', 'Old work') + filler + said('assistant', 'All done.') + event({ type: 'task_complete', turn_id: 't1', last_agent_message: 'All done.' }));
    compress(rollout(E));
    const provider = createCodexProvider(home);

    expect((await provider.list()).find(({ id }) => id === E)).toMatchObject({ title: 'Old work', project: 'cold', replying: false, preview: 'All done.' });
    const { items, earlier } = await provider.thread(E);
    expect(earlier).toBe(true);
    expect(items.at(-1)).toEqual({ kind: 'agent', text: 'All done.' });
  });

  it('reads a compressed file that only just outgrows the start it keeps, whole', async () => {
    // ~600 KB decompressed: more than the start kept, less than both ends, so nothing is dropped.
    const filler = line('response_item', { type: 'function_call_output', call_id: 'c', output: 'z'.repeat(10_000) }).repeat(60);
    write(rollout(E), meta(E) + said('user', 'Mid-sized') + filler + event({ type: 'task_complete', turn_id: 't1', last_agent_message: 'Fine.' }));
    compress(rollout(E));

    expect(await row(E)).toMatchObject({ title: 'Mid-sized', preview: 'Fine.', problem: null });
  });

  it('takes a new name from session_index.jsonl without reading the rollout again', async () => {
    const provider = createCodexProvider(home);
    expect((await provider.list()).find(({ id }) => id === B)?.title).toBe('Why does the sync test flake on CI?');

    appendFileSync(join(home, 'session_index.jsonl'), `${JSON.stringify({ id: B, thread_name: 'Flaky sync test', updated_at: '2026-12-09T08:00:00Z' })}\n`);

    expect((await provider.list()).find(({ id }) => id === B)?.title).toBe('Flaky sync test');
  });
});

describe('Codex Provider: thread', () => {
  it("reads the user's messages, the Agent's replies and each tool call as one line, past injected context, reasoning and echoed events", async () => {
    expect(await createCodexProvider(home).thread(A)).toEqual({
      items: [
        { kind: 'you', text: 'Add retries to the invoice webhook' },
        { kind: 'tool', tool: 'shell_command', target: 'rg -n "sendInvoice" src', change: null },
        { kind: 'tool', tool: 'apply_patch', target: 'src/webhook.ts', change: { added: 2, removed: 1 } },
        { kind: 'agent', text: 'Added three retries around sendInvoice. The tests pass.' },
      ],
      earlier: false,
      problem: null,
    });
  });

  it('names a shell call by its script and a web search by its query, mid-turn', async () => {
    const { items } = await createCodexProvider(home).thread(B);

    expect(items.slice(-3)).toEqual([
      { kind: 'you', text: 'Fix it with a fake clock' },
      { kind: 'tool', tool: 'shell', target: 'npm test -- sync', change: null },
      { kind: 'tool', tool: 'web_search', target: 'vitest fake timers Date.now', change: null },
    ]);
  });

  it('reads a compressed thread', async () => {
    const { items, problem } = await createCodexProvider(home).thread(C);

    expect(problem).toBeNull();
    expect(items).toEqual([
      { kind: 'you', text: 'Summarise the open TODOs in src/' },
      { kind: 'tool', tool: 'shell', target: 'Select-String -Path src\\*.ts -Pattern TODO', change: null },
      { kind: 'agent', text: 'There are two TODOs: one in src/a.ts and one in src/b.ts.' },
      { kind: 'you', text: 'Now fix them' },
    ]);
  });

  it('says so, instead of failing, for an id that names no thread, or a file it cannot read', async () => {
    const provider = createCodexProvider(home);
    expect(await provider.thread('never-listed-0')).toEqual({ items: [], earlier: false, problem: 'This session’s file is gone' });

    writeFileSync(`${cold()}.zst`, 'not zstd at all');
    expect(await provider.thread(C)).toEqual({ items: [], earlier: false, problem: 'Couldn’t read this session’s file' });
  });
});

/**
 * A zstd frame that decompresses to `bytes` of 'x' from 4 bytes per 128 KiB (RLE blocks, RFC 8878):
 * a "zstd bomb", made here rather than kept as a fixture.
 */
function zstdBomb(bytes: number): Buffer {
  const BLOCK = 128 * 1024;
  const blocks = Math.ceil(bytes / BLOCK);
  // Magic number, a frame header with no content size or checksum, and a 128 KiB window.
  const parts = [Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x38])];
  for (let i = 0; i < blocks; i++) {
    const header = (BLOCK << 3) | (1 << 1) | (i === blocks - 1 ? 1 : 0); // Block size, RLE, last block.
    parts.push(Buffer.from([header & 0xff, (header >> 8) & 0xff, (header >> 16) & 0xff, 0x78]));
  }
  return Buffer.concat(parts);
}

describe('Codex Provider: a compressed file that decompresses past the cap', () => {
  const TOO_LARGE = 'This session’s file is too large to read';

  it('stops decompressing past 64 MiB: its row and Thread say it is too large', async () => {
    mkdirSync(day('2026-12-09'), { recursive: true });
    writeFileSync(`${rollout(E)}.zst`, zstdBomb(1024 * 1024 * 1024)); // 32 KB on disk, 1 GiB decompressed.
    const provider = createCodexProvider(home);

    expect((await provider.list()).find(({ id }) => id === E)).toMatchObject({ title: 'Untitled session', problem: TOO_LARGE, replying: null });
    expect(await provider.thread(E)).toEqual({ items: [], earlier: false, problem: TOO_LARGE });
  });

  it('never decompresses it again until it changes', async () => {
    mkdirSync(day('2026-12-09'), { recursive: true });
    writeFileSync(`${rollout(E)}.zst`, zstdBomb(80 * 1024 * 1024));
    const provider = createCodexProvider(home);
    await provider.list();
    const once = vi.mocked(createZstdDecompress).mock.calls.length;

    await provider.list();
    await provider.thread(E);
    await provider.thread(E);
    expect(createZstdDecompress).toHaveBeenCalledTimes(once);

    utimesSync(`${rollout(E)}.zst`, new Date('2026-12-09T09:00:00Z'), new Date('2026-12-09T09:00:00Z'));
    await provider.thread(E);
    expect(createZstdDecompress).toHaveBeenCalledTimes(once + 1);
  });
});

describe('Codex Provider: cost of a list', () => {
  it('decompresses a compressed rollout once, until its size or modified time changes', async () => {
    const provider = createCodexProvider(home);
    await provider.list();
    await provider.list();
    expect(createZstdDecompress).toHaveBeenCalledTimes(1);

    utimesSync(`${cold()}.zst`, new Date('2026-12-01T08:00:00Z'), new Date('2026-12-01T08:00:00Z'));
    await provider.list();
    expect(createZstdDecompress).toHaveBeenCalledTimes(2);
  });
});

describe('Codex Provider: watch', () => {
  /** A running watch and how often it has told. */
  function watching() {
    let calls = 0;
    const provider = createCodexProvider(home);
    const stop = provider.watch(() => calls++);
    return { provider, stop, calls: () => calls };
  }

  it('tells soon after it starts, then on a new rollout and on new lines, with no restart', async () => {
    const { provider, stop, calls } = watching();
    await expect.poll(calls, { timeout: 15_000 }).toBe(1);

    write(rollout(E), meta(E) + said('user', 'A new thread'));
    await expect.poll(calls, { timeout: 15_000 }).toBe(2);
    expect((await provider.list()).map(({ title }) => title)).toContain('A new thread');

    appendFileSync(rollout(E), event({ type: 'task_started', turn_id: 't1' }));
    await expect.poll(calls, { timeout: 15_000 }).toBe(3);
    expect((await provider.list()).find(({ id }) => id === E)?.replying).toBe(true);
    stop();
  });

  it('tells when a thread is renamed, and once a missing sessions folder appears', async () => {
    rmSync(join(home, 'sessions'), { recursive: true });
    const { stop, calls } = watching();
    await expect.poll(calls, { timeout: 15_000 }).toBe(1);

    appendFileSync(join(home, 'session_index.jsonl'), `${JSON.stringify({ id: A, thread_name: 'Renamed' })}
`);
    await expect.poll(calls, { timeout: 15_000 }).toBe(2);

    write(rollout(E), meta(E));
    await expect.poll(calls, { timeout: 15_000 }).toBe(3);
    stop();
  });
});

describe('Codex Provider: read-only', () => {
  /** Every path under `dir` with its modified time and, for files, a hash of its bytes. */
  function snapshot(dir: string): Record<string, string> {
    const seen: Record<string, string> = {};
    for (const name of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
      const path = join(dir, name);
      const info = statSync(path);
      seen[name] = `${info.mtimeMs}:${info.isFile() ? createHash('sha256').update(readFileSync(path)).digest('hex') : 'dir'}`;
    }
    return seen;
  }

  it('never writes, renames, adds or deletes anything in its folder, and has no reply or start', async () => {
    const before = snapshot(home);
    const provider = createCodexProvider(home);
    const stop = provider.watch(() => {});

    await provider.list();
    for (const { id } of await provider.list()) await provider.thread(id);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    stop();

    expect(snapshot(home)).toEqual(before);
    expect(provider.send).toBeUndefined();
    expect(provider.start).toBeUndefined();
  });
});

/** A change the contract makes: one new thread, as Codex would write it. */
let added = 0;
const addThread = () => write(rollout(`0193f3ff-0000-7000-8000-${String(++added).padStart(12, '0')}`), meta('added') + said('user', 'Added'));

describe('Provider contract: Codex', () => {
  providerContract(() => ({ provider: createCodexProvider(home), change: addThread }));
});

describe('Provider contract: the Provider set with Claude Code and Codex (main)', () => {
  const claudeDir = () => join(home, 'claude-config');
  providerContract(() => {
    cpSync(join(FIXTURE, '..', 'claude-config'), claudeDir(), { recursive: true });
    return { provider: createProviderSet([createClaudeCodeProvider(claudeDir(), { claude: () => null }), createCodexProvider(home)]), change: addThread };
  });
});
