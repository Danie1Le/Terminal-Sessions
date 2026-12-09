/**
 * The Claude Code runner (spec #54): runs one headless turn of the unmodified `claude` CLI on the
 * user's own subscription and reads its stream-json answer: a reply to a Code session,
 * `claude -p --resume <id>` (#62), or a new session's first turn, `claude -p --session-id <id>`
 * (#64). Never the Agent SDK, never an endpoint of its own.
 *
 * Started from an argument list with a fixed executable path, never through a shell: `shell: false`,
 * so nothing in a message, an id or a folder is ever parsed as a command. The message itself goes
 * on stdin, not in the arguments: it can't be read as an option whatever it starts with, it isn't capped by the
 * command line's length (32 767 characters on Windows), and other programs listing processes don't
 * see it.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { join, posix, win32 } from 'node:path';
import { parse, threadItems } from './claude-code-entries';
import type { ThreadItem } from './provider';
import { isReplyMarker, REPLY_MARKER_ENV } from '../shared/reply-marker';

/** A program to run: an executable and the arguments that go before ours. */
export interface ClaudeCommand {
  command: string;
  args: string[];
}

/** Print mode, streamed as JSON (which -p needs --verbose for). */
const STREAMED = ['--output-format', 'stream-json', '--verbose'];
/** The arguments of a reply to session `id` (#62). */
export const replyArgs = (id: string) => ['-p', '--resume', id, ...STREAMED];
/** The arguments of a new session's first turn, under the id `id` the app made for it (#64 ruling). */
export const startArgs = (id: string) => ['-p', '--session-id', id, ...STREAMED];

/**
 * The CLAUDE_CODE_* variables a user sets to configure Claude Code (code.claude.com/docs,
 * "Environment variables"), which a reply keeps.
 */
const USER_SET = new Set([
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_SKIP_BEDROCK_AUTH',
  'CLAUDE_CODE_SKIP_VERTEX_AUTH',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_API_KEY_HELPER_TTL_MS',
  'CLAUDE_CODE_CLIENT_CERT',
  'CLAUDE_CODE_CLIENT_KEY',
  'CLAUDE_CODE_CLIENT_KEY_PASSPHRASE',
  'CLAUDE_CODE_GIT_BASH_PATH',
  'CLAUDE_CODE_SHELL',
  'CLAUDE_CODE_SHELL_PREFIX',
  'CLAUDE_CODE_MAX_OUTPUT_TOKENS',
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
]);

/**
 * Whether `name` is a variable that a program running Claude Code (the desktop app, an IDE) sets for the processes it starts, which a
 * `claude` started from the app would inherit if the app itself was started from inside a Code
 * session (a terminal in the desktop app, say): that program's session id, its messaging socket and
 * token, a child-session mark (transcript saving off), its entrypoint (the stamp on the session's lines). The
 * reply is a fresh run of the user's own `claude`, as a new terminal would start it.
 */
const inherited = (name: string) =>
  name === 'CLAUDECODE' || name === 'CLAUDE_PID' || name === 'CLAUDE_EFFORT' || name.startsWith('CLAUDE_AGENT_SDK_') || (name.startsWith('CLAUDE_CODE_') && !USER_SET.has(name));

/** The longest stdout line kept while waiting for its end; Claude Code's lines are far shorter. */
const LINE_MAX = 8 * 1024 * 1024;
/** How much of stderr is kept, for its first line; the rest is drained unread. */
const STDERR_KEPT = 4096;
/** The longest stderr line shown as why a reply failed. */
const NOTE_MAX = 200;

/** The first line of `stderr` with anything in it, cut to NOTE_MAX characters; null for none. */
function firstLine(stderr: string): string | null {
  const line = stderr.split(/\r?\n/).map((each) => each.trim()).find(Boolean);
  if (!line) return null;
  return line.length > NOTE_MAX ? `${line.slice(0, NOTE_MAX - 1)}…` : line;
}

/** What a run came to: null when the reply went through, else a short note saying why not. */
type RunEnd = string | null;

