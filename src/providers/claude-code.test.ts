import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { claudeConfigDir, createClaudeCodeProvider } from './claude-code';

// `open` stays the real one, watched, so a test can see which files the reader opens or make one fail.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, open: vi.fn(actual.open) };
});

// The Claude Code Provider, tested through the Provider interface every later Provider implements
// (spec #54, Testing Decisions) on a copy of the fixture Claude config folder, never the user's own.
const FIXTURE = join(import.meta.dirname, '..', '..', 'test', 'fixtures', 'claude-config');
let configDir: string;
const projects = () => join(configDir, 'projects');

beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), 'ts-claude-config-'));
  cpSync(FIXTURE, configDir, { recursive: true });
});
afterEach(() => {
  rmSync(configDir, { recursive: true, force: true });
  vi.mocked(open).mockReset(); // Back to the real open, calls forgotten.
});

describe('claudeConfigDir', () => {
  it('is ~/.claude by default', () => {
    expect(claudeConfigDir({}, '/home/dan')).toMatch(/^[\\/]home[\\/]dan[\\/]\.claude$/);
  });

  it('follows CLAUDE_CONFIG_DIR, as Claude Code does', () => {
    expect(claudeConfigDir({ CLAUDE_CONFIG_DIR: '/tmp/cc' }, '/home/dan')).toBe('/tmp/cc');
  });
});

