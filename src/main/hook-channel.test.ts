import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HookEvent } from './hook-adapter';
import { APPROVAL_WAIT_MS } from '../shared/approval';
import {
  APPROVAL_CONNECTION_MS,
  channelEndpoint,
  CONNECTION_TIMEOUT_MS,
  KEY_FILE,
  MAX_MESSAGE_BYTES,
  readKey,
  seal,
  sealDecision,
  startHookChannel,
  unseal,
  unsealDecision,
  type ApprovalReply,
  type HookChannel,
} from './hook-channel';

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

    await expect.poll(() => reported).toMatchObject([{ id: 'abc', status: 'done', preview: 'Done.' }]);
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

  it('closes a connection at the cap even while it keeps trickling bytes, and keeps serving', async () => {
    await open();
    const start = performance.now();
    const stalled = connect(channel.endpoint);
    const trickle = setInterval(() => stalled.write('A'), CONNECTION_TIMEOUT_MS / 4); // Never idle for long.
    const closedAfter = new Promise<number>((resolve) => stalled.on('close', () => resolve(performance.now() - start)));
    stalled.on('error', () => {});

    const after = await closedAfter;
    clearInterval(trickle);
    await send(seal(readKey(dir)!, stop));

    expect(after).toBeGreaterThanOrEqual(CONNECTION_TIMEOUT_MS - 100);
    expect(after).toBeLessThan(CONNECTION_TIMEOUT_MS + 1_000);
    await expect.poll(() => reported).toHaveLength(1);
  }, 10_000);

  it('deletes its key on close, so a forwarder run after Quit finds none', async () => {
    await open();
    expect(readKey(dir)).not.toBeNull();

    channel.close();

    expect(readKey(dir)).toBeNull();
    expect(existsSync(join(dir, KEY_FILE))).toBe(false);
  });

  it("leaves a newer start's key in place when an older channel closes late", async () => {
    await open();
    const older = channel;
    writeFileSync(join(dir, KEY_FILE), randomBytes(32).toString('hex')); // A later start wrote its own.

    older.close();

    expect(readKey(dir)).not.toBeNull();
  });

  it('refuses a channel folder that is a link to another folder, and writes no key there', async () => {
    const elsewhere = join(dir, '..', 'elsewhere');
    mkdirSync(elsewhere, { mode: 0o700 });
    symlinkSync(elsewhere, dir, 'junction'); // A junction on Windows (no admin needed), a symlink elsewhere.

    await expect(open()).rejects.toThrow(/not a folder of this account/);
    expect(existsSync(join(elsewhere, KEY_FILE))).toBe(false);
  });

  it('reads no key from a missing or malformed key file', () => {
    expect(readKey(dir)).toBeNull();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, KEY_FILE), 'zz'.repeat(32));
    expect(readKey(dir)).toBeNull();
  });

  it('unseals only messages that hold a hook object', () => {
    const key = randomBytes(32);

    expect(unseal(key, seal(key, { hook: { a: '1' } }))).toEqual({ hook: { a: '1' } });
    expect(unseal(key, seal(key, { hook: null } as never))).toBeNull();
    // A field beside the hook, which no forwarder sends, is left behind.
    expect(unseal(key, seal(key, { hook: { a: '1' }, extra: 'x' } as never))).toEqual({ hook: { a: '1' } });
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

  /** The ACL of the folder or file at `path`: whether it is cut off from inheritance, and each entry as `SID|type|inherited`. */
  const aclOf = (path: string) => {
    // .NET directly: Get-Acl's module may fail to load (it does on the GitHub Windows runner).
    const kind = statSync(path).isDirectory() ? 'Directory' : 'File';
    const script = `$a = (New-Object System.IO.${kind}Info('${path.replace(/'/g, "''")}')).GetAccessControl(); $a.AreAccessRulesProtected; $a.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) | ForEach-Object { "$($_.IdentityReference.Value)|$($_.AccessControlType)|$($_.IsInherited)" }; [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value`;
    const lines = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' }).trim().split(/\r?\n/);
    const me = lines.pop()!;
    return { me, protected: lines[0] === 'True', entries: lines.slice(1) };
  };

  it('gives the folder and the key an ACL that lets in this account alone, whatever the profile folder lets in', async () => {
    // The profile folder (here a stand-in) lets another account in, as some tools' entries do: Everyone, read.
    execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'icacls.exe'), [join(dir, '..'), '/grant', '*S-1-1-0:(OI)(CI)RX', '/q']);
    mkdirSync(dir);
    expect(aclOf(dir).entries.some((entry) => entry.startsWith('S-1-1-0|'))).toBe(true);

    await open();

    const folder = aclOf(dir);
    expect(folder.protected).toBe(true);
    expect(folder.entries).toEqual([`${folder.me}|Allow|False`]);
    const key = aclOf(join(dir, KEY_FILE));
    expect(key.entries.length).toBeGreaterThan(0);
    expect(key.entries.every((entry) => entry.startsWith(`${key.me}|Allow|`))).toBe(true);
  }, 30_000);

  it("doesn't start, and writes no key, when the folder's ACL can't be set", async () => {
    vi.stubEnv('SystemRoot', join(dir, '..', 'no-such-windows'));
    try {
      await expect(open()).rejects.toThrow();
    } finally {
      vi.unstubAllEnvs();
    }
    expect(existsSync(join(dir, KEY_FILE))).toBe(false);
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

describe('an Approval on the channel (#63)', () => {
  const NONCE = '0123456789abcdef0123456789abcdef';
  const ask = { hook: { session_id: 'abc', hook_event_name: 'PermissionRequest', tool_name: 'Write', nonce: NONCE } };
  let asked: { hook: Record<string, unknown>; reply: ApprovalReply }[];
  const openAsking = async () => {
    asked = [];
    channel = await startHookChannel(dir, (event) => reported.push(event), (hook, reply) => asked.push({ hook, reply }));
  };
  /** Sends `data` on one connection without ending it, and collects what comes back until the app closes it. */
  function hold(data: string) {
    const received: Buffer[] = [];
    const socket = connect(channel.endpoint, () => socket.write(data));
    socket.on('data', (chunk) => received.push(chunk));
    socket.on('error', () => {});
    const closed = new Promise<string>((resolve) => socket.on('close', () => resolve(Buffer.concat(received).toString('utf8'))));
    return { socket, closed };
  }

  it('keeps the connection open past the usual cap and sends the answer back, sealed for that request', async () => {
    await openAsking();
    const key = readKey(dir)!;
    const { closed } = hold(seal(key, ask));
    await expect.poll(() => asked).toHaveLength(1);
    expect(asked[0].hook).toEqual(ask.hook);
    await expect.poll(() => reported).toMatchObject([{ id: 'abc', status: 'needs-approval' }]);

    await new Promise((resolve) => setTimeout(resolve, CONNECTION_TIMEOUT_MS + 200));
    asked[0].reply.respond('allow');

    const answer = await closed;
    expect(unsealDecision(key, answer)).toEqual({ nonce: NONCE, answer: 'allow' });
    // Sealed for its purpose: it can't be passed off as an event, nor an event as it.
    expect(unseal(key, answer)).toBeNull();
    expect(unsealDecision(key, seal(key, ask))).toBeNull();
  }, 10_000);

  it('tells the app when the forwarder goes before an answer (the terminal answered, or it gave up)', async () => {
    await openAsking();
    const { socket } = hold(seal(readKey(dir)!, ask));
    await expect.poll(() => asked).toHaveLength(1);
    const gone = vi.fn();
    asked[0].reply.onGone(gone);

    socket.destroy();

    await expect.poll(() => gone.mock.calls.length).toBe(1);
    asked[0].reply.respond('allow'); // Too late: nothing to send to, and no error.
  });

  it('answers no decision as an empty answer, and the forwarder is not told it went', async () => {
    await openAsking();
    const key = readKey(dir)!;
    const { closed } = hold(seal(key, ask));
    await expect.poll(() => asked).toHaveLength(1);
    const gone = vi.fn();
    asked[0].reply.onGone(gone);

    asked[0].reply.respond(null);

    expect(unsealDecision(key, await closed)).toEqual({ nonce: NONCE, answer: null });
    expect(gone).not.toHaveBeenCalled();
  });

  it('sends one answer only, however often respond is called', async () => {
    await openAsking();
    const key = readKey(dir)!;
    const { closed } = hold(seal(key, ask));
    await expect.poll(() => asked).toHaveLength(1);

    asked[0].reply.respond('deny');
    asked[0].reply.respond('allow');
    asked[0].reply.respond(null);

    const lines = (await closed).split('\n').filter(Boolean);
    expect(lines).toHaveLength(1);
    expect(unsealDecision(key, lines[0])).toEqual({ nonce: NONCE, answer: 'deny' });
  });

  it('reads a request whose sealed line comes in two pieces, the newline only in the second', async () => {
    await openAsking();
    const sealed = seal(readKey(dir)!, ask);
    const socket = connect(channel.endpoint, () => {
      socket.write(sealed.slice(0, 20));
      setTimeout(() => socket.write(sealed.slice(20)), 100);
    });
    socket.on('error', () => {});

    await expect.poll(() => asked).toHaveLength(1);
    expect(asked[0].hook).toEqual(ask.hook);
    socket.destroy();
  });

  it('takes no decision with a malformed nonce or an answer outside the three and null', () => {
    const key = randomBytes(32);
    for (const decision of [
      { nonce: 'short', answer: 'allow' },
      { nonce: NONCE.toUpperCase(), answer: 'allow' },
      { nonce: NONCE, answer: 'yes' },
      { nonce: NONCE, answer: undefined },
      { nonce: NONCE },
    ]) {
      expect(unsealDecision(key, sealDecision(key, decision as never)), JSON.stringify(decision)).toBeNull();
    }
    expect(unsealDecision(key, sealDecision(key, { nonce: NONCE, answer: null }))).toEqual({ nonce: NONCE, answer: null });
    expect(unsealDecision(randomBytes(32), sealDecision(key, { nonce: NONCE, answer: 'allow' }))).toBeNull();
  });

  it('treats a request without a well-formed nonce as an event only, and closes at once', async () => {
    await openAsking();
    const { closed } = hold(seal(readKey(dir)!, { hook: { ...ask.hook, nonce: 'short' } }));

    expect(await closed).toBe('');
    expect(asked).toEqual([]);
    await expect.poll(() => reported).toHaveLength(1);
  });

  it('closes an Approval connection at its own cap, which outlasts the forwarder\'s wait', async () => {
    expect(APPROVAL_CONNECTION_MS).toBeGreaterThan(APPROVAL_WAIT_MS);
    await openAsking();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { closed } = hold(seal(readKey(dir)!, ask));
      let done = false;
      void closed.then(() => (done = true));
      await vi.waitFor(() => expect(asked).toHaveLength(1));
      await vi.advanceTimersByTimeAsync(APPROVAL_CONNECTION_MS - 1);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await vi.waitFor(() => expect(done).toBe(true));
    } finally {
      vi.useRealTimers();
    }
  });
});