export const NOT_INSTALLED = 'Claude Code isn’t installed here: no claude program found';
export const NOT_STARTED = 'Couldn’t start Claude Code';
const SIGNED_OUT = 'Claude Code isn’t signed in. Run claude in a terminal to sign in.';
const FAILED = 'Claude Code couldn’t finish the reply';
const TIMED_OUT = 'No answer in time, so the reply was stopped';
const STOPPED = 'The reply was stopped';
export const FOLDER_GONE = 'This folder isn’t there any more';
/** A result Claude Code ends with when it can't reach the API as the user: no sign-in, or one that expired. */
const AUTH = /\/login|log ?in|sign ?in|api key|oauth|authenticat/i;

/** One turn's run. */
export interface Run {
  claude: ClaudeCommand;
  /** What goes after `claude.args`: replyArgs or startArgs, with an id already checked. */
  args: string[];
  /** The session's own project folder, where Claude Code looks it up or files a new one. */
  cwd: string;
  text: string;
  env: NodeJS.ProcessEnv;
  /** This send's marker (#62), set as REPLY_MARKER_ENV for claude's hooks to pass on. */
  marker?: string;
  /** Stopped after this long, a timeout. */
  timeoutMs: number;
  /** Stops it early (the app quitting). */
  signal?: AbortSignal;
  /** Called with every step the answer has streamed so far, each time one arrives. */
  onSteps(items: ThreadItem[]): void;
}

/** Runs one turn to the end. Never rejects: every way it can fail ends in a short note. */
export function runClaude({ claude, args, cwd, text, env, marker, timeoutMs, signal, onSteps }: Run): Promise<RunEnd> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(claude.command, [...claude.args, ...args], { cwd, env: childEnv(env, marker), shell: false, windowsHide: true, stdio: 'pipe', detached: process.platform !== 'win32' });
    } catch {
      return resolve(NOT_STARTED); // Node refuses to start a .cmd or .bat without a shell (EINVAL).
    }
    const steps: ThreadItem[] = [];
    let result: { error: boolean; text: string } | null = null;
    let stoppedBy: string | null = null;
    let pending = '';
    const stop = (why: string) => {
      stoppedBy ??= why;
      stopTree(child);
    };
    const timer = setTimeout(() => stop(TIMED_OUT), timeoutMs);
    const onAbort = () => stop(STOPPED);
    signal?.addEventListener('abort', onAbort);

    const take = (line: string) => {
      const [entry] = parse([line]);
      if (!entry) return;
      if (entry.type === 'result') result = { error: entry.is_error === true, text: typeof entry.result === 'string' ? entry.result : '' };
      // A subagent's messages carry the tool call they answer: only the session's own are its thread.
      if (entry.type !== 'assistant' || (entry.parent_tool_use_id ?? null) !== null) return;
      const items = threadItems([entry]);
      if (items.length === 0) return;
      steps.push(...items);
      onSteps([...steps]);
    };
    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (chunk: string) => {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop()!;
      if (pending.length > LINE_MAX) pending = ''; // Not a line worth keeping: dropped, not buffered without end.
      lines.forEach(take);
    });
    // Its first line says why a run failed in a way not known here; the rest is drained so claude
    // never blocks on it.
    let stderr = '';
    child.stderr!.setEncoding('utf8');
    child.stderr!.on('data', (chunk: string) => {
      if (stderr.length < STDERR_KEPT) stderr += chunk.slice(0, STDERR_KEPT - stderr.length);
    });
    child.stdin!.on('error', () => {}); // claude gone before reading it all: its exit says why.
    child.stdin!.end(text, 'utf8');

    let ended = false;
    const end = (outcome: RunEnd) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(outcome);
    };
    // A folder gone since it was checked fails the start as a missing program would.
    child.on('error', (error: NodeJS.ErrnoException) => end(error.code !== 'ENOENT' ? NOT_STARTED : isFolder(cwd) ? NOT_INSTALLED : FOLDER_GONE));
    child.on('close', (code) => {
      take(pending);
      if (stoppedBy) return end(stoppedBy);
      const done = result as { error: boolean; text: string } | null;
      if (done?.error) return end(AUTH.test(done.text) ? SIGNED_OUT : (firstLine(stderr) ?? FAILED));
      if (done && code === 0) return end(null);
      end(firstLine(stderr) ?? `Claude Code stopped before the reply was done (exit code ${code ?? 'none'})`);
    });
    if (signal?.aborted) onAbort();
  });
}