describe('Claude Code Provider: list', () => {
  it("lists each session's title, project, Provider and last activity, newest first", async () => {
    const sessions = await createClaudeCodeProvider(configDir).list();

    expect(sessions).toEqual([
      {
        id: '2b7d4e10-8c3f-4a5b-9d6e-7f8a9b0c1d22',
        provider: 'Claude Code',
        mark: 'CC',
        // The user's rename wins over the AI title, wherever each sits in the file.
        title: 'Review the spike #2 write-up',
        project: 'terminal-sessions',
        lastActivity: Date.parse('2026-12-03T14:30:00.000Z'),
        replying: false,
        preview: 'Checked 14 claims against the two logs. Two needed a fix.',
        problem: null,
        canReply: true,
        canAnswer: true,
        claudeApp: true,
        appReply: false,
        interrupted: false,
      },
      {
        id: '1f0c6a52-3a6e-4c7e-9b1e-5d2a4f0e8a11',
        provider: 'Claude Code',
        mark: 'CC',
        title: 'Move the contact form to its own route',
        project: 'portfolio-site',
        lastActivity: Date.parse('2026-12-01T09:04:00.000Z'),
        replying: false,
        preview: 'The contact form now lives at /contact with its own validation. All 38 tests pass.',
        problem: null,
        canReply: false,
        canAnswer: false,
        claudeApp: true,
        appReply: false,
        interrupted: false,
      },
      {
        // No title yet: the first thing the user typed, past meta and slash-command lines, on one
        // line. Unknown entry types, a stray list and the half-written last line are skipped.
        id: '3c9e5f21-9d4a-4b6c-8e7f-0a1b2c3d4e33',
        provider: 'Claude Code',
        mark: 'CC',
        title: 'Sync the PowerShell profile across machines',
        project: 'dotfiles',
        lastActivity: Date.parse('2026-11-28T20:05:00.000Z'),
        replying: false,
        preview: 'Done: the profile now loads from the repo on both machines.',
        problem: null,
        canReply: true,
        canAnswer: true,
        claudeApp: true,
        appReply: false,
        interrupted: false,
      },
    ]);
  });

  it('marks the session the Claude app last ran as replied to through the app, once main can type into it', async () => {
    const byId = (sessions: { id: string; appReply: boolean }[]) => Object.fromEntries(sessions.map((s) => [s.id, s.appReply]));
    expect(byId(await createClaudeCodeProvider(configDir, { typesIntoApp: true }).list())).toEqual({
      '2b7d4e10-8c3f-4a5b-9d6e-7f8a9b0c1d22': false,
      '1f0c6a52-3a6e-4c7e-9b1e-5d2a4f0e8a11': true, // Run in the desktop app.
      '3c9e5f21-9d4a-4b6c-8e7f-0a1b2c3d4e33': false,
    });
    // Where main can't type into the app (not Windows), no session is.
    expect(Object.values(byId(await createClaudeCodeProvider(configDir).list()))).not.toContain(true);
  });

  it('reads only the ends of a huge file: the first prompt from the start, the newest title, folder and activity from the end', async () => {
    const entry = (fields: object) => `${JSON.stringify({ sessionId: 'huge', ...fields })}\n`;
    const filler = entry({ type: 'api-request-blob', message: { content: 'x'.repeat(10_000) } }).repeat(3_000); // ~30 MB
    writeFileSync(
      join(projects(), 'C--work-portfolio-site', 'huge.jsonl'),
      entry({ type: 'user', message: { role: 'user', content: 'Profile the build' }, cwd: 'C:\\old\\place', timestamp: '2026-12-04T08:00:00Z' }) +
        filler +
        entry({ type: 'assistant', message: { role: 'assistant', content: [] }, cwd: 'C:\\work\\build-tools', timestamp: '2026-12-05T10:00:00Z' }),
    );

    const huge = (await createClaudeCodeProvider(configDir).list()).find((s) => s.id === 'huge');

    expect(huge).toMatchObject({ title: 'Profile the build', project: 'build-tools', lastActivity: Date.parse('2026-12-05T10:00:00Z'), problem: null });
  });

  it("takes last activity from the file's modified time when its last line is bigger than the end it reads", async () => {
    const file = join(projects(), 'C--work-portfolio-site', 'big-result.jsonl');
    const entry = (fields: object) => `${JSON.stringify({ sessionId: 'big-result', ...fields })}\n`;
    writeFileSync(
      file,
      entry({ type: 'user', message: { role: 'user', content: 'Read the logs' }, timestamp: '2026-11-01T08:00:00Z' }) +
        // A huge tool result: its timestamp lies before the 256 KiB the reader takes from the end.
        entry({ type: 'user', timestamp: '2026-12-06T12:00:00Z', toolUseResult: 'x'.repeat(400_000) }),
    );
    const modified = new Date('2026-12-06T12:00:05Z');
    utimesSync(file, modified, modified);

    const big = (await createClaudeCodeProvider(configDir).list()).find((s) => s.id === 'big-result');

    // Not the old head's 1 Nov: the 48-hour rule (#57) needs the newest time.
    expect(big).toMatchObject({ title: 'Read the logs', lastActivity: modified.getTime(), problem: null });
  });

  it('lists a file it cannot read, or with nothing readable in it, with a short note, and the rest as usual', async () => {
    // A file its owner can't read: open fails, as it does for a file without read permission.
    const unreadable = join(projects(), 'C--work-portfolio-site', 'unreadable.jsonl');
    writeFileSync(unreadable, '{}\n');
    const realOpen = vi.mocked(open).getMockImplementation()!;
    vi.mocked(open).mockImplementation(async (path, ...rest) => {
      if (path === unreadable) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      return realOpen(path, ...rest);
    });
    writeFileSync(join(projects(), 'C--work-portfolio-site', 'garbage.jsonl'), '\u0000\u0001 not json\n{"type": "user", "message"');

    const sessions = await createClaudeCodeProvider(configDir).list();

    for (const id of ['unreadable', 'garbage']) {
      expect(sessions.find((s) => s.id === id)).toMatchObject({ title: 'Untitled session', project: null, replying: null, preview: null, problem: 'Couldn’t read this session’s file' });
    }
    expect(sessions.filter((s) => s.problem === null)).toHaveLength(3);
  });

  it('never opens anything but a regular file: a folder (or, off Windows, a FIFO) named *.jsonl is skipped', async () => {
    // Opening a FIFO blocks until a writer comes, and every later list would wait behind it. A FIFO
    // can't be made on Windows, so a folder by a transcript's name stands in for every entry stat
    // says isn't a regular file.
    const folder = join(projects(), 'C--work-portfolio-site', 'not-a-file.jsonl');
    mkdirSync(folder);

    const sessions = await createClaudeCodeProvider(configDir).list();

    expect(sessions.map((s) => s.id)).not.toContain('not-a-file');
    expect(sessions).toHaveLength(3);
    expect(vi.mocked(open).mock.calls.map(([path]) => path)).not.toContain(folder);
  });

  it('skips a just-created empty file and subagent transcripts, and lists nothing without a projects folder', async () => {
    writeFileSync(join(projects(), 'C--work-portfolio-site', 'empty.jsonl'), '');

    expect((await createClaudeCodeProvider(configDir).list()).map((s) => s.id)).not.toContain('empty');
    rmSync(projects(), { recursive: true });
    expect(await createClaudeCodeProvider(configDir).list()).toEqual([]);
    expect(await createClaudeCodeProvider(join(configDir, 'missing')).list()).toEqual([]);
  });

  it('cuts a long title to one line of at most 200 characters', async () => {
    writeFileSync(join(projects(), 'C--work-portfolio-site', 'long.jsonl'), `${JSON.stringify({ type: 'custom-title', customTitle: `a\n${'b'.repeat(300)}` })}\n`);

    const long = (await createClaudeCodeProvider(configDir).list()).find((s) => s.id === 'long')!;

    expect(long.title).toBe(`a ${'b'.repeat(197)}…`);
    expect(long.title).toHaveLength(200);
  });

  /** The title of a session holding just the user prompts `prompts` (each a message's content), in order. */
  async function titleOf(...prompts: unknown[]) {
    const lines = prompts.map((content) => JSON.stringify({ type: 'user', message: { role: 'user', content } }));
    writeFileSync(join(projects(), 'C--work-portfolio-site', 'prompts.jsonl'), `${lines.join('\n')}\n`);
    return (await createClaudeCodeProvider(configDir).list()).find((s) => s.id === 'prompts')!.title;
  }

  it('takes a prompt that looks like markup as the title, as text', async () => {
    expect(await titleOf('<img src=x> <b>bold?</b> & ampersands')).toBe('<img src=x> <b>bold?</b> & ampersands');
    expect(await titleOf('  <div> layout broken')).toBe('<div> layout broken');
  });

  it.each(['command-name', 'command-message', 'command-args', 'local-command-stdout', 'local-command-stderr', 'local-command-caveat', 'system-reminder', 'task-notification'])(
    "skips Claude Code's own <%s> lines when finding the first prompt",
    async (tag) => {
      expect(await titleOf(`<${tag}>/clear</${tag}>`, 'Fix the flaky test')).toBe('Fix the flaky test');
    },
  );

  const reminder = { type: 'text', text: '<system-reminder>Context the user never typed</system-reminder>' };

  it("finds the prompt in a message sent as a list of parts, past Claude Code's own wrapper parts", async () => {
    expect(await titleOf([reminder, { type: 'text', text: 'Fix the login bug' }], 'second prompt')).toBe('Fix the login bug');
    expect(await titleOf([{ type: 'image', source: {} }, reminder, { type: 'text', text: '  ' }, { type: 'text', text: 'Why is this red?' }])).toBe(
      'Why is this red?',
    );
  });

  it('passes over a message of parts with no prompt in it: images only, or only wrappers', async () => {
    const command = { type: 'text', text: '<command-name>/clear</command-name>' };
    expect(await titleOf([{ type: 'image', source: {} }], [reminder, command], 'The real one')).toBe('The real one');
  });
});

