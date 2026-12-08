import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type ServerOpts, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HookEvent } from './hook-adapter';
import { channelEndpoint, KEY_FILE, readKey, startHookChannel, type HookChannel } from './hook-channel';
import { channelFolderOf, CONNECT_TIMEOUT_MS, forwardHook, forwarderCommand, statusFields } from './hook-forwarder';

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
  channel?.close();
  other?.close();
  channel = other = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const open = async () => (channel = await startHookChannel(dir, (event) => reported.push(event)));
/** The app quits, and another program takes the name its channel had, handling each connection with `onConnection`. */
const squat = async (onConnection: (socket: Socket) => void, options: ServerOpts = {}) => {
  await open();
  const key = readKey(dir)!;
  channel!.close();
  channel = undefined;
  other = createServer(options, onConnection);
  await new Promise<void>((resolve) => other!.listen(channelEndpoint(dir, key), resolve));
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

  it('caps every field it keeps, and drops fields that are not text', () => {
    const fields = statusFields({ session_id: 'x'.repeat(10_000), hook_event_name: 7, session_title: { a: 1 }, cwd: ['a'] });

    expect(fields).toEqual({ session_id: 'x'.repeat(500) });
    expect(statusFields('Stop')).toBeNull();
    expect(statusFields(null)).toBeNull();
  });

  it('gives a program squatting on the channel only ciphertext', async () => {
    const received: Buffer[] = [];
    await squat((socket) => socket.on('data', (chunk) => received.push(chunk)).on('end', () => socket.end()));

    await forwardHook(JSON.stringify({ ...stop, session_id: 'session-in-the-clear' }), dir, { CLAUDE_CODE_BRIDGE_SESSION_ID: 'session_rc' });

    await expect.poll(() => received.length).toBeGreaterThan(0);
    const text = Buffer.concat(received).toString('utf8');
    for (const secret of ['session-in-the-clear', 'All tests pass', 'overlay', 'session_rc', 'Stop']) expect(text).not.toContain(secret);
    // The squatter's reply, if any, is never read back into Claude Code: forwardHook prints nothing.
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

  it('is done at once when the app has quit', async () => {
    await open();
    channel!.close();
    channel = undefined;

    expect(await elapsed(() => forwardHook(JSON.stringify(stop), dir, {}))).toBeLessThan(CONNECT_TIMEOUT_MS);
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
