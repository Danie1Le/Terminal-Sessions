import { EventEmitter } from 'node:events';
import { mkdtempSync, readSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { connect, createServer, type Server, type ServerOpts, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eventFromHook, type HookEvent } from './hook-adapter';
import { APPROVAL_HOOK_TIMEOUT_S, APPROVAL_WAIT_MS, approvalOutput, INPUT_MAX, type ApprovalAnswer } from '../shared/approval';
import { channelEndpoint, KEY_FILE, readKey, sealDecision, startHookChannel, unseal, type ApprovalReply, type HookChannel } from './hook-channel';
import {
  askApproval,
  channelFolderOf,
  CONNECT_TIMEOUT_MS,
  FORWARD_DEADLINE_MS,
  forwardHook,
  forwarderCommand,
  HOOK_FLAG,
  MAX_DECISION_BYTES,
  MAX_INPUT_BYTES,
  PROVIDER_FLAG,
  readInput,
  runForwarder,
  statusFields,
} from './hook-forwarder';

// stdin, stdout and the connection, for the tests that stand in for them; the real ones otherwise.
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, readSync: vi.fn(fs.readSync), writeSync: vi.fn(fs.writeSync) };
});
vi.mock('node:net', async (importOriginal) => {
  const net = await importOriginal<typeof import('node:net')>();
  return { ...net, connect: vi.fn(net.connect) };
});

// Each test gets a channel folder of its own, as the app's userData would hold it.
let dir: string;
let channel: HookChannel | undefined;
let other: Server | undefined;
let reported: HookEvent[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ts-fwd-'));
  reported = [];
});
afterEach(() => {
  vi.useRealTimers();
  for (const mocked of [readSync, writeSync, connect]) vi.mocked(mocked).mockReset(); // Back to the real one.
  channel?.close();
  other?.close();
  channel = other = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const open = async () => (channel = await startHookChannel(dir, (event) => reported.push(event)));
/**
 * The app crashes, so its key stays behind (a Quit deletes it), and another program takes the name
 * its channel had, handling each connection with `onConnection`. Resolves with the key.
 */
const squat = async (onConnection: (socket: Socket) => void, options: ServerOpts = {}) => {
  await open();
  const key = readKey(dir)!;
  channel!.close();
  channel = undefined;
  writeFileSync(join(dir, KEY_FILE), key.toString('hex'));
  other = createServer(options, onConnection);
  await new Promise<void>((resolve) => other!.listen(channelEndpoint(dir, key), resolve));
  return key;
};
/** Stands in for stdin: each of `parts`, then the end of input as Windows reports it on a pipe. */
const stdin = (...parts: string[]) => {
  const chunks = parts.map((part) => Buffer.from(part));
  vi.mocked(readSync).mockImplementation(((_fd: number, buffer: Buffer) => {
    const chunk = chunks.shift();
    if (!chunk) throw Object.assign(new Error('end of file'), { code: 'EOF' });
    return chunk.copy(buffer);
  }) as never);
};
/** Stands in for the connection to the channel: accepts at once, then never takes the message. */
const stuckConnection = () => {
  const socket = Object.assign(new EventEmitter(), { end: vi.fn(), destroy: vi.fn() });
  vi.mocked(connect).mockReturnValueOnce(socket as never);
  return socket;
};
const elapsed = async (run: () => Promise<void>) => {
  const start = performance.now();
  await run();
  return performance.now() - start;
};

/** A Stop payload as Claude Code hands it to a command hook on stdin: everything, the private parts included. */
const stop = {
  session_id: 'abc123',
  transcript_path: '/Users/me/.claude/projects/x/abc123.jsonl',
  cwd: '/Users/me/code/overlay',
  permission_mode: 'default',
  hook_event_name: 'Stop',
  last_assistant_message: 'All tests pass.\nOne warning is left.',
};
/** PermissionRequest payloads as Claude Code 2.1.302 hands them over (research 0003). */
const writeAsk = {
  session_id: 'abc123',
  transcript_path: '/Users/me/.claude/projects/x/abc123.jsonl',
  cwd: '/Users/me/code/overlay',
  prompt_id: 'p1',
  permission_mode: 'manual',
  hook_event_name: 'PermissionRequest',
  tool_name: 'Write',
  tool_input: { file_path: '/Users/me/code/overlay/x.txt', content: 'hi' },
  permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }],
};
const bashAsk = { ...writeAsk, tool_name: 'Bash', tool_input: { command: 'npm test', description: 'Run the tests' } };
/** A PostToolUse payload: the tool's input and output are the most private part of any hook. */
const toolUse = {
  session_id: 'abc123',
  cwd: 'C:\\code\\overlay',
  hook_event_name: 'PostToolUse',
  tool_name: 'Read',
  tool_input: { file_path: 'C:\\code\\overlay\\.env' },
  tool_response: { content: 'TOKEN=sk-secret' },
  prompt: 'my private prompt',
};