describe('Claude Code Provider: Status from the file (#60)', () => {
  const prompt = { type: 'user', message: { role: 'user', content: 'Run the tests' } };
  const toolCall = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }], stop_reason: 'tool_use' } };
  const toolResult = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } };
  const reply = (text: string, stop_reason: string | null = 'end_turn') => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason } });

  /** What the list says of a session holding `entries`, one per line. */
  async function sessionOf(...entries: object[]) {
    writeFileSync(join(projects(), 'C--work-portfolio-site', 'turn.jsonl'), entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''));
    return (await createClaudeCodeProvider(configDir).list()).find((s) => s.id === 'turn')!;
  }

  it.each([
    ['a prompt waiting for its reply', [prompt]],
    ['a tool call, running or waiting on an Approval', [prompt, toolCall]],
    ['a tool result the Agent has yet to answer', [prompt, toolCall, toolResult]],
    ['a reply that goes on to call a tool', [prompt, reply('Running them now.', 'tool_use')]],
    ['a new prompt after an ended turn', [prompt, reply('Done.'), prompt]],
  ])('reads a session as replying while its newest turn has no reply ending it: %s', async (_case, entries) => {
    expect(await sessionOf(...entries)).toMatchObject({ replying: true });
  });

  it.each([
    ['a reply that ends the turn', [prompt, toolCall, toolResult, reply('All tests pass.')]],
    ['a reply cut by a stop sequence', [prompt, reply('Stopped.', 'stop_sequence')]],
    ['a reply with no stop reason recorded', [prompt, reply('Old format.', null)]],
    ['the user stopping the Agent', [prompt, toolCall, { type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } }]],
    ['no turn at all', [{ type: 'custom-title', customTitle: 'Named only' }]],
  ])('reads a session as not replying after %s', async (_case, entries) => {
    expect(await sessionOf(...entries)).toMatchObject({ replying: false });
  });

  it("looks past entries that aren't part of a turn: hook summaries, titles, meta and slash-command lines, a subagent's lines, unknown types", async () => {
    const ended = await sessionOf(
      prompt,
      reply('All tests pass.'),
      { type: 'system', subtype: 'stop_hook_summary' },
      { type: 'last-prompt', lastPrompt: 'Run the tests' },
      { type: 'user', isMeta: true, message: { role: 'user', content: 'Caveat: local commands below.' } },
      { type: 'user', message: { role: 'user', content: '<command-name>/model</command-name>' } },
      { type: 'user', isSidechain: true, message: { role: 'user', content: 'A subagent prompt' } },
      { type: 'some-future-entry', message: { content: 'x' } },
    );

    expect(ended).toMatchObject({ replying: false, preview: 'All tests pass.' });
  });

  it('previews the newest reply, on one line, while a newer turn is still going', async () => {
    const session = await sessionOf(prompt, reply('## Result\n\nAll 38 tests pass.\nOne warning is left.'), prompt, toolCall);

    expect(session).toMatchObject({ replying: true, preview: 'Result All 38 tests pass. One warning is left.' });
  });

  it("has no preview before the Agent's first reply, nor from a subagent's", async () => {
    expect(await sessionOf(prompt, { ...reply('From a subagent.'), isSidechain: true })).toMatchObject({ preview: null });
  });

  it('cuts a long reply to a 240-character preview', async () => {
    expect((await sessionOf(prompt, reply('word '.repeat(200)))).preview).toHaveLength(240);
  });

  it('never splits an emoji at the 240-character cut', async () => {
    const preview = (await sessionOf(prompt, reply(`${'a'.repeat(238)}😀${'b'.repeat(10)}`))).preview!;

    expect(/[\ud800-\udbff](?![\udc00-\udfff])/.test(preview)).toBe(false); // no lone high surrogate
    expect(preview).toBe(`${'a'.repeat(238)}…`);
  });

  it('reads Status from the end of a huge file', async () => {
    const filler = { type: 'api-request-blob', message: { content: 'x'.repeat(10_000) } };
    expect(await sessionOf(prompt, reply('Old reply.'), ...Array(500).fill(filler), prompt, toolCall)).toMatchObject({ replying: true, preview: 'Old reply.' });
  });
});

