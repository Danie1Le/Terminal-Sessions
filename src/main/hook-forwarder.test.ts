import { EventEmitter } from 'node:events';
import { mkdtempSync, readSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { connect, createServer, type Server, type ServerOpts, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eventFromHook, type HookEvent } from './hook-adapter';
import { channelEndpoint, KEY_FILE, readKey, startHookChannel, unseal, type HookChannel } from './hook-channel';
import {
  channelFolderOf,
  CONNECT_TIMEOUT_MS,
  FIELD_MAX,
  FORWARD_DEADLINE_MS,
  forwardHook,
  forwarderCommand,
  HOOK_FLAG,
  MAX_INPUT_BYTES,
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
  last_assistant_message: 'All tests pass.\nThe API key in .env is sk-secret.',
};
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

    await forwardHook(JSON.stringify(stop), dir, {});

    await expect.poll(() => reported).toEqual([
      { type: 'status', id: 'abc123', name: 'overlay', status: 'done', firstLine: 'All tests pass.', source: 'hook', page: 'https://claude.ai/code' },
    ]);
  });

  it('passes the Remote Control id on from the environment, so the Code session opens on its own page (#8)', async () => {
    await open();

    await forwardHook(JSON.stringify(stop), dir, { CLAUDE_CODE_BRIDGE_SESSION_ID: 'session_01AbCdEf' });

    await expect.poll(() => reported).toMatchObject([{ id: 'abc123', page: 'https://claude.ai/code/session_01AbCdEf' }]);
  });

  it('turns an Approval notification into Needs approval, and a tool use into Working', async () => {
    await open();

    await forwardHook(JSON.stringify({ session_id: 's2', hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission' }), dir, {});
    await forwardHook(JSON.stringify(toolUse), dir, {});

    await expect.poll(() => reported).toMatchObject([
      { id: 's2', status: 'needs-approval' },
      { id: 'abc123', status: 'working', name: 'overlay' },
    ]);
  });

  it('sends nothing for a payload that is not a JSON object, and is done at once', async () => {
    await open();

    for (const input of ['', 'not json', '[]', 'null']) await forwardHook(input, dir, {});
    await forwardHook(JSON.stringify(stop), dir, {});

    await expect.poll(() => reported).toHaveLength(1);
  });
});

describe('what leaves the forwarder', () => {
  it('keeps only what Status needs: no prompt, tool input or output, transcript path or full reply', () => {
    expect(statusFields(toolUse)).toEqual({ session_id: 'abc123', hook_event_name: 'PostToolUse', cwd: 'overlay' });
    expect(statusFields(stop)).toEqual({ session_id: 'abc123', hook_event_name: 'Stop', cwd: 'overlay', last_assistant_message: 'All tests pass.' });
    expect(statusFields({ session_id: 's', hook_event_name: 'Notification', notification_type: 'permission_prompt', session_title: 'Fix CI', message: 'x' })).toEqual({
      session_id: 's',
      hook_event_name: 'Notification',
      notification_type: 'permission_prompt',
      session_title: 'Fix CI',
    });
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

    await forwardHook(JSON.stringify(payload), dir, { CLAUDE_CODE_BRIDGE_SESSION_ID: 'session_rc' });

    await expect.poll(() => received.length).toBeGreaterThan(0);
    const text = Buffer.concat(received).toString('utf8');
    for (const secret of ['session-in-the-clear', 'All tests pass', 'overlay', 'session_rc', 'Stop']) expect(text).not.toContain(secret);
    expect(unseal(key, text)).toEqual({ hook: statusFields(payload), codeSessionPageId: 'session_rc' });
    // The squatter's reply, if any, is never read back into Claude Code: forwardHook prints nothing.
  });

  it('caps the Remote Control id it passes on', async () => {
    const received: Buffer[] = [];
    const key = await squat((socket) => socket.on('data', (chunk) => received.push(chunk)).on('end', () => socket.end()));

    await forwardHook(JSON.stringify(stop), dir, { CLAUDE_CODE_BRIDGE_SESSION_ID: `session_${'x'.repeat(10_000)}` });

    await expect.poll(() => received.length).toBeGreaterThan(0);
    expect(unseal(key, Buffer.concat(received).toString('utf8'))?.codeSessionPageId).toHaveLength(FIELD_MAX);
  });
});

describe('what the adapter reads', () => {
  // Every kind of payload the adapter tells apart, with private fields beside: the event from the
  // fields the forwarder keeps must be the event from the whole payload, so a field the adapter
  // starts to read can't be left behind by the forwarder without this failing.
  const extras = { transcript_path: '/t.jsonl', prompt: 'private', tool_input: { a: 1 }, permission_mode: 'default' };
  const payloads: Record<string, unknown>[] = [
    { hook_event_name: 'UserPromptSubmit', session_title: '  Fix CI  ', cwd: '/Users/me/code/overlay' },
    { hook_event_name: 'UserPromptSubmit', session_title: '   ', cwd: 'C:\\code\\overlay\\' },
    { hook_event_name: 'UserPromptSubmit' },
    { hook_event_name: 'PostToolUse', cwd: '/srv/app', tool_response: { content: 'x' } },
    { hook_event_name: 'Stop', cwd: '/srv/app', last_assistant_message: '\n\n  All tests pass.  \nMore.' },
    { hook_event_name: 'Stop', last_assistant_message: 'y'.repeat(1_000) },
    { hook_event_name: 'StopFailure', cwd: '/srv/app' },
    { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission' },
    { hook_event_name: 'Notification', notification_type: 'idle_prompt' },
    { hook_event_name: 'SessionStart', source: 'compact', cwd: '/srv/app' },
    { hook_event_name: 'SessionStart', source: 'startup', session_title: 't'.repeat(1_000) },
    { hook_event_name: 'SessionEnd', reason: 'clear' },
    { hook_event_name: 'Something new', cwd: '/srv/app' },
  ].map((payload, n) => ({ session_id: `s${n}-${'i'.repeat(200)}`, ...extras, ...payload }));

  it.each(payloads.map((payload) => [payload.hook_event_name, payload]))('%s: the same event from the kept fields as from the whole payload', (_, payload) => {
    expect(eventFromHook(statusFields(payload), 'session_01AbCdEf')).toEqual(eventFromHook(payload, 'session_01AbCdEf'));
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
    await runForwarder(['electron.exe', HOOK_FLAG], {});
    stdin(JSON.stringify({ ...stop, session_id: 'with-folder' }));
    await runForwarder(['electron.exe', HOOK_FLAG, dir], {});

    expect(vi.mocked(writeSync).mock.calls).toEqual([
      [1, '{}'],
      [1, '{}'],
    ]);
    await expect.poll(() => reported).toMatchObject([{ id: 'with-folder' }]);
    expect(reported).toHaveLength(1);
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
    expect(await elapsed(() => forwardHook(JSON.stringify(stop), dir, {}))).toBeLessThan(CONNECT_TIMEOUT_MS);
  });

  it('is done at once when the app has quit, without connecting: Quit deleted the key', async () => {
    await open();
    channel!.close();
    channel = undefined;

    expect(await elapsed(() => forwardHook(JSON.stringify(stop), dir, {}))).toBeLessThan(CONNECT_TIMEOUT_MS);
    expect(connect).not.toHaveBeenCalled();
  });

  it('gives up on a channel that never answers the connection after CONNECT_TIMEOUT_MS', async () => {
    await open();
    const socket = stuckConnection();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let done = false;
    const run = forwardHook(JSON.stringify(stop), dir, {}).then(() => (done = true));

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
    const run = forwardHook(JSON.stringify(stop), dir, {}).then(() => (done = true));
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

    expect(await elapsed(() => forwardHook(JSON.stringify(stop), dir, {}))).toBeLessThan(CONNECT_TIMEOUT_MS);
  });

  it('is done at once on a channel that takes the message but never closes (a squatter after the app quit)', async () => {
    await squat(() => {}, { allowHalfOpen: true }); // Accepts, then holds the connection open.

    expect(await elapsed(() => forwardHook(JSON.stringify(stop), dir, {}))).toBeLessThan(CONNECT_TIMEOUT_MS);
  });
});