/** `env` without the variables a Claude Code session the app may have been started in passes on (inherited). */
function childEnv(env: NodeJS.ProcessEnv, marker: string | undefined): NodeJS.ProcessEnv {
  // Only this send's own marker: one the app itself inherited would mark the wrong reply.
  const kept = Object.entries(env).filter(([name]) => !inherited(name.toUpperCase()) && name.toUpperCase() !== REPLY_MARKER_ENV);
  return Object.fromEntries(isReplyMarker(marker) ? [...kept, [REPLY_MARKER_ENV, marker]] : kept);
}

/**
 * Stops `child` and what it started (a tool's shell, a build): killing a process alone leaves its
 * children running. Off Windows `child` leads its own process group (spawned detached), which is
 * signalled whole; on Windows taskkill (from System32, by full path) ends the tree. Either falls
 * back to killing `child` alone.
 */
function stopTree(child: ChildProcess) {
  if (child.pid === undefined) return void child.kill();
  if (process.platform !== 'win32') {
    try {
      return void process.kill(-child.pid, 'SIGTERM');
    } catch {
      return void child.kill();
    }
  }
  const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
  const kill = spawn(taskkill, ['/pid', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' });
  kill.on('error', () => child.kill());
  kill.on('exit', (code) => code !== 0 && child.kill());
}

/**
 * The `claude` a shell would run, from `env`'s PATH: the first folder holding one, on Windows by
 * PATHEXT order (claude.exe; a claude.cmd npm made, which can't be started without a shell, still
 * stops the search, so the search never runs a claude further on than the one the user's own
 * terminal finds), elsewhere an executable `claude`; then in `installFolders` (installFolders()),
 * which an app started from the macOS Dock or Finder has no PATH to. Null when there is none.
 */
export function findClaude(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, installFolders: readonly string[] = []): string | null {
  const windows = platform === 'win32';
  // Windows names it Path; a copied environment is no longer case-blind.
  const value = (name: string) => Object.entries(env).find(([key]) => (windows ? key.toUpperCase() === name : key === name))?.[1];
  const names = windows ? (value('PATHEXT') ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map((ext) => `claude${ext.toLowerCase()}`) : ['claude'];
  // Only absolute folders: a relative one would be read here against the app's folder, yet claude
  // starts in the session's project, where it could find that project's own claude.
  const absolute = windows ? win32.isAbsolute : posix.isAbsolute;
  for (const dir of [...(value('PATH') ?? '').split(windows ? ';' : ':'), ...installFolders].filter(absolute)) {
    for (const name of names) {
      const file = join(dir, name);
      if (isProgram(file, windows)) return file;
    }
  }
  return null;
}

/**
 * Where Claude Code's installers put `claude`, under the user's `home`: its native installer's
 * ~/.local/bin and its local install's ~/.claude/local, and off Windows Homebrew's and /usr/local's.
 * A macOS app started from the Dock, Finder or a login item gets launchd's PATH, without any of them.
 */
export function installFolders(platform: NodeJS.Platform, home: string): string[] {
  const path = platform === 'win32' ? win32 : posix;
  const own = [path.join(home, '.local', 'bin'), path.join(home, '.claude', 'local')];
  return platform === 'win32' ? own : [...own, '/opt/homebrew/bin', '/usr/local/bin'];
}

/** A regular file, executable by this user off Windows. */
function isProgram(file: string, windows: boolean): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    if (!windows) accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Whether `value` names a folder that is there now. */
export function isFolder(value: string): boolean {
  try {
    return statSync(value).isDirectory();
  } catch {
    return false;
  }
}
