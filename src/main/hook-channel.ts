/**
 * The channel Claude Code hook events reach the app on (#65, ADR 0003). Our command hook runs the
 * forwarder (hook-forwarder.ts), which seals what Status needs and sends it here; the app checks
 * the seal, runs it through the hook adapter, and passes on any event it yields.
 *
 * Who can use it:
 * - Only this account can open it: on macOS and Linux a Unix socket in a folder only this account
 *   can enter (0700); on Windows a named pipe, whose default ACL lets other accounts read but never
 *   write (Node can't narrow it further).
 * - Pipe names are global on Windows and any account can create one first, so the channel can't
 *   prove itself by name. Every message is sealed instead (AES-256-GCM) with a key that only this
 *   account can read, made afresh at each start. On Windows the folder that holds it gets an ACL of
 *   its own before the key is written: inheritance removed, this account alone granted (the profile
 *   folder's inherited entries may let other accounts in). A program squatting on the name gets
 *   ciphertext it can't read, and anything not sealed with the key is dropped. The pipe's name comes
 *   from the key, so nobody can create the next one ahead of the app.
 * - The key is deleted on close (Quit), so a forwarder run while the app is down finds no key and
 *   sends nothing. Only a crash leaves it behind, until the next start replaces it.
 * - Other programs running as the user can read the key and post fake Status, as before (#6): they
 *   can light the Indicator, and a fake SessionStart then SessionEnd offers the Peek's reply box for
 *   a session another process holds, where a reply would fork its transcript (#62). Such a program
 *   could run `claude` itself.
 *
 * One connection carries one message from the forwarder, then the app closes it. An Approval (#63)
 * is the exception: its forwarder waits on the connection, and the app sends the user's answer back
 * on it, sealed for that purpose and naming the request's one-time nonce, so neither an event nor an
 * answer to another request can pass for it (#63; ADR 0003 records it with the threat model).
 */
import { execFile } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { writeFileAtomic } from './atomic-write';
import { eventFromHook, type HookEvent } from './hook-adapter';
import { APPROVAL_WAIT_MS, isApprovalAnswer, isApprovalId, type ApprovalAnswer } from '../shared/approval';
import { isObject } from '../shared/is-object';

/** The file in the channel folder that holds the key, as hex. */
export const KEY_FILE = 'key';
/** Largest sealed message read; a Status message is well under 2 KiB, an Approval's tool input at most INPUT_MAX characters. */
export const MAX_MESSAGE_BYTES = 256 * 1024;
/** How long a connection may stay open, idle or not; the forwarder sends one short message at once. */
export const CONNECTION_TIMEOUT_MS = 2_000;
/** Says what a sealed message is for, so the app's answer on the same connection can't be passed off as an event, nor an event as it. */
const EVENT_PURPOSE = Buffer.from('terminal-sessions hook event v1');
const DECISION_PURPOSE = Buffer.from('terminal-sessions approval decision v1');
/**
 * How long a connection carrying an Approval may stay open (#63): past the forwarder's own wait
 * (APPROVAL_WAIT_MS), which ends it first; this only frees a connection whose forwarder hung.
 */
export const APPROVAL_CONNECTION_MS = APPROVAL_WAIT_MS + 10_000;
/** The one-time value a forwarder's Approval request carries, which the answer must name: 32 hex digits. */
const isNonce = isApprovalId;

/** The app's answer to one Approval request, sent back on its connection (#63). */
export interface Decision {
  /** The request's own nonce: an answer sealed for another request is no answer to this one. */
  nonce: string;
  /** Null: no decision, Claude Code asks as it would without us. */
  answer: ApprovalAnswer | null;
}

/** How the app answers one Approval request while its forwarder waits on the connection. */
export interface ApprovalReply {
  /** Sends the answer, once, and closes the connection. Nothing after the forwarder went. */
  respond(answer: ApprovalAnswer | null): void;
  /** Calls `listener` if the forwarder goes before an answer: the terminal answered first, or it gave up. */
  onGone(listener: () => void): void;
}

/** A running hook channel. */
export interface HookChannel {
  /** The socket path or pipe name it listens on. */
  endpoint: string;
  close(): void;
}

/** What a sealed message carries: the hook payload, trimmed to what Status needs (hook-forwarder.ts). */
export interface HookMessage {
  hook: Record<string, unknown>;
}