describe('Claude Code Provider: Status with a newest line over the read cap (#60)', () => {
  const entry = (fields: object) => `${JSON.stringify(fields)}
`;
  const prompt = entry({ type: 'user', message: { role: 'user', content: 'Read the logs' } });
  const toolCall = entry({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: {} }], stop_reason: 'tool_use' } });
  const bigResult = (bytes: number) => entry({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x'.repeat(bytes) }] } });
  const sessionOf = async (...parts: string[]) => {
    writeFileSync(join(projects(), 'C--work-portfolio-site', 'cut.jsonl'), parts.join(''));
    return (await createClaudeCodeProvider(configDir).list()).find((s) => s.id === 'cut')!;
  };

  it("doesn't know whether a session is replying when its newest line is bigger than the end the reader takes", async () => {
    // A 300 KiB tool result (a screenshot, a big Read) fills the whole 256 KiB tail window, mid-turn.
    expect(await sessionOf(prompt, entry({ type: 'api-request-blob', pad: 'p'.repeat(70_000) }), toolCall, bigResult(300 * 1024))).toMatchObject({ replying: null });
  });

  it('still reads the newest turn when its newest line fits in the end the reader takes', async () => {
    expect(await sessionOf(prompt, entry({ type: 'api-request-blob', pad: 'p'.repeat(70_000) }), toolCall, bigResult(100 * 1024))).toMatchObject({ replying: true });
  });
});

