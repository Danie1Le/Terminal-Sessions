/**
 * The forwarder our Claude Code and Codex (#149) command hooks run (#65, ADR 0003): the app's own executable started
 * with HOOK_FLAG. The Provider hands it the whole hook payload on stdin (the prompt, tool input and
 * output, the reply); it keeps only what Status needs, seals it, and sends it to the running app
 * over its hook channel (hook-channel.ts). It never fails, and holds up the Code session only
 * briefly: when the app isn't running (Quit deletes the key) it finds no key and is done at once,
 * and once stdin has ended every path ends in exit code 0 within FORWARD_DEADLINE_MS. Reading stdin
 * comes first and has no timer of its own: Claude Code closes it at once, and the hook's own
 * timeout covers a stdin that never ends.
 */
import { createHash, randomBytes } from 'node:crypto';
import { readSync, writeSync } from 'node:fs';
import { connect } from 'node:net';
import { isReplyMarker, REPLY_MARKER_ENV } from '../shared/reply-marker';
import { channelEndpoint, readKey, seal, unsealDecision } from './hook-channel';
import { previewOf } from '../providers/entries';
import { folderName } from '../shared/folder-name';
import { alwaysRule, approvalOutput, APPROVAL_WAIT_MS, REASON_MAX, ruleText, toolInputText, type ApprovalAnswer, type PermissionRule } from '../shared/approval';
import type { ApprovalField, StatusField } from '../shared/hook-fields';
import { isTerminalEntrypoint } from '../shared/entrypoint';
import { isObject } from '../shared/is-object';
import { CLAUDE_CODE } from '../shared/provider-keys';

/** The argument that makes the app's executable act as the forwarder; the channel folder follows it. */
export const HOOK_FLAG = '--terminal-sessions-hook';
/**
 * The argument naming the Provider whose hook entry ran the forwarder (#149); its key follows. Entries
 * without it are Claude Code's, as every version before Codex hooks installed them.
 */
export const PROVIDER_FLAG = '--provider';
/** How long the forwarder waits for the app's channel to answer the connection. */
export const CONNECT_TIMEOUT_MS = 500;
/**
 * The forwarder is done by now, sent or not, counted from the end of stdin. Only a channel that
 * accepts the connection and never takes the message runs into it: another account's pipe on the
 * name of an app that crashed, whose key was left behind (ADR 0003).
 */
export const FORWARD_DEADLINE_MS = 2_000;
/** Longest text kept from any one field; the adapter cuts names and lines shorter still. */
const FIELD_MAX = 500;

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

/** What follows `flag` in a forwarder's command line, or null if nothing does. */
function argAfter(argv: string[], flag: string): string | null {
  const at = argv.indexOf(flag);
  return at >= 0 && at + 1 < argv.length ? argv[at + 1] : null;
}

/** The channel folder in a forwarder's command line, or null if it has none. */
export const channelFolderOf = (argv: string[]): string | null => argAfter(argv, HOOK_FLAG);

/**
 * The forwarder's whole run (main.ts calls it for HOOK_FLAG, before anything else starts): reads the
 * payload from stdin. An Approval (PermissionRequest) waits for the Peek's answer and prints it
 * (askApproval, #63). Anything else prints an empty JSON object, which Claude Code reads as "no
 * decision, no context" (Electron on Windows prints a newline of its own at start, which alone
 * would read as plain-text output), and is forwarded. Resolves when done; the caller exits with code 0.
 */
export async function runForwarder(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const dir = channelFolderOf(argv);
  const provider = argAfter(argv, PROVIDER_FLAG) ?? CLAUDE_CODE;
  const input = readInput();
  const hook = dir && input !== null ? parsed(input) : null;
  // Only a Claude Code session run in a terminal is answered from the Peek, so another's is never
  // held (#63 ruling). Codex's own dialog answers its Approvals (#149): its hook only reports them.
  const entrypoint = env[ENTRYPOINT_ENV];
  const approval = provider === CLAUDE_CODE && hook?.hook_event_name === 'PermissionRequest' && (entrypoint === undefined || isTerminalEntrypoint(entrypoint));
  print(approval ? await askApproval(hook, dir!, env) : '{}');
  if (dir && input !== null && !approval) await forwardHook(input, dir, provider);
}

/** Writes `text` to stdout, for Claude Code to read. */
function print(text: string) {
  try {
    writeSync(1, text);
  } catch {
    // Nobody reads stdout (a hand run with it closed): nothing to tell.
  }
}

/** The JSON object `input` holds, or null. */
function parsed(input: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(input);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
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

/** The fields `fields` holds that are there, as text. */
const present = <K extends string>(fields: Record<K, string | undefined>) =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Partial<Record<K, string>>;

/**
 * What a hook payload says that Status needs (STATUS_FIELDS), and nothing else: which Code session,
 * which event, the kind of notification, the tool a PostToolUse ran, the reply's first sentences,
 * 240 characters at most, and the Code session's title or folder name (not its path). Unknown and
 * private fields (the prompt, tool input and output, the transcript path) stay behind. From the
 * forwarder's own `env`, not the payload: the marker of a reply the app started (#62), if this hook
 * runs under one.
 */
export function statusFields(hook: unknown, env: NodeJS.ProcessEnv = process.env): Partial<Record<StatusField, string>> | null {
  if (!isObject(hook)) return null;
  const text = (value: unknown) => (typeof value === 'string' ? value.slice(0, FIELD_MAX) : undefined);
  return present<Exclude<StatusField, 'provider'>>({ // The provider is the command line's (forwardHook).
    session_id: text(hook.session_id),
    hook_event_name: text(hook.hook_event_name),
    notification_type: text(hook.notification_type),
    source: text(hook.source),
    session_title: text(hook.session_title),
    cwd: typeof hook.cwd === 'string' ? folderName(hook.cwd)?.slice(0, FIELD_MAX) : undefined,
    last_assistant_message: previewOf(hook.last_assistant_message),
    tool_name: text(hook.tool_name),
    tool_call: isObject(hook.tool_input) ? toolCall(hook.tool_name, hook.tool_input) : undefined,
    reply_marker: isReplyMarker(env[REPLY_MARKER_ENV]) ? env[REPLY_MARKER_ENV] : undefined,
  });
}

/** STATUS_FIELDS' `tool_call`: the same for a PermissionRequest and the PostToolUse of that call. */
function toolCall(tool: unknown, input: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify([tool, input])).digest('hex').slice(0, 16);
}