/**
 * Where the channel for `key` listens: a socket in the channel folder `dir`, or on Windows a pipe
 * named after the key (pipe names are global there, so the folder can't hold it).
 */
export function channelEndpoint(dir: string, key: Buffer): string {
  if (process.platform !== 'win32') return join(dir, 'hooks.sock');
  return `\\\\.\\pipe\\terminal-sessions-${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
}

/** AES-256-GCM's nonce and tag sizes: a sealed message is the IV, then the tag, then the ciphertext. */
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** `message` sealed with `key` for `purpose`: one line of base64 (IV, tag, ciphertext). */
function sealFor(purpose: Buffer, key: Buffer, message: object): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(purpose);
  const data = Buffer.concat([cipher.update(JSON.stringify(message), 'utf8'), cipher.final()]);
  return `${Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')}\n`;
}

/** The JSON `text` holds, or null unless it was sealed with `key` for `purpose`. Never throws. */
function unsealFor(purpose: Buffer, key: Buffer, text: string): unknown {
  try {
    const bytes = Buffer.from(text.trim(), 'base64');
    if (bytes.length < IV_BYTES + TAG_BYTES) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, IV_BYTES)).setAAD(purpose);
    decipher.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8'));
  } catch {
    return null;
  }
}

/** `message` sealed with `key`, as the forwarder sends it: one line of base64 (IV, tag, ciphertext). */
export const seal = (key: Buffer, message: HookMessage) => sealFor(EVENT_PURPOSE, key, message);

/** The message `text` holds, or null unless it was sealed with `key` and holds a message. Never throws. */
export function unseal(key: Buffer, text: string): HookMessage | null {
  const message = unsealFor(EVENT_PURPOSE, key, text);
  return isObject(message) && isObject(message.hook) ? { hook: message.hook } : null;
}

/** `decision` sealed with `key`, as the app sends it back to a forwarder waiting on an Approval. */
export const sealDecision = (key: Buffer, decision: Decision) => sealFor(DECISION_PURPOSE, key, decision);

/** The Decision `text` holds, or null unless it was sealed with `key` as one. Never throws. */
export function unsealDecision(key: Buffer, text: string): Decision | null {
  const decision = unsealFor(DECISION_PURPOSE, key, text);
  if (!isObject(decision) || !isNonce(decision.nonce)) return null;
  if (decision.answer !== null && !isApprovalAnswer(decision.answer)) return null;
  return { nonce: decision.nonce, answer: decision.answer };
}

/**
 * Reads the key the app made at its last start from channel folder `dir`, or null if there is none
 * to read, or the folder isn't this account's alone: the forwarder then never seals with a key, or
 * sends to a socket, that someone else put there (#65).
 */
export function readKey(dir: string): Buffer | null {
  try {
    if (!ownFolder(dir)) return null;
    const hex = readFileSync(join(dir, KEY_FILE), 'utf8').trim();
    return /^[0-9a-f]{64}$/.test(hex) ? Buffer.from(hex, 'hex') : null;
  } catch {
    return null;
  }
}

/**
 * Opens the channel in folder `dir` with a fresh key and calls `onEvent` with each event a hook
 * reports, and the fields the forwarder sent. A PermissionRequest that carries a nonce is an
 * Approval its forwarder waits on (#63): `onApproval`, if given, gets it with the way to answer, and
 * the connection stays open until then (APPROVAL_CONNECTION_MS at most). Rejects with the reason
 * instead of starting (the folder isn't this account's alone, or the endpoint is taken).
 */