describe('Claude Code Provider: which sessions it can reply to (#62)', () => {
  /** What the list says of a session whose lines carry these `entrypoint`s (undefined: none), in order. */
  async function sessionWith(...entrypoints: (string | undefined)[]) {
    const lines = entrypoints.map((entrypoint, i) => ({ type: 'user', message: { role: 'user', content: `Prompt ${i}` }, cwd: 'C:\\work\\x', ...(entrypoint && { entrypoint }) }));
    writeFileSync(join(projects(), 'C--work-portfolio-site', 'host.jsonl'), lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
    return (await createClaudeCodeProvider(configDir).list()).find((s) => s.id === 'host')!;
  }

  it.each([
    ['an interactive terminal', ['cli']],
    ['claude -p', ['sdk-cli']],
    ['a terminal, then claude -p (a reply sent before)', ['cli', 'sdk-cli', 'sdk-cli']],
    ['a terminal, past lines that say nothing (titles, older versions)', ['cli', undefined]],
  ])('can reply to a session run in %s, and answer its Approvals', async (_case, entrypoints) => {
    expect(await sessionWith(...entrypoints)).toMatchObject({ canReply: true, canAnswer: true });
  });

  it.each([
    ['the Claude desktop app', ['claude-desktop']],
    ['the desktop app, then a terminal', ['claude-desktop', 'cli']],
    ['a terminal, then the desktop app', ['cli', 'claude-desktop-3p']],
    ['VS Code', ['claude-vscode']],
    ['an app on the Agent SDK', ['sdk-ts']],
    ['something that says nothing', [undefined, undefined]],
  ])('cannot reply to a session run in %s, nor answer its Approvals: only the terminal is known safe', async (_case, entrypoints) => {
    expect(await sessionWith(...entrypoints)).toMatchObject({ canReply: false, canAnswer: false });
  });

  it('cannot reply to a session whose file it cannot read', async () => {
    writeFileSync(join(projects(), 'C--work-portfolio-site', 'host.jsonl'), 'not json\n');
    expect((await createClaudeCodeProvider(configDir).list()).find((s) => s.id === 'host')).toMatchObject({ canReply: false, canAnswer: false, claudeApp: true, problem: expect.any(String) });
  });

  it('cannot reply to a session whose file names no folder to run in, but can answer its Approvals (the terminal holds the folder)', async () => {
    writeFileSync(join(projects(), 'C--work-portfolio-site', 'host.jsonl'), `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'Hi' }, entrypoint: 'cli' })}\n`);
    expect((await createClaudeCodeProvider(configDir).list()).find((s) => s.id === 'host')).toMatchObject({ canReply: false, canAnswer: true });
  });
});

describe('Claude Code Provider: thread', () => {
  const TERMINAL_SESSIONS = '2b7d4e10-8c3f-4a5b-9d6e-7f8a9b0c1d22';
  const DOTFILES = '3c9e5f21-9d4a-4b6c-8e7f-0a1b2c3d4e33';
  /** Writes session `id` into a project folder, one entry per line, and reads its thread. */
  async function threadOf(id: string, entries: object[]) {
    writeFileSync(join(projects(), 'C--work-portfolio-site', `${id}.jsonl`), entries.map((e) => `${JSON.stringify(e)}\n`).join(''));
    return createClaudeCodeProvider(configDir).thread(id);
  }
  const user = (content: unknown, extra: object = {}) => ({ type: 'user', message: { role: 'user', content }, ...extra });
  const assistant = (...content: object[]) => ({ type: 'assistant', message: { role: 'assistant', content } });
  const toolUse = (name: string, input: object) => assistant({ type: 'tool_use', id: 'toolu_x', name, input });

  it("reads the user's messages, the Agent's replies and each tool step as one line, oldest first", async () => {
    const thread = await createClaudeCodeProvider(configDir).thread(TERMINAL_SESSIONS);

    // Titles, thinking and tool results are not part of the thread.
    expect(thread).toEqual({
      items: [
        { kind: 'you', text: 'Read docs/research/0002-status-sources.md and check every claim against the logs.' },
        { kind: 'tool', tool: 'Read', target: 'docs/research/0002-status-sources.md', change: null },
        // Two of the edit's three lines changed: the unchanged heading doesn't count.
        { kind: 'tool', tool: 'Edit', target: 'docs/research/0002-status-sources.md', change: { added: 2, removed: 2 } },
        { kind: 'tool', tool: 'Bash', target: 'npm run test:smoke', change: null },
        { kind: 'agent', text: 'Checked 14 claims against the two logs. Two needed a fix.' },
      ],
      earlier: false,
      problem: null,
    });
  });

  it("skips Claude Code's own lines, unknown entry types, a stray list and the half-written last line", async () => {
    const thread = await createClaudeCodeProvider(configDir).thread(DOTFILES);

    expect(thread).toEqual({
      items: [
        { kind: 'you', text: 'Sync the PowerShell profile\n   across   machines' },
        { kind: 'agent', text: 'Done: the profile now loads from the repo on both machines.' },
      ],
      earlier: false,
      problem: null,
    });
  });

  it('keeps every text part the user typed, past reminders, images, task notices, summaries and subagent lines', async () => {
    const reminder = { type: 'text', text: '<system-reminder>Context the user never typed</system-reminder>' };
    const thread = await threadOf('parts', [
      user([reminder, { type: 'text', text: 'Fix the login bug' }, { type: 'image', source: {} }, { type: 'text', text: 'Here is why' }]),
      user('<task-notification><task-id>b1</task-id><status>completed</status></task-notification>'),
      user('This session is being continued from a previous conversation…', { isCompactSummary: true, isVisibleInTranscriptOnly: true }),
      user('A subagent prompt', { isSidechain: true }),
      { ...assistant({ type: 'text', text: 'A subagent reply' }), isSidechain: true },
      user([{ type: 'tool_result', tool_use_id: 'toolu_x', content: 'output' }]),
      assistant({ type: 'text', text: '  ' }),
    ]);

    expect(thread.items).toEqual([{ kind: 'you', text: 'Fix the login bug\n\nHere is why' }]);
  });

  it('keeps text that looks like markup as text', async () => {
    const markup = '<img src=x onerror="alert(1)"> **bold** <script>x()</script>';
    const thread = await threadOf('markup', [user(markup), assistant({ type: 'text', text: markup })]);

    expect(thread.items).toEqual([
      { kind: 'you', text: markup },
      { kind: 'agent', text: markup },
    ]);
  });

  it("names each tool step's target: a file, the first line of a command, a pattern, a link, a task", async () => {
    const thread = await threadOf('tools', [
      toolUse('Write', { file_path: 'src/new.ts', content: 'a\nb\nc\n' }),
      toolUse('MultiEdit', { file_path: 'src/x.ts', edits: [{ old_string: 'a', new_string: 'b\nc' }, { old_string: 'd\ne', new_string: '' }] }),
      toolUse('Edit', { file_path: 'src/same.ts', old_string: 'same', new_string: 'same' }),
      toolUse('Bash', { command: 'git add .\ngit commit -m "x"', description: 'Commit' }),
      toolUse('Grep', { pattern: 'TODO', path: 'src' }),
      toolUse('WebFetch', { url: 'https://example.com/a', prompt: 'Summarize' }),
      toolUse('Agent', { description: 'Find the tests', prompt: 'Look everywhere' }),
      toolUse('mcp__server__do_thing', { items: [1] }),
      toolUse('Bash', { command: 'x'.repeat(300) }),
      assistant({ type: 'tool_use', id: 'toolu_y', name: 'Odd\n name', input: 'not an object' }),
    ]);

    expect(thread.items).toEqual([
      { kind: 'tool', tool: 'Write', target: 'src/new.ts', change: { added: 3, removed: 0 } },
      { kind: 'tool', tool: 'MultiEdit', target: 'src/x.ts', change: { added: 2, removed: 3 } },
      { kind: 'tool', tool: 'Edit', target: 'src/same.ts', change: { added: 0, removed: 0 } },
      { kind: 'tool', tool: 'Bash', target: 'git add .', change: null },
      { kind: 'tool', tool: 'Grep', target: 'TODO', change: null },
      { kind: 'tool', tool: 'WebFetch', target: 'https://example.com/a', change: null },
      { kind: 'tool', tool: 'Agent', target: 'Find the tests', change: null },
      { kind: 'tool', tool: 'mcp__server__do_thing', target: '', change: null },
      { kind: 'tool', tool: 'Bash', target: `${'x'.repeat(199)}…`, change: null },
      { kind: 'tool', tool: 'Odd name', target: '', change: null },
    ]);
  });

  it('keeps only the newest 200 steps of a long thread, and says older ones were left out', async () => {
    const replies = Array.from({ length: 250 }, (_, i) => assistant({ type: 'text', text: `Reply ${i}` }));

    const thread = await threadOf('long', replies);

    expect(thread.items).toHaveLength(200);
    expect(thread.items[0]).toEqual({ kind: 'agent', text: 'Reply 50' });
    expect(thread.items.at(-1)).toEqual({ kind: 'agent', text: 'Reply 249' });
    expect(thread.earlier).toBe(true);
  });

  it('reads only the end of a huge file, and cuts a huge message', async () => {
    const filler = { type: 'api-request-blob', message: { content: 'x'.repeat(10_000) } };
    const thread = await threadOf('huge-thread', [
      user('The first prompt, long ago'),
      ...Array.from({ length: 1_000 }, () => filler), // ~10 MB
      user('The newest prompt'),
      assistant({ type: 'text', text: `${'y'.repeat(20_000)}` }),
    ]);

    expect(thread.items).toEqual([
      { kind: 'you', text: 'The newest prompt' },
      { kind: 'agent', text: `${'y'.repeat(9_999)}…` },
    ]);
    expect(thread.earlier).toBe(true);
  });

  it('says so when the newest step alone is bigger than the end it reads, rather than calling the file unreadable', async () => {
    const thread = await threadOf('huge-step', [user('Paste this screenshot'), user([{ type: 'tool_result', tool_use_id: 't', content: 'x'.repeat(5 * 1024 * 1024) }])]);

    expect(thread).toEqual({ items: [], earlier: false, problem: 'The newest step is too big to show here' });
  });

  describe('the end it reads (4 MiB)', () => {
    const LIMIT = 4 * 1024 * 1024;
    const TOO_BIG = { items: [], earlier: false, problem: 'The newest step is too big to show here' };
    const UNREADABLE = { items: [], earlier: false, problem: 'Couldn’t read this session’s file' };
    const encode = (e: object) => JSON.stringify(e);
    /** A user line that is `bytes` long with its newline. */
    const lineOf = (bytes: number) => {
      const bare = encode({ type: 'user', message: { role: 'user', content: '' } }).length + 1;
      return `${encode({ type: 'user', message: { role: 'user', content: 'z'.repeat(bytes - bare) } })}
`;
    };
    const threadOfRaw = (id: string, content: string) => {
      writeFileSync(join(projects(), 'C--work-portfolio-site', `${id}.jsonl`), content);
      return createClaudeCodeProvider(configDir).thread(id);
    };

    it('shows a newest line of exactly 4 MiB: it fits the end it reads', async () => {
      const thread = await threadOfRaw('exact', `${encode(user('Older prompt'))}
${lineOf(LIMIT)}`);

      expect(thread.problem).toBeNull();
      expect(thread.items).toHaveLength(1);
      expect(thread.earlier).toBe(true);
    });

    it('calls a newest line one byte over 4 MiB too big', async () => {
      expect(await threadOfRaw('over', `${encode(user('Older prompt'))}
${lineOf(LIMIT + 1)}`)).toEqual(TOO_BIG);
    });

    it('calls a 4 MiB end with no line break in it too big', async () => {
      expect(await threadOfRaw('one-line', 'x'.repeat(LIMIT + 10))).toEqual(TOO_BIG);
    });

    it('says a big file of non-JSON lines could not be read, as its row does', async () => {
      expect(await threadOfRaw('big-garbage', 'not json at all\n'.repeat(Math.ceil((5 * 1024 * 1024) / 16)))).toEqual(UNREADABLE);
    });

    it('says a big file cut short between the listing and the read could not be read', async () => {
      writeFileSync(join(projects(), 'C--work-portfolio-site', 'cut-short.jsonl'), `${'x'.repeat(LIMIT + 10)}
`);
      vi.mocked(open).mockImplementation(async () => ({ read: async () => ({ bytesRead: 0 }), close: async () => {} }) as never);

      expect(await createClaudeCodeProvider(configDir).thread('cut-short')).toEqual(UNREADABLE);
    });
  });

  it('says so, instead of failing, for a session that is gone, an id that names no session, or a file it cannot read', async () => {
    const provider = createClaudeCodeProvider(configDir);
    const gone = { items: [], earlier: false, problem: 'This session’s file is gone' };

    expect(await provider.thread('no-such-session')).toEqual(gone);
    // Never a path: an id is only ever matched against the files a listing found.
    expect(await provider.thread('../C--work-portfolio-site/1f0c6a52-3a6e-4c7e-9b1e-5d2a4f0e8a11')).toEqual(gone);
    expect(await provider.thread('')).toEqual(gone);
    expect(vi.mocked(open)).not.toHaveBeenCalled();

    const unreadable = join(projects(), 'C--work-portfolio-site', 'locked.jsonl');
    writeFileSync(unreadable, '{}\n');
    vi.mocked(open).mockImplementation(async () => {
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    });
    expect(await provider.thread('locked')).toEqual({ items: [], earlier: false, problem: 'Couldn’t read this session’s file' });
  });

  it('says a file with nothing readable in it could not be read, as its row does', async () => {
    writeFileSync(join(projects(), 'C--work-portfolio-site', 'garbage.jsonl'), '\u0000\u0001 not json\n{"type": "user", "message"');

    expect(await createClaudeCodeProvider(configDir).thread('garbage')).toEqual({ items: [], earlier: false, problem: 'Couldn’t read this session’s file' });
  });

  it('never opens a folder named like a session', async () => {
    mkdirSync(join(projects(), 'C--work-portfolio-site', 'a-folder.jsonl'));

    expect((await createClaudeCodeProvider(configDir).thread('a-folder')).problem).toBe('This session’s file is gone');
    expect(vi.mocked(open)).not.toHaveBeenCalled();
  });
});

describe('Claude Code Provider: watch', () => {
  /** A running watch: `changed` resolves true on its next onChange, or false after `ms`. */
  function watching() {
    let resolveNext: (() => void) | null = null;
    let calls = 0;
    const provider = createClaudeCodeProvider(configDir);
    const stop = provider.watch(() => {
      calls++;
      resolveNext?.();
    });
    const changed = (ms = 3_000) =>
      new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), ms);
        resolveNext = () => {
          clearTimeout(timer);
          resolve(true);
        };
      });
    return { provider, stop, changed, calls: () => calls };
  }
  const portfolio = () => join(projects(), 'C--work-portfolio-site', '1f0c6a52-3a6e-4c7e-9b1e-5d2a4f0e8a11.jsonl');

  it('tells soon after it starts, then on a new session file, with no restart', async () => {
    const { provider, stop, calls } = watching();
    // Polled, not a fixed wait: a loaded CI machine can be slow to the first look.
    await expect.poll(calls, { timeout: 15_000 }).toBe(1);

    writeFileSync(join(projects(), '-home-dan-dotfiles', 'new.jsonl'), `${JSON.stringify({ type: 'ai-title', aiTitle: 'A new session' })}\n`);

    await expect.poll(calls, { timeout: 15_000 }).toBe(2);
    expect((await provider.list()).map((s) => s.title)).toContain('A new session');
    stop();
  });

  it('tells on new lines in a session file, and the list shows them', async () => {
    const { provider, stop, changed } = watching();
    await changed();
    await provider.list();

    appendFileSync(portfolio(), `${JSON.stringify({ type: 'custom-title', customTitle: 'Contact route' })}\n`);

    expect(await changed()).toBe(true);
    expect((await provider.list()).find((s) => s.project === 'portfolio-site')?.title).toBe('Contact route');
    stop();
  });

  it('starts telling once a missing projects folder appears', async () => {
    rmSync(projects(), { recursive: true });
    const { stop, changed } = watching();
    await changed();

    mkdirSync(join(projects(), 'C--work-x'), { recursive: true });
    writeFileSync(join(projects(), 'C--work-x', 'later.jsonl'), '{}\n');

    expect(await changed()).toBe(true);
    stop();
  });

  it('stays quiet when nothing changes, and after stop', async () => {
    const { stop, changed, calls } = watching();
    await changed();
    expect(await changed(1_500)).toBe(false);

    stop();
    appendFileSync(portfolio(), '{}\n');
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(calls()).toBe(1);
  });
});

describe('Claude Code Provider: read-only', () => {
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

  it('never writes, renames, adds or deletes anything in the config folder', async () => {
    mkdirSync(join(projects(), 'C--work-portfolio-site', 'unreadable.jsonl'));
    const before = snapshot(configDir);
    const provider = createClaudeCodeProvider(configDir);
    const stop = provider.watch(() => {});

    await provider.list();
    await provider.list();
    for (const { id } of await provider.list()) await provider.thread(id);
    await provider.thread('unreadable');
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    stop();

    expect(snapshot(configDir)).toEqual(before);
  });
});