/** The variable Claude Code sets to say who runs it (`cli`, `sdk-cli`, `claude-desktop`, ...), which its hooks inherit. */
const ENTRYPOINT_ENV = 'CLAUDE_CODE_ENTRYPOINT';

/**
 * What a PermissionRequest sends the app on top of its Status fields (APPROVAL_FIELDS, #63): what
 * the Agent wants to run as text (toolInputText, cut to INPUT_MAX), why if the payload says, the
 * rule Always would add (`rule`, from alwaysRule, so the user sees exactly the rule it adds), who
 * runs the session (from the forwarder's own environment) and the request's one-time `nonce`.
 */
function approvalFields(hook: Record<string, unknown>, rule: PermissionRule | null, nonce: string, env: NodeJS.ProcessEnv = process.env) {
  const tool = typeof hook.tool_name === 'string' ? hook.tool_name : '';
  const input = isObject(hook.tool_input) ? hook.tool_input : undefined;
  const reason = [hook.reason, input?.description].find((value) => typeof value === 'string' && value.trim() !== '') as string | undefined;
  const entrypoint = env[ENTRYPOINT_ENV];
  return {
    ...statusFields(hook, env),
    ...present<ApprovalField>({
      tool_input: toolInputText(tool, hook.tool_input),
      reason: reason?.slice(0, REASON_MAX),
      rule: rule ? ruleText(rule) : undefined,
      entrypoint: typeof entrypoint === 'string' ? entrypoint.slice(0, 64) : undefined,
      nonce,
    }),
    provider: CLAUDE_CODE, // Only Claude Code's Approvals are asked (runForwarder).
  };
}

/**
 * Most a forwarder reads back while it waits: a sealed decision line is under 200 bytes. A program
 * holding the pipe's name after a crash can't forge one, but could stream bytes with no newline for
 * the whole wait; past this the forwarder gives up with no decision.
 */
export const MAX_DECISION_BYTES = 4096;

/**
 * The answer to the Approval in PermissionRequest payload `hook`, as our hook prints it
 * (approvalOutput): sent to the app whose channel folder is `dir`, then waited for on the same
 * connection, at most APPROVAL_WAIT_MS, so a wait never turns into Claude Code's own timeout (in
 * `claude -p` a Deny). No decision (`{}`, Claude Code asks as it would without us) at once when the
 * app isn't running or the channel fails or closes, and for any answer not sealed for this request.
 * Always adds the rule this forwarder made from the payload, never one the app names. Never rejects.
 */
export function askApproval(hook: Record<string, unknown>, dir: string, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const key = readKey(dir);
  if (!key || typeof hook.tool_name !== 'string') return Promise.resolve(approvalOutput(null, null));
  const rule = alwaysRule(hook.tool_name, hook.tool_input);
  const nonce = randomBytes(16).toString('hex');

  return new Promise((resolve) => {
    const socket = connect(channelEndpoint(dir, key));
    const received: Buffer[] = [];
    let size = 0;
    const done = (answer: ApprovalAnswer | null) => {
      clearTimeout(connecting);
      clearTimeout(deadline);
      socket.destroy();
      resolve(approvalOutput(answer, rule));
    };
    const connecting = setTimeout(() => done(null), CONNECT_TIMEOUT_MS);
    const deadline = setTimeout(() => done(null), APPROVAL_WAIT_MS);
    socket.on('connect', () => {
      clearTimeout(connecting);
      socket.write(seal(key, { hook: approvalFields(hook, rule, nonce, env) }));
    });
    socket.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_DECISION_BYTES) return done(null);
      received.push(chunk);
      if (!chunk.includes(0x0a)) return;
      const decision = unsealDecision(key, Buffer.concat(received).toString('utf8'));
      done(decision?.nonce === nonce ? decision.answer : null);
    });
    socket.on('close', () => done(null));
    socket.on('error', () => done(null));
  });
}

/**
 * Sends the Status in hook payload `input` (Claude Code's stdin) to the app whose channel folder is
 * `dir`. Resolves once it is sent, or as soon as it can't be (no app, a malformed payload, a channel
 * that doesn't answer); never rejects.
 */
export function forwardHook(input: string, dir: string, provider = CLAUDE_CODE): Promise<void> {
  const key = readKey(dir); // None: the app has never run with this folder.
  if (!key) return Promise.resolve();
  let fields: Record<string, string> | null;
  try {
    fields = statusFields(JSON.parse(input));
  } catch {
    return Promise.resolve();
  }
  if (!fields) return Promise.resolve();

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
      socket.end(seal(key, { hook: { ...fields, provider: provider.slice(0, FIELD_MAX) } }), done);
    });
    socket.on('close', done);
    socket.on('error', done);
  });
}
