import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HookEvent } from './hook-adapter';
import { channelEndpoint, KEY_FILE, MAX_MESSAGE_BYTES, readKey, seal, startHookChannel, unseal, type HookChannel } from './hook-channel';

let dir: string;
let channel: HookChannel;
let reported: HookEvent[];
beforeEach(() => {
  dir = join(mkdtempSync(join(tmpdir(), 'ts-chan-')), 'hook-channel');
  reported = [];
});
afterEach(() => {
  channel?.close();
  rmSync(join(dir, '..'), { recursive: true, force: true });
});

const open = async () => (channel = await startHookChannel(dir, (event) => reported.push(event)));
const stop = { hook: { session_id: 'abc', hook_event_name: 'Stop', last_assistant_message: 'Done.' } };

/** Writes `data` to the channel as one connection and waits for the app to close it. */
function send(data: string | Buffer): Promise<void> {
  return new Promise((resolve) => {
    const socket = connect(channel.endpoint, () => socket.end(data));
    socket.on('close', () => resolve());
    socket.on('error', () => resolve());
  });
}

describe('the hook channel', () => {
  it('reports a message sealed with the key of this start', async () => {
    await open();

    await send(seal(readKey(dir)!, stop));

    await expect.poll(() => reported).toMatchObject([{ id: 'abc', status: 'done', firstLine: 'Done.' }]);
  });

  it('drops anything not sealed with that key, and keeps serving', async () => {
    await open();
    const key = readKey(dir)!;
    const sealed = seal(key, stop);
    const tampered = Buffer.from(sealed.trim(), 'base64');
    tampered[tampered.length - 1] ^= 1;

    await send(JSON.stringify(stop.hook)); // The old http body, unsealed.
    await send(seal(randomBytes(32), stop)); // Another key, e.g. the last start's.
    await send(tampered.toString('base64'));
    await send('');
    await send(sealed);

    await expect.poll(() => reported).toHaveLength(1);
  });

  it('drops a message over the size limit without reading it all', async () => {
    await open();

    await send(Buffer.alloc(MAX_MESSAGE_BYTES + 1, 'A'));
    await send(seal(readKey(dir)!, stop));

    await expect.poll(() => reported).toHaveLength(1);
  });

  it('makes a fresh key at each start, so a message sealed for the last one is dropped', async () => {
    await open();
    const first = readKey(dir)!;
    channel.close();

    await open();

    expect(readKey(dir)!.equals(first)).toBe(false);
    await send(seal(first, stop));
    await send(seal(readKey(dir)!, stop));
    await expect.poll(() => reported).toHaveLength(1);
  });

  it('reads no key from a missing or malformed key file', () => {
    expect(readKey(dir)).toBeNull();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, KEY_FILE), 'zz'.repeat(32));
    expect(readKey(dir)).toBeNull();
  });

  it('unseals only messages that hold a hook object', () => {
    const key = randomBytes(32);

    expect(unseal(key, seal(key, { hook: { a: '1' }, codeSessionPageId: 'session_x' }))).toEqual({ hook: { a: '1' }, codeSessionPageId: 'session_x' });
    expect(unseal(key, seal(key, { hook: null } as never))).toBeNull();
    expect(unseal(key, seal(key, { hook: { a: '1' }, codeSessionPageId: 7 } as never))).toEqual({ hook: { a: '1' } });
    expect(unseal(key, 'short')).toBeNull();
  });
});

describe.runIf(process.platform !== 'win32')('who can open it (macOS and Linux)', () => {
  it('lives in a folder only this account can enter, with a key only this account can read', async () => {
    mkdirSync(dir, { mode: 0o755 }); // An older or hand-made folder, open to others.
    chmodSync(dir, 0o755);

    await open();

    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, KEY_FILE)).mode & 0o777).toBe(0o600);
    expect(channel.endpoint).toBe(join(dir, 'hooks.sock'));
  });

  it('gives the forwarder no key from a folder others can enter, so it never sends to a socket planted there', async () => {
    await open();
    chmodSync(dir, 0o755);

    expect(readKey(dir)).toBeNull();
  });

  it('starts over a socket left behind by a crash', async () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'hooks.sock'), '');

    await open();
    await send(seal(readKey(dir)!, stop));

    await expect.poll(() => reported).toHaveLength(1);
  });
});

describe.runIf(process.platform === 'win32')('who can open it (Windows)', () => {
  it("names the pipe after the key, so nobody can make the next start's pipe ahead of it", () => {
    const [a, b] = [randomBytes(32), randomBytes(32)];

    expect(channelEndpoint(dir, a)).toMatch(/^\\\\\.\\pipe\\terminal-sessions-[0-9a-f]{32}$/);
    expect(channelEndpoint(dir, a)).toBe(channelEndpoint(dir, a));
    expect(channelEndpoint(dir, a)).not.toBe(channelEndpoint(dir, b));
  });

  it('lets only this account, SYSTEM and Administrators write to the pipe; others may at most read', async () => {
    await open();
    const name = channel.endpoint.slice('\\\\.\\pipe\\'.length);
    // .NET reads the pipe's ACL through a connection of its own (Get-Acl can't open pipes).
    const script = `$c = New-Object System.IO.Pipes.NamedPipeClientStream('.', '${name}', [System.IO.Pipes.PipeDirection]::InOut); $c.Connect(2000); $s = $c.GetAccessControl(); $c.Dispose(); $s.Access | ForEach-Object { "$($_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value)|$($_.AccessControlType)|$([int]$_.PipeAccessRights)" }; [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value`;
    const lines = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' }).trim().split(/\r?\n/);
    const me = lines.pop()!;
    const WRITE = 0x2 | 0x4 | 0x10 | 0x100 | 0x10000 | 0x40000 | 0x80000; // WriteData, AppendData, WriteExtendedAttributes, WriteAttributes, Delete, ChangePermissions, TakeOwnership
    const writers = lines.map((line) => line.split('|')).filter(([, type, rights]) => type === 'Allow' && (Number(rights) & WRITE) !== 0).map(([sid]) => sid);

    expect(writers.length).toBeGreaterThan(0);
    // S-1-5-18 SYSTEM, S-1-5-32-544 Administrators: both can already do anything on this computer.
    expect(writers.every((sid) => [me, 'S-1-5-18', 'S-1-5-32-544'].includes(sid))).toBe(true);
  }, 20_000);
});