describe('forwarding a hook to the app', () => {
  it('turns what Claude Code hands the forwarder into a Status event in the app', async () => {
    await open();

    await forwardHook(JSON.stringify(stop), dir);

    await expect.poll(() => reported).toEqual([
      { type: 'status', id: 'abc123', name: 'overlay', status: 'done', preview: 'All tests pass. One warning is left.' },
    ]);
  });

  it('turns an Approval notification into Needs approval, and a tool use into Working', async () => {
    await open();

    await forwardHook(JSON.stringify({ session_id: 's2', hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission' }), dir);
    await forwardHook(JSON.stringify(toolUse), dir);

    await expect.poll(() => reported).toMatchObject([
      { id: 's2', status: 'needs-approval' },
      { id: 'abc123', status: 'working', name: 'overlay' },
    ]);
  });

  it('sends nothing for a payload that is not a JSON object, and is done at once', async () => {
    await open();

    for (const input of ['', 'not json', '[]', 'null']) await forwardHook(input, dir);
    await forwardHook(JSON.stringify(stop), dir);

    await expect.poll(() => reported).toHaveLength(1);
  });
});

describe('tool_call (#63)', () => {
  it('is the same for a PermissionRequest and the PostToolUse of that call, and differs for another input or tool', () => {
    const asked = statusFields(bashAsk)!.tool_call;
    expect(statusFields({ ...bashAsk, hook_event_name: 'PostToolUse', tool_response: { stdout: 'ok' } })!.tool_call).toBe(asked);
    expect(statusFields({ ...bashAsk, tool_input: { command: 'npm run lint' } })!.tool_call).not.toBe(asked);
    expect(statusFields({ ...bashAsk, tool_name: 'PowerShell' })!.tool_call).not.toBe(asked);
    expect(statusFields({ ...bashAsk, tool_input: undefined })!.tool_call).toBeUndefined();
  });
});

describe('what leaves the forwarder', () => {
  it("keeps only what Status needs: no prompt, tool input or output, transcript path, or anything past the reply's first sentences, 240 characters at most", () => {
    // The tool's name stays (#63): a PostToolUse settles only an Approval for the same tool.
    // Of its input, only a short digest of the call (#63).
    expect(statusFields(toolUse)).toEqual({ session_id: 'abc123', hook_event_name: 'PostToolUse', cwd: 'overlay', tool_name: 'Read', tool_call: expect.stringMatching(/^[0-9a-f]{16}$/) });
    expect(statusFields(stop)).toEqual({ session_id: 'abc123', hook_event_name: 'Stop', cwd: 'overlay', last_assistant_message: 'All tests pass. One warning is left.' });
    expect(statusFields({ ...stop, last_assistant_message: `${'word '.repeat(100)}SECRET` })!.last_assistant_message).not.toContain('SECRET');
    expect(statusFields({ session_id: 's', hook_event_name: 'Notification', notification_type: 'permission_prompt', session_title: 'Fix CI', message: 'x' })).toEqual({
      session_id: 's',
      hook_event_name: 'Notification',
      notification_type: 'permission_prompt',
      session_title: 'Fix CI',
    });
  });

  it("adds the marker of a reply the app started, from its own environment (#62), only as 16 hex digits", () => {
    const hook = { session_id: 's', hook_event_name: 'SessionStart', source: 'resume' };
    expect(statusFields(hook, { TERMINAL_SESSIONS_REPLY: '0123456789abcdef' })).toEqual({ ...hook, reply_marker: '0123456789abcdef' });
    expect(statusFields(hook, { TERMINAL_SESSIONS_REPLY: 'not-a-marker' })).toEqual(hook);
    expect(statusFields(hook, {})).toEqual(hook);
    // A payload can't carry one of its own: only the forwarder's environment does.
    expect(statusFields({ ...hook, reply_marker: '0123456789abcdef' }, {})).toEqual(hook);
  });

  it("keeps a SessionStart's source, which tells a compaction from a new Code session", () => {
    expect(statusFields({ session_id: 's', hook_event_name: 'SessionStart', source: 'compact', model: 'x' })).toEqual({
      session_id: 's',
      hook_event_name: 'SessionStart',
      source: 'compact',
    });
  });

  it('caps every field it keeps, and drops fields that are not text', () => {
    const fields = statusFields({ session_id: 'x'.repeat(10_000), hook_event_name: 7, session_title: { a: 1 }, cwd: ['a'] });

    expect(fields).toEqual({ session_id: 'x'.repeat(500) });
    expect(statusFields('Stop')).toBeNull();
    expect(statusFields(null)).toBeNull();
  });

  it('gives a program squatting on the channel only ciphertext, holding the Status fields and nothing else', async () => {
    const received: Buffer[] = [];
    const key = await squat((socket) => socket.on('data', (chunk) => received.push(chunk)).on('end', () => socket.end()));
    const payload = { ...stop, session_id: 'session-in-the-clear' };

    await forwardHook(JSON.stringify(payload), dir);

    await expect.poll(() => received.length).toBeGreaterThan(0);
    const text = Buffer.concat(received).toString('utf8');
    for (const secret of ['session-in-the-clear', 'All tests pass', 'overlay', 'Stop']) expect(text).not.toContain(secret);
    expect(unseal(key, text)).toEqual({ hook: { ...statusFields(payload), provider: 'claude-code' } });
    // The squatter's reply, if any, is never read back into Claude Code: forwardHook prints nothing.
  });
});

describe('what the adapter reads', () => {
  // Every kind of payload the adapter tells apart, with private fields beside: the event from the
  // fields the forwarder keeps must be the event from the whole payload, so a field the adapter
  // starts to read can't be left behind by the forwarder without this failing. The reply goes as its
  // first sentences, 240 characters at most, so a long one is here too.
  const extras = { transcript_path: '/t.jsonl', prompt: 'private', tool_input: { a: 1 }, permission_mode: 'default' };
  const payloads: Record<string, unknown>[] = [
    { hook_event_name: 'UserPromptSubmit', session_title: '  Fix CI  ', cwd: '/Users/me/code/overlay' },
    { hook_event_name: 'UserPromptSubmit', session_title: '   ', cwd: 'C:\\code\\overlay\\' },
    { hook_event_name: 'UserPromptSubmit' },
    { hook_event_name: 'PostToolUse', cwd: '/srv/app', tool_response: { content: 'x' } },
    { hook_event_name: 'Stop', cwd: '/srv/app', last_assistant_message: '\n\n  All tests pass.  \nMore.' },
    { hook_event_name: 'Stop', last_assistant_message: 'y'.repeat(1_000) },
    { hook_event_name: 'Stop', last_assistant_message: `## Done\n\n${'One sentence of the reply. '.repeat(20)}` },
    { hook_event_name: 'StopFailure', cwd: '/srv/app' },
    { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission' },
    { hook_event_name: 'Notification', notification_type: 'idle_prompt' },
    { hook_event_name: 'SessionStart', source: 'compact', cwd: '/srv/app' },
    { hook_event_name: 'SessionStart', source: 'startup', session_title: 't'.repeat(1_000) },
    { hook_event_name: 'SessionEnd', reason: 'clear' },
    { hook_event_name: 'PermissionRequest', tool_name: 'Write', cwd: '/srv/app' },
    { hook_event_name: 'PostToolUse', tool_name: 'Write' },
    { hook_event_name: 'Something new', cwd: '/srv/app' },
  ].map((payload, n) => ({ session_id: `s${n}-${'i'.repeat(200)}`, ...extras, ...payload }));

  it.each(payloads.map((payload) => [payload.hook_event_name, payload]))('%s: the same event from the kept fields as from the whole payload', (_, payload) => {
    expect(eventFromHook(statusFields(payload))).toEqual(eventFromHook(payload));
  });
});

describe('an Approval waits for the Peek (#63)', () => {
  /** The app under test: each Approval request it hears, with the way to answer it. */
  let asked: { hook: Record<string, unknown>; reply: ApprovalReply }[];
  const openAsking = async () => {
    asked = [];
    channel = await startHookChannel(dir, (event) => reported.push(event), (hook, reply) => asked.push({ hook, reply }));
  };
  /** Asks, waits for the app to hear it, answers `answer`, and resolves with what the hook printed. */
  async function answered(answer: ApprovalAnswer | null, payload: Record<string, unknown> = writeAsk) {
    const output = askApproval(payload, dir, { CLAUDE_CODE_ENTRYPOINT: 'cli' });
    await expect.poll(() => asked.length).toBe(1);
    asked[0].reply.respond(answer);
    return JSON.parse(await output);
  }

  it('sends the app what the Agent wants to run, why, the rule Always adds and who runs it, and nothing private', async () => {
    await openAsking();
    const output = askApproval(bashAsk, dir, { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' });
    await expect.poll(() => asked.length).toBe(1);
    const { nonce, ...fields } = asked[0].hook;

    expect(nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(fields).toEqual({
      session_id: 'abc123',
      hook_event_name: 'PermissionRequest',
      cwd: 'overlay',
      tool_name: 'Bash',
      tool_call: expect.stringMatching(/^[0-9a-f]{16}$/),
      tool_input: 'npm test',
      reason: 'Run the tests',
      rule: 'Bash(npm test)',
      entrypoint: 'sdk-cli',
      provider: 'claude-code',
    });
    await expect.poll(() => reported).toMatchObject([{ id: 'abc123', status: 'needs-approval' }]);
    asked[0].reply.respond(null);
    await output;
  });

  it('prints Allow, Deny or Always as the user answered in the Peek', async () => {
    await openAsking();
    expect((await answered('allow')).hookSpecificOutput.decision).toEqual({ behavior: 'allow' });
    asked = [];
    expect((await answered('deny')).hookSpecificOutput.decision.behavior).toBe('deny');
  });

  it("Always adds the rule this forwarder made from the payload: exactly the one shown, scoped to the project's local settings", async () => {
    await openAsking();
    const { decision } = (await answered('always', bashAsk)).hookSpecificOutput;
    expect(asked[0].hook.rule).toBe('Bash(npm test)');
    expect(decision.updatedPermissions).toEqual([{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test' }], behavior: 'allow', destination: 'localSettings' }]);
  });

  it('Always for a command no exact rule fits offers no rule, and prints no decision rather than a wider one', async () => {
    await openAsking();
    const wild = { ...bashAsk, tool_input: { command: 'rm -rf build/*' } };
    expect(await answered('always', wild)).toEqual({});
    expect(asked[0].hook.rule).toBeUndefined();
  });

  it('prints no decision at once when the app answers none, or closes the connection', async () => {
    await openAsking();
    expect(await answered(null)).toEqual({});
    channel!.close();
    channel = undefined;
    await squat((socket) => socket.once('data', () => socket.destroy()));
    expect(await elapsed(async () => expect(await askApproval(writeAsk, dir)).toBe('{}'))).toBeLessThan(CONNECT_TIMEOUT_MS);
  });

  it('takes no answer that is not sealed for this request: another request\'s, or plain text', async () => {
    const key = await squat((socket) =>
      socket.once('data', () => {
        socket.write(sealDecision(key, { nonce: 'f'.repeat(32), answer: 'allow' }));
      }),
    );
    expect(await askApproval(writeAsk, dir)).toBe('{}');
    other!.close();
    await squat((socket) => socket.once('data', () => socket.write('{"behavior":"allow"}\n')));
    expect(await askApproval(writeAsk, dir)).toBe('{}');
  });

  it('gives no decision at once when the channel streams more than a decision could be, with no newline', async () => {
    await squat((socket) => socket.once('data', () => socket.write(Buffer.alloc(MAX_DECISION_BYTES + 1, 0x41))));
    const started = performance.now();
    expect(await askApproval(writeAsk, dir)).toBe('{}');
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it('waits up to APPROVAL_WAIT_MS, then gives no decision before the hook\'s own timeout would deny', async () => {
    expect(APPROVAL_WAIT_MS).toBeLessThan(APPROVAL_HOOK_TIMEOUT_S * 1000);
    expect(APPROVAL_HOOK_TIMEOUT_S * 1000 - APPROVAL_WAIT_MS).toBeGreaterThanOrEqual(10_000); // Margin for the forwarder's own start.
    await open();
    const socket = Object.assign(stuckConnection(), { write: vi.fn() });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let output: string | null = null;
    const run = askApproval(writeAsk, dir).then((text) => (output = text));
    socket.emit('connect');

    await vi.advanceTimersByTimeAsync(APPROVAL_WAIT_MS - 1);
    expect(output).toBeNull();
    expect(socket.write).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await run;

    expect(output).toBe('{}');
    expect(socket.destroy).toHaveBeenCalled();
  });

  it('cuts a huge tool input and passes HTML and control characters on as they are, for the app to show as text', async () => {
    await openAsking();
    const odd = { ...writeAsk, tool_input: { file_path: '<img src=x onerror=alert(1)>', content: `\u001b[2J${'x'.repeat(INPUT_MAX * 3)}` } };
    const output = askApproval(odd, dir);
    await expect.poll(() => asked.length).toBe(1);
    const input = asked[0].hook.tool_input as string;
    expect(input.length).toBeLessThanOrEqual(INPUT_MAX);
    expect(input).toMatch(/characters not shown here/);
    expect(input).toContain('<img src=x onerror=alert(1)>');
    expect(input).toContain('\\u001b[2J'); // JSON keeps it escaped; the app shows what is left as visible marks.
    asked[0].reply.respond(null);
    await output;
  });

  it.each(['claude-desktop', 'claude-vscode', 'sdk-ts'])(
    "never holds a session %s runs (#63 ruling): prints {} at once and passes on only its Status",
    async (entrypoint) => {
      await openAsking();
      vi.mocked(writeSync).mockReturnValue(2);
      stdin(JSON.stringify(writeAsk));

      await runForwarder(['electron.exe', HOOK_FLAG, dir], { CLAUDE_CODE_ENTRYPOINT: entrypoint });

      expect(vi.mocked(writeSync).mock.calls).toEqual([[1, '{}']]);
      await expect.poll(() => reported).toMatchObject([{ id: 'abc123', status: 'needs-approval' }]);
      expect(asked).toEqual([]);
    },
  );

  it('runs as the hook: prints the answer instead of {} and sends no second Status message', async () => {
    await openAsking();
    vi.mocked(writeSync).mockReturnValue(2);
    stdin(JSON.stringify(writeAsk));
    const run = runForwarder(['electron.exe', HOOK_FLAG, dir], {});
    await expect.poll(() => asked.length).toBe(1);
    asked[0].reply.respond('allow');
    await run;

    expect(vi.mocked(writeSync).mock.calls).toEqual([[1, approvalOutput('allow', null)]]);
    expect(reported).toHaveLength(1);
  });
});

describe('reading the payload from stdin', () => {
  it('reads to the end, which Windows reports on a pipe as an EOF error', () => {
    stdin('{"session_id":', '"abc"}');

    expect(readInput()).toBe('{"session_id":"abc"}');
  });

  it('reads a payload of exactly the limit, and skips one a byte over it', () => {
    for (const size of [MAX_INPUT_BYTES, MAX_INPUT_BYTES + 1]) {
      let left = size;
      vi.mocked(readSync).mockImplementation(((_fd: number, buffer: Buffer) => {
        const read = Math.min(left, buffer.length);
        left -= read;
        return read;
      }) as never);

      expect(readInput()?.length ?? null).toBe(size === MAX_INPUT_BYTES ? MAX_INPUT_BYTES : null);
    }
  });

  it("skips a payload it can't read", () => {
    vi.mocked(readSync).mockImplementation(() => {
      throw Object.assign(new Error('i/o error'), { code: 'EIO' });
    });

    expect(readInput()).toBeNull();
  });
});

describe('the whole run', () => {
  it('prints {} and sends nothing when no channel folder follows the flag', async () => {
    await open();
    vi.mocked(writeSync).mockReturnValue(2);

    stdin(JSON.stringify({ ...stop, session_id: 'no-folder' }));
    await runForwarder(['electron.exe', HOOK_FLAG]);
    stdin(JSON.stringify({ ...stop, session_id: 'with-folder' }));
    await runForwarder(['electron.exe', HOOK_FLAG, dir]);

    expect(vi.mocked(writeSync).mock.calls).toEqual([
      [1, '{}'],
      [1, '{}'],
    ]);
    await expect.poll(() => reported).toMatchObject([{ id: 'with-folder' }]);
    expect(reported).toHaveLength(1);
  });

  it('tags each event with the Provider whose entry ran it (#149): Codex by its flag, Claude Code without one', async () => {
    const heard: Record<string, unknown>[] = [];
    channel = await startHookChannel(dir, (_event, hook) => heard.push(hook));
    vi.mocked(writeSync).mockReturnValue(2);

    stdin(JSON.stringify({ ...stop, session_id: 'claude' }));
    await runForwarder(['electron.exe', HOOK_FLAG, dir], {});
    stdin(JSON.stringify({ ...stop, session_id: 'codex' }));
    await runForwarder(['electron.exe', HOOK_FLAG, dir, PROVIDER_FLAG, 'codex'], {});

    await expect.poll(() => heard.map(({ session_id, provider }) => [session_id, provider])).toEqual([
      ['claude', 'claude-code'],
      ['codex', 'codex'],
    ]);
  });

  it("never holds a Codex PermissionRequest (#149): prints {} at once and passes it on as Needs approval, for Codex's own dialog to answer", async () => {
    const asked: unknown[] = [];
    const heard: Record<string, unknown>[] = [];
    channel = await startHookChannel(
      dir,
      (event, hook) => {
        reported.push(event);
        heard.push(hook);
      },
      (hook) => asked.push(hook),
    );
    vi.mocked(writeSync).mockReturnValue(2);
    // Codex sets no CLAUDE_CODE_ENTRYPOINT, which a Claude Code hook would read as a terminal.
    const codexAsk = { session_id: '019b0000-0000-7000-8000-000000000001', turn_id: 't1', cwd: '/w/app', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'rm -rf build' } };
    stdin(JSON.stringify(codexAsk));

    const took = await elapsed(() => runForwarder(['electron.exe', HOOK_FLAG, dir, PROVIDER_FLAG, 'codex'], {}));

    expect(vi.mocked(writeSync).mock.calls).toEqual([[1, '{}']]);
    expect(took).toBeLessThan(1_000);
    await expect.poll(() => reported).toMatchObject([{ id: codexAsk.session_id, status: 'needs-approval' }]);
    expect(heard[0]).not.toHaveProperty('nonce');
    expect(asked).toEqual([]);
  });
});

describe('the command that runs the forwarder', () => {
  it('is the app itself with the flag and the channel folder, as exec-form args (no shell to quote for)', () => {
    expect(forwarderCommand('C:\\Apps\\Terminal-Sessions.exe', null, 'C:\\Users\\me\\AppData\\Roaming\\terminal-sessions\\hook-channel')).toEqual({
      command: 'C:\\Apps\\Terminal-Sessions.exe',
      args: ['--terminal-sessions-hook', 'C:\\Users\\me\\AppData\\Roaming\\terminal-sessions\\hook-channel'],
    });
  });

  it('names the entry script first when the app runs from a checkout (electron <script>)', () => {
    expect(forwarderCommand('/repo/node_modules/electron/dist/electron', '/repo/dist/main.js', '/home/me/.config/terminal-sessions/hook-channel').args).toEqual([
      '/repo/dist/main.js',
      '--terminal-sessions-hook',
      '/home/me/.config/terminal-sessions/hook-channel',
    ]);
  });

  it('finds the channel folder after the flag, and none without one', () => {
    expect(channelFolderOf(['electron.exe', '/repo/dist/main.js', '--terminal-sessions-hook', '/x/hook-channel'])).toBe('/x/hook-channel');
    expect(channelFolderOf(['electron.exe', '--terminal-sessions-hook'])).toBeNull();
    expect(channelFolderOf(['electron.exe', '.'])).toBeNull();
  });
});

describe('when the app is not there', () => {
  it('is done at once when the app has never run (no key)', async () => {
    expect(await elapsed(() => forwardHook(JSON.stringify(stop), dir))).toBeLessThan(CONNECT_TIMEOUT_MS);
  });

  it('is done at once when the app has quit, without connecting: Quit deleted the key', async () => {
    await open();
    channel!.close();
    channel = undefined;

    expect(await elapsed(() => forwardHook(JSON.stringify(stop), dir))).toBeLessThan(CONNECT_TIMEOUT_MS);
    expect(connect).not.toHaveBeenCalled();
  });

  it('gives up on a channel that never answers the connection after CONNECT_TIMEOUT_MS', async () => {
    await open();
    const socket = stuckConnection();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let done = false;
    const run = forwardHook(JSON.stringify(stop), dir).then(() => (done = true));

    await vi.advanceTimersByTimeAsync(CONNECT_TIMEOUT_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await run;

    expect(socket.end).not.toHaveBeenCalled();
    expect(socket.destroy).toHaveBeenCalled();
  });

  it('gives up at FORWARD_DEADLINE_MS on a channel that accepts the connection but never takes the message', async () => {
    await open();
    const socket = stuckConnection();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let done = false;
    const run = forwardHook(JSON.stringify(stop), dir).then(() => (done = true));
    socket.emit('connect');

    await vi.advanceTimersByTimeAsync(FORWARD_DEADLINE_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await run;

    expect(socket.end).toHaveBeenCalledTimes(1);
    expect(socket.destroy).toHaveBeenCalled();
  });

  it('is done at once when the key is not one the app wrote', async () => {
    writeFileSync(join(dir, KEY_FILE), 'not a key');

    expect(await elapsed(() => forwardHook(JSON.stringify(stop), dir))).toBeLessThan(CONNECT_TIMEOUT_MS);
  });

  it('answers an Approval with no decision at once when the app is not running, so the terminal asks as usual', async () => {
    expect(await askApproval(writeAsk, dir)).toBe('{}');
    await open();
    channel!.close();
    channel = undefined;
    const started = performance.now();
    expect(await askApproval(writeAsk, dir)).toBe('{}');
    expect(performance.now() - started).toBeLessThan(CONNECT_TIMEOUT_MS);
  });

  it('is done at once on a channel that takes the message but never closes (a squatter after a crash)', async () => {
    await squat(() => {}, { allowHalfOpen: true }); // Accepts, then holds the connection open.

    expect(await elapsed(() => forwardHook(JSON.stringify(stop), dir))).toBeLessThan(CONNECT_TIMEOUT_MS);
  });
});
