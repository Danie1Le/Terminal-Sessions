/**
 * The forwarder our Claude Code command hooks run (#65, ADR 0003): the app's own executable started
 * with HOOK_FLAG. Claude Code hands it the whole hook payload on stdin (the prompt, tool input and
 * output, the reply); it keeps only what Status needs, seals it, and sends it to the running app
 * over its hook channel (hook-channel.ts). It never fails, and holds up the Code session only
 * briefly: when the app isn't running (Quit deletes the key) it finds no key and is done at once,
 * and once stdin has ended every path ends in exit code 0 within FORWARD_DEADLINE_MS. Reading stdin
 * comes first and has no timer of its own: Claude Code closes it at once, and the hook's own
 * timeout covers a stdin that never ends.
 */
import { readSync, writeSync } from 'node:fs';
import { connect } from 'node:net';
import { firstLineOf } from './hook-adapter';
import { channelEndpoint, readKey, seal, type HookMessage } from './hook-channel';
import { folderName } from '../shared/folder-name';
import { isObject } from '../shared/is-object';

/** The argument that makes the app's executable act as the forwarder; the channel folder follows it. */
export const HOOK_FLAG = '--terminal-sessions-hook';
/** How long the forwarder waits for the app's channel to answer the connection. */
export const CONNECT_TIMEOUT_MS = 500;
/**
 * The forwarder is done by now, sent or not, counted from the end of stdin. Only a channel that
 * accepts the connection and never takes the message runs into it: another account's pipe on the
 * name of an app that crashed, whose key was left behind (ADR 0003).
 */
export const FORWARD_DEADLINE_MS = 2_000;
/**
 * The Claude Code environment variable that holds a Code session's Remote Control id while
 * Remote Control is connected (code.claude.com/docs/en/env-vars, v2.1.199+); hook commands get it.
 */
const BRIDGE_SESSION_ENV = 'CLAUDE_CODE_BRIDGE_SESSION_ID';
/** Longest text kept from any one field; the adapter cuts names and lines shorter still. */
export const FIELD_MAX = 500;

/** Largest hook payload read from stdin; PostToolUse carries whole tool output. A larger one is skipped. */
export const MAX_INPUT_BYTES = 16 * 1024 * 1024;

/** A Claude Code command hook, in exec form: `command` is spawned with `args` directly, with no shell. */
export interface ForwarderCommand {
  command: string;
  args: string[];
}

/**
 * The command hook that runs the forwarder for channel folder `dir`: this app's executable
 * (`execPath`), given its entry script first when it runs from a checkout (`electron <script>`;
 * null when packaged), then HOOK_FLAG and the folder. Exec form needs no shell, so no quoting rules
 * of Git Bash, PowerShell or sh apply (ADR 0003).
 */
export function forwarderCommand(execPath: string, entryScript: string | null, dir: string): ForwarderCommand {
  return { command: execPath, args: [...(entryScript ? [entryScript] : []), HOOK_FLAG, dir] };
}

/** The channel folder in a forwarder's command line, or null if it has none. */
export function channelFolderOf(argv: string[]): string | null {
  const at = argv.indexOf(HOOK_FLAG);
  return at >= 0 && at + 1 < argv.length ? argv[at + 1] : null;
}

/**
 * The forwarder's whole run (main.ts calls it for HOOK_FLAG, before anything else starts): prints
 * an empty JSON object, which Claude Code reads as "no decision, no context" (Electron on Windows
 * prints a newline of its own at start, which alone would read as plain-text output), then reads
 * the payload from stdin and forwards it. Resolves when done; the caller exits with code 0.
 */
export async function runForwarder(argv: string[], env: NodeJS.ProcessEnv): Promise<void> {
  try {
    writeSync(1, '{}');
  } catch {
    // Nobody reads stdout (a hand run with it closed): nothing to tell.
  }
  const dir = channelFolderOf(argv);
  const input = readInput();
  if (dir && input !== null) await forwardHook(input, dir, env);
}

/**
 * All of stdin as text, or null if it is over MAX_INPUT_BYTES or can't be read. Synchronous: in
 * Electron's main process on Windows `process.stdin` never sees a piped stdin, reading fd 0 does.
 */
export function readInput(): string | null {
  const chunks: Buffer[] = [];
  const buffer = Buffer.alloc(64 * 1024);
  let size = 0;
  try {
    for (let read; (read = readSync(0, buffer)) > 0; ) {
      size += read;
      if (size <= MAX_INPUT_BYTES) chunks.push(Buffer.from(buffer.subarray(0, read)));
    }
  } catch (error) {
    // Windows reports the end of a pipe as EOF instead of a zero-byte read.
    if ((error as NodeJS.ErrnoException).code !== 'EOF') return null;
  }
  return size <= MAX_INPUT_BYTES ? Buffer.concat(chunks).toString('utf8') : null;
}

/**
 * What a hook payload says that Status needs, and nothing else: which Code session, which event,
 * the kind of notification, the reply's first line, and the Code session's title or folder name (not
 * its path). Unknown and private fields (the prompt, tool input and output, the transcript path)
 * stay behind.
 */
export function statusFields(hook: unknown): Record<string, string> | null {
  if (!isObject(hook)) return null;
  const text = (value: unknown) => (typeof value === 'string' ? value.slice(0, FIELD_MAX) : undefined);
  const fields = {
    session_id: text(hook.session_id),
    hook_event_name: text(hook.hook_event_name),
    notification_type: text(hook.notification_type),
    source: text(hook.source),
    session_title: text(hook.session_title),
    cwd: typeof hook.cwd === 'string' ? folderName(hook.cwd)?.slice(0, FIELD_MAX) : undefined,
    last_assistant_message: firstLineOf(hook.last_assistant_message),
  };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Record<string, string>;
}

/**
 * Sends the Status in hook payload `input` (Claude Code's stdin) to the app whose channel folder is
 * `dir`, with the Remote Control id from `env` (#8). Resolves once it is sent, or as soon as it
 * can't be (no app, a malformed payload, a channel that doesn't answer); never rejects.
 */
export function forwardHook(input: string, dir: string, env: NodeJS.ProcessEnv): Promise<void> {
  const key = readKey(dir); // None: the app has never run with this folder.
  if (!key) return Promise.resolve();
  let fields: Record<string, string> | null;
  try {
    fields = statusFields(JSON.parse(input));
  } catch {
    return Promise.resolve();
  }
  if (!fields) return Promise.resolve();

  const codeSessionPageId = env[BRIDGE_SESSION_ENV];
  const message: HookMessage = { hook: fields, ...(codeSessionPageId && { codeSessionPageId: codeSessionPageId.slice(0, FIELD_MAX) }) };
  return new Promise((resolve) => {
    const socket = connect(channelEndpoint(dir, key));
    const done = () => {
      clearTimeout(connecting);
      clearTimeout(deadline);
      socket.destroy();
      resolve();
    };
    const connecting = setTimeout(done, CONNECT_TIMEOUT_MS);
    const deadline = setTimeout(done, FORWARD_DEADLINE_MS);
    // Done once the message is handed to the OS, so a channel that takes it and never closes can't
    // hold the hook up. One that never takes it (another account's pipe, with no buffer, on the name
    // of an app that crashed) holds it until the deadline. An error means no app.
    socket.on('connect', () => {
      clearTimeout(connecting);
      socket.end(seal(key, message), done);
    });
    socket.on('close', done);
    socket.on('error', done);
  });
}
