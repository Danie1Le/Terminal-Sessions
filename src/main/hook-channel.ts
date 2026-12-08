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
 *   account can read, made afresh at each start. A program squatting on the name gets ciphertext it
 *   can't read, and anything not sealed with the key is dropped. The pipe's name comes from the key,
 *   so nobody can create the next one ahead of the app.
 * - Other programs running as the user can read the key and post fake Status, as before (#6): the
 *   worst they can do is light the Indicator.
 *
 * One connection carries one message from the forwarder, then the app closes it. The connection is
 * two-way, so a later ticket (#63, Approvals from the Peek) can send a sealed decision back on it.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { writeFileAtomic } from './atomic-write';
import { eventFromHook, type HookEvent } from './hook-adapter';
import { isObject } from '../shared/is-object';

/** The file in the channel folder that holds the key, as hex. */
export const KEY_FILE = 'key';
/** Largest sealed message read; one Status message is well under 2 KiB. */
export const MAX_MESSAGE_BYTES = 64 * 1024;
/** How long a connection may stay open; the forwarder sends one short message at once. */
const CONNECTION_TIMEOUT_MS = 2_000;
/** Says what a sealed message is for, so a later reply on the same connection can't be passed off as an event. */
const EVENT_PURPOSE = Buffer.from('terminal-sessions hook event v1');

/** A running hook channel. */
export interface HookChannel {
  /** The socket path or pipe name it listens on. */
  endpoint: string;
  close(): void;
}

/** What a sealed message carries: the trimmed hook payload, and the Remote Control id if the forwarder had one (#8). */
export interface HookMessage {
  hook: Record<string, unknown>;
  codeSessionPageId?: string;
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

/** `message` sealed with `key`: one line of base64 (IV, tag, ciphertext). */
export function seal(key: Buffer, message: HookMessage): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(EVENT_PURPOSE);
  const data = Buffer.concat([cipher.update(JSON.stringify(message), 'utf8'), cipher.final()]);
  return `${Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')}\n`;
}

/** The message `text` holds, or null unless it was sealed with `key` and holds a message. Never throws. */
export function unseal(key: Buffer, text: string): HookMessage | null {
  try {
    const bytes = Buffer.from(text.trim(), 'base64');
    if (bytes.length < IV_BYTES + TAG_BYTES) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, IV_BYTES)).setAAD(EVENT_PURPOSE);
    decipher.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    const message: unknown = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8'));
    if (!isObject(message) || !isObject(message.hook)) return null;
    const { hook, codeSessionPageId } = message;
    return { hook, ...(typeof codeSessionPageId === 'string' && { codeSessionPageId }) };
  } catch {
    return null;
  }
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
 * reports. Rejects with the reason instead of starting (the folder isn't this account's alone, or
 * the endpoint is taken).
 */
export async function startHookChannel(dir: string, onEvent: (event: HookEvent) => void): Promise<HookChannel> {
  privateFolder(dir);
  const key = randomBytes(32);
  writeFileAtomic(join(dir, KEY_FILE), key.toString('hex'), 0o600);
  const endpoint = channelEndpoint(dir, key);
  // A socket left by a crash would block the bind; nobody else can have put one in this folder.
  if (process.platform !== 'win32') rmSync(endpoint, { force: true });

  const server = createServer((socket) => {
    const chunks: Buffer[] = [];
    let size = 0;
    socket.setTimeout(CONNECTION_TIMEOUT_MS, () => socket.destroy());
    socket.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_MESSAGE_BYTES) return void socket.destroy();
      chunks.push(chunk);
    });
    socket.on('end', () => {
      socket.end();
      const message = unseal(key, Buffer.concat(chunks).toString('utf8'));
      const event = message && eventFromHook(message.hook, message.codeSessionPageId);
      if (event) onEvent(event);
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
  return { endpoint, close: () => server.close() };
}

/**
 * Whether `dir` is a folder of this account alone. Always true on Windows, where the pipe name
 * comes from the key and the messages are sealed (ADR 0003).
 */
function ownFolder(dir: string): boolean {
  if (process.platform === 'win32') return true;
  const stat = lstatSync(dir);
  return stat.isDirectory() && stat.uid === process.getuid!() && (stat.mode & 0o077) === 0;
}

/**
 * Makes `dir` a folder only this account can enter, or throws why it can't be. On Windows the
 * folder sits in the user's profile, which other accounts can't read, and holds only the key.
 */
function privateFolder(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') return;
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid!()) throw new Error(`${dir} is not a folder of this account`);
  chmodSync(dir, 0o700); // An older folder may have been made with wider permissions.
}