export async function startHookChannel(
  dir: string,
  onEvent: (event: HookEvent, hook: Record<string, unknown>) => void,
  onApproval?: (hook: Record<string, unknown>, reply: ApprovalReply) => void,
): Promise<HookChannel> {
  await privateFolder(dir);
  const key = randomBytes(32);
  const keyFile = join(dir, KEY_FILE);
  writeFileAtomic(keyFile, key.toString('hex'), 0o600);
  const endpoint = channelEndpoint(dir, key);
  // A socket left by a crash would block the bind; nobody else can have put one in this folder.
  if (process.platform !== 'win32') rmSync(endpoint, { force: true });

  const server = createServer((socket) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let read = false;
    // A cap, not an idle timeout: a client trickling a byte at a time can't keep it open either.
    let cap = setTimeout(() => socket.destroy(), CONNECTION_TIMEOUT_MS);
    const gone: (() => void)[] = [];
    let answered = false;
    socket.on('close', () => {
      clearTimeout(cap);
      if (!answered) gone.forEach((listener) => listener());
    });

    /** The message is in: one sealed line (the forwarder ends it with a newline, or ends the connection). */
    function message() {
      if (read) return;
      read = true;
      const hook = unseal(key, Buffer.concat(chunks).toString('utf8'))?.hook;
      const event = hook && eventFromHook(hook);
      if (hook && event) onEvent(event, hook);
      if (!hook || !onApproval || hook.hook_event_name !== 'PermissionRequest' || !isNonce(hook.nonce)) return void socket.end();
      // An Approval: the forwarder waits for the answer on this connection.
      const nonce = hook.nonce;
      clearTimeout(cap);
      cap = setTimeout(() => socket.destroy(), APPROVAL_CONNECTION_MS);
      onApproval(hook, {
        respond(answer) {
          if (answered || socket.destroyed) return;
          answered = true;
          socket.end(sealDecision(key, { nonce, answer }));
        },
        onGone: (listener) => void gone.push(listener),
      });
    }
    socket.on('data', (chunk: Buffer) => {
      if (read) return; // Nothing more is read after the message.
      size += chunk.length;
      if (size > MAX_MESSAGE_BYTES) return void socket.destroy();
      chunks.push(chunk);
      if (chunk.includes(0x0a)) message();
    });
    socket.on('end', () => {
      message();
    });
    // A forwarder that hangs up mid-message: nothing to do, and the channel keeps running.
    socket.on('error', () => {});
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(endpoint, () => {
      server.off('error', reject);
      resolve();
    });
  });
  return {
    endpoint,
    close: () => {
      server.close();
      // Only this start's key: a forwarder run after Quit then finds none and sends nothing (ADR 0003).
      try {
        if (readFileSync(keyFile, 'utf8') === key.toString('hex')) rmSync(keyFile, { force: true });
      } catch {
        // Already gone, or held open by a forwarder reading it: the next start replaces it.
      }
    },
  };
}

/**
 * Whether `dir` is a folder of this account alone: a real folder (not a link to one) and, on macOS
 * and Linux, owned by this account and closed to others. On Windows the forwarder doesn't read the
 * ACL back: Node has no API for it, and running icacls on every hook would add a process start to
 * every tool call. The app sets the ACL before it writes each key (privateFolder; ADR 0003).
 */
function ownFolder(dir: string): boolean {
  const stat = lstatSync(dir);
  if (process.platform === 'win32') return stat.isDirectory();
  return stat.isDirectory() && stat.uid === process.getuid!() && (stat.mode & 0o077) === 0;
}

/**
 * Makes `dir` a folder only this account can enter, or rejects with why it can't be: a link to a
 * folder is refused (it may lead somewhere others can reach). macOS and Linux: owned by this
 * account, mode 0700. Windows: an explicit ACL, below.
 */
async function privateFolder(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || (process.platform !== 'win32' && stat.uid !== process.getuid!())) {
    throw new Error(`${dir} is not a folder of this account`);
  }
  if (process.platform === 'win32') await ownerOnlyAcl(dir);
  else chmodSync(dir, 0o700); // An older folder may have been made with wider permissions.
}

const run = promisify(execFile);

/**
 * Gives Windows folder `dir` an ACL that lets in this account alone: inherited entries removed (the
 * profile folder's may include other accounts), this account's SID granted full control, inherited
 * by the files made in it. The system tools run from System32 by full path, with an argument list
 * and no shell; the grant is by SID, never by a name another account could share. Rejects if
 * either fails.
 */
async function ownerOnlyAcl(dir: string) {
  const system32 = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  const options = { windowsHide: true, encoding: 'utf8' } as const;
  const { stdout } = await run(join(system32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], options);
  const sid = /"(S-1-\d+(?:-\d+)+)"\s*$/.exec(stdout)?.[1];
  if (!sid) throw new Error("Couldn't read this account's SID from whoami");
  await run(join(system32, 'icacls.exe'), [dir, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`, '/q'], options);
}
