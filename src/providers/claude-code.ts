/**
 * The Claude Code Provider (spec #54, ADR 0002): this computer's Code sessions, read from the
 * transcript files Claude Code keeps in its config folder, `projects/<project>/<session id>.jsonl`,
 * one JSON entry per line. Sessions started in the Claude desktop app, a terminal or VS Code all
 * write there.
 *
 * Read-only: files are only ever opened for reading, never written or renamed, and deleted only in
 * one case (#64 ruling): the transcript a failed new session of ours left with no answer in it
 * (dropFailedStart). Defensive:
 * transcripts can be hundreds of MB, are appended to while read, and change shape between Claude
 * Code versions, so the list reads only both ends of a file (HEAD_BYTES, TAIL_BYTES) and a thread
 * only its end (THREAD_BYTES), lines that don't parse (the half-written last one) and entry types it
 * doesn't know are skipped (claude-code-entries.ts), and a file that can't be read lists with a
 * note instead of failing the list.
 */
import { open, readdir, readFile, stat, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { FOLDER_GONE } from '../shared/folder';
import { folderName } from '../shared/folder-name';
import { newestReply, oneLine, parse, replying, text, threadItems, userTexts, type Entry } from './claude-code-entries';
import { findClaude, installFolders, isFolder, NOT_INSTALLED, NOT_STARTED, replyArgs, runClaude, startArgs, type ClaudeCommand } from './claude-code-runner';
import type { Provider, SessionSummary, Thread } from './provider';


const NAME = 'Claude Code';
const MARK = 'CC';
/** The start of a file: where the first prompt is. */
const HEAD_BYTES = 64 * 1024;
/** The end of a file: where the newest title, folder and activity are. */
const TAIL_BYTES = 256 * 1024;
/** Longest title kept; the row cuts it to one line anyway. */
const TITLE_MAX = 200;
/** How much of a session's end its thread is read from: thousands of messages, but never a whole 160 MB file. */
const THREAD_BYTES = 4 * 1024 * 1024;
/** The most thread steps sent to the Peek: the newest, which is what the thread view opens on. */
const THREAD_ITEMS = 200;
/** How often watch looks for new or changed files: well under the time a user waits for a row. */
const WATCH_POLL_MS = 1_000;
/** What a row says when its file can't be read. */
const UNREADABLE = 'Couldn’t read this session’s file';
/** What the thread view says when the newest step alone is bigger than THREAD_BYTES. */
const TOO_BIG = 'The newest step is too big to show here';
/** What the thread view says when the session's file has gone since the list was drawn. */
const GONE = 'This session’s file is gone';
/** A row's title when its file names none. */
const UNTITLED = 'Untitled session';
/** How long a reply may run before it is stopped: long enough for real work, never for ever (#62). */
const REPLY_TIMEOUT_MS = 30 * 60_000;
/** What a send says when it is refused before anything runs. */
const NOTHING_TO_SEND = 'Nothing to send';
const TERMINAL_ONLY = 'Replies from here go only to sessions run in a terminal';
const BUSY = 'A reply to this session is still running';
const SESSION_FOLDER_GONE = 'This session’s folder isn’t there any more';

/** Where sends run, for createClaudeCodeProvider; every field has a default for the real app. */
export interface ClaudeCodeOptions {
  /**
   * The `claude` to run, or null when there is none: by default the one on PATH (findClaude). The
   * seam that runs the fake `claude` with node in tests, as Node can't start a .cmd without a shell.
   */
  claude(): ClaudeCommand | null;
  /** The environment it runs in (PATH, CLAUDE_CONFIG_DIR): the app's own by default. */
  env: NodeJS.ProcessEnv;
  /** How long a reply, or a new session's first turn, may run before it is stopped. */
  timeoutMs: number;
  /** Stops every run still going (the app quitting). */
  signal?: AbortSignal;
  /** Where the deletion of a failed start's transcript is told (dropFailedStart): the console by default. */
  log(message: string): void;
}


/**
 * Claude Code's config folder: CLAUDE_CONFIG_DIR if set, else ~/.claude, as Claude Code reads it.
 * Also the seam that points tests and smoke at a fixture folder instead of the user's own.
 */
export function claudeConfigDir(env: NodeJS.ProcessEnv, home: string): string {
  return env.CLAUDE_CONFIG_DIR || join(home, '.claude');
}

/** A transcript file as last read, so an unchanged one isn't read again. */
interface Seen extends TranscriptFile, Summarized {}

/** The Claude Code Provider over the config folder `configDir` (claudeConfigDir), sending replies as `options` say. */
export function createClaudeCodeProvider(configDir: string, options: Partial<ClaudeCodeOptions> = {}): Provider {
  const env = options.env ?? process.env;
  const { timeoutMs = REPLY_TIMEOUT_MS, signal, log = console.info } = options;
  const claude =
    options.claude ??
    (() => {
      const found = findClaude(env, process.platform, installFolders(process.platform, homedir()));
      return found === null ? null : { command: found, args: [] };
    });
  const projects = join(configDir, 'projects');
  /** By file path. */
  const cache = new Map<string, Seen>();

  /** The sessions being started from here (#64), by id: listed as Working until their run ends, written or not. */
  const starting = new Map<string, SessionSummary>();

  async function readAll() {
    const files = await transcriptFiles(projects);
    const sessions: SessionSummary[] = [];
    for (const found of files) {
      let seen = cache.get(found.file);
      if (!seen || seen.size !== found.size || seen.mtimeMs !== found.mtimeMs) {
        seen = { ...found, ...(await summarize(found)) };
        cache.set(found.file, seen);
      }
      sessions.push(seen.summary);
    }
    const listed = new Set(files.map(({ file }) => file));
    for (const file of cache.keys()) if (!listed.has(file)) cache.delete(file);
    const filed = new Set(sessions.map(({ id }) => id));
    sessions.push(...[...starting.values()].filter(({ id }) => !filed.has(id)));
    return sessions.sort((a, b) => b.lastActivity - a.lastActivity);
  }
  /** One list at a time: a list asked for while one runs waits for it, then reuses its cache. */
  let listing: Promise<SessionSummary[]> = Promise.resolve([]);
  const list = () => (listing = listing.then(readAll, readAll));

  /**
   * Polls the files' sizes and times rather than using fs.watch: it reads nothing but folder
   * listings, needs no special case for a projects folder that doesn't exist yet or is replaced,
   * and behaves the same on every OS.
   */
  function watch(onChange: () => void) {
    let lastFingerprint: string | null = null;
    let busy = false;
    let stopped = false;
    const poll = async () => {
      if (busy) return; // A slow disk: the next poll after this one finishes compares again.
      busy = true;
      const files = (await transcriptFiles(projects)).map(({ file, size, mtimeMs }) => `${file}\n${size}\n${mtimeMs}`);
      const fingerprint = [...files, ...starting.keys()].join('\n');
      busy = false;
      if (fingerprint === lastFingerprint || stopped) return;
      lastFingerprint = fingerprint;
      onChange();
    };
    const timer = setInterval(poll, WATCH_POLL_MS);
    void poll();
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }

  /**
   * Session `id`'s thread. The id is only ever compared with the names of the files a listing
   * found, never made into a path, so a page can't point the reader at any other file.
   */
  async function thread(id: string): Promise<Thread> {
    const found = (await transcriptFiles(projects)).find(({ file }) => basename(file, '.jsonl') === id);
    if (!found) return starting.has(id) ? { items: [], earlier: false, problem: null } : noThread(GONE);
    return readThread(found).catch(() => noThread(UNREADABLE));
  }

  /** The sessions a reply runs for now, by id. */
  const sending = new Set<string>();

  /**
   * A reply to session `id`, by the newest list: only to one it holds that a terminal ran, in the
   * folder its file names, never two at once. The id is only compared with listed file names.
   */
  async function send(id: string, text: string, onSteps: Parameters<Provider['send']>[2], marker?: string): Promise<string | null> {
    if (text.trim() === '') return NOTHING_TO_SEND;
    const seen = [...cache.values()].find(({ summary }) => summary.id === id);
    // Claude Code's ids are UUIDs: anything else (one reading as an option, `-p`) never reaches argv.
    if (!seen?.summary.canReply || seen.cwd === null || !UUID.test(id)) return TERMINAL_ONLY;
    if (sending.has(id)) return BUSY;
    sending.add(id);
    try {
      if (!isFolder(seen.cwd)) return SESSION_FOLDER_GONE;
      if (!(await runInTerminalThroughout(seen.file))) return TERMINAL_ONLY;
      const command = claude();
      if (command === null) return NOT_INSTALLED;
      return await runClaude({ claude: command, args: replyArgs(id), cwd: seen.cwd, text, env, marker, timeoutMs, signal, onSteps });
    } finally {
      sending.delete(id);
    }
  }

  /**
   * A new session `id` in `folder` (#64 ruling): one headless turn, after which no process holds it
   * and `send` continues it. Listed as Working from the moment claude starts until the run ends;
   * from then on only its transcript lists it, so a start that wrote none leaves no row, nor one
   * that failed with only its prompt written (dropFailedStart). The checks come first, so a refused
   * start is never listed.
   */
  async function start(id: string, folder: string, text: string, onSteps: Parameters<Provider['start']>[3], marker?: string): Promise<string | null> {
    if (text.trim() === '') return NOTHING_TO_SEND;
    // A fresh UUID only: never one that reads as an option, nor one a session has or is starting with.
    if (!UUID.test(id) || starting.has(id) || [...cache.values()].some(({ summary }) => summary.id === id)) return NOT_STARTED;
    if (!isFolder(folder)) return FOLDER_GONE;
    const command = claude();
    if (command === null) return NOT_INSTALLED;
    // Our own `claude -p` runs it, in a terminal's way (sdk-cli): its Approvals can be answered from the Peek (#63).
    starting.set(id, { id, provider: NAME, mark: MARK, title: oneLine(text, TITLE_MAX), project: folderName(folder), lastActivity: Date.now(), replying: true, preview: null, problem: null, canReply: true });
    try {
      const spawned = Date.now();
      const problem = await runClaude({ claude: command, args: startArgs(id), cwd: folder, text, env, marker, timeoutMs, signal, onSteps });
      if (problem !== null) await dropFailedStart(id, spawned);
      return problem;
    } finally {
      starting.delete(id);
    }
  }

  /**
   * Deletes the transcript a failed start left, as Claude Code writes the prompt even when it then
   * fails (signed out, #64 real check), so nothing half-made stays listed. Only when all three hold
   * (#64 rulings): it is this start's own file, named by the id we made, found as the list finds
   * files (Claude Code names the project folder its own way: a long path is cut and hashed); it holds
   * no assistant message; and it was made and last written during this run, not before `spawned`.
   * Anything else, or any doubt (an error), keeps the file, and its row.
   */
  async function dropFailedStart(id: string, spawned: number) {
    const file = (await transcriptFiles(projects)).find((found) => basename(found.file, '.jsonl') === id)?.file;
    if (file === undefined) return;
    try {
      const info = await stat(file);
      const made = info.birthtimeMs > 0 ? info.birthtimeMs : info.mtimeMs; // Some file systems keep no birth time.
      if (!info.isFile() || made < spawned || info.mtimeMs < spawned) return;
      if (parse((await readFile(file, 'utf8')).split('\n')).some((entry) => entry.type === 'assistant')) return;
      await unlink(file);
      log(`Deleted ${file}: a new session that failed left it with no answer (#64)`);
    } catch {
      // None written, or it couldn't be read or deleted: keep it.
    }
  }

  return { list, thread, watch, send, start };
}

/** A transcript file and what its stat said. */
interface TranscriptFile {
  file: string;
  size: number;
  mtimeMs: number;
}

/**
 * Every session's transcript: `*.jsonl` directly in each project folder (subagents
 * sit deeper). An empty file, just created, isn't a session yet; one that vanished midway is skipped.
 * So is anything stat says isn't a regular file: opening a FIFO blocks until a writer comes, which
 * would hold up every later list (#67 review).
 */
async function transcriptFiles(projects: string): Promise<TranscriptFile[]> {
  const folders = await readdir(projects, { withFileTypes: true }).catch(() => []);
  const files: TranscriptFile[] = [];
  for (const folder of folders) {
    if (!folder.isDirectory()) continue;
    const dir = join(projects, folder.name);
    const names = (await readdir(dir).catch(() => [])).filter((name) => name.endsWith('.jsonl'));
    const infos = await Promise.all(names.map((name) => stat(join(dir, name)).catch(() => null)));
    infos.forEach((info, i) => {
      if (info?.isFile() && info.size > 0) files.push({ file: join(dir, names[i]), size: info.size, mtimeMs: info.mtimeMs });
    });
  }
  return files;
}

/** A transcript's row, and the folder its session runs in (null when its file names none). */
interface Summarized {
  summary: SessionSummary;
  cwd: string | null;
}

/** Reads one transcript's ends into its row; a file that can't be read gets the UNREADABLE note. */
async function summarize({ file, size, mtimeMs }: TranscriptFile): Promise<Summarized> {
  const row = { id: basename(file, '.jsonl'), provider: NAME, mark: MARK };
  const unreadable = { cwd: null, summary: { ...row, title: UNTITLED, project: null, lastActivity: mtimeMs, replying: null, preview: null, problem: UNREADABLE, canReply: false } };
  let ends: Ends;
  try {
    ends = await readEnds(file, size);
  } catch {
    return unreadable;
  }
  const entries = [...ends.head, ...ends.tail];
  if (entries.length === 0) return unreadable;
  const cwd = last(entries, (e) => text(e.cwd));
  // Only the end's times: the start's are old news. When the end holds none (a last line bigger
  // than TAIL_BYTES, like a huge tool result), the file's modified time is the best left.
  const times = ends.tail.map((e) => (typeof e.timestamp === 'string' ? Date.parse(e.timestamp) : NaN)).filter((t) => !Number.isNaN(t));
  /** The newest `field` of the entries of `type`. */
  const newest = (type: string, field: string) => last(entries, (e) => (e.type === type ? text(e[field]) : null));
  const summary: SessionSummary = {
    ...row,
    title: oneLine(
      newest('custom-title', 'customTitle') ??
        newest('ai-title', 'aiTitle') ??
        entries.map((entry) => userTexts(entry)[0]).find((p) => p !== undefined) ??
        newest('last-prompt', 'lastPrompt') ??
        UNTITLED,
      TITLE_MAX,
    ),
    project: cwd === null ? null : folderName(cwd),
    lastActivity: times.length ? times.reduce((a, b) => Math.max(a, b)) : mtimeMs,
    // The newest turn is at the end; the start can only add the first reply of a session whose end holds none.
    replying: ends.newestCut ? null : replying(ends.tail),
    preview: newestReply(entries),
    problem: null,
    canReply: cwd !== null && runInTerminal(entries),
  };
  return { summary, cwd };
}

/**
 * What a Claude Code process run in a terminal stamps its lines with (CLAUDE_CODE_ENTRYPOINT):
 * `cli` interactive, `sdk-cli` for `claude -p`, as a reply from the Peek runs. The desktop app
 * stamps `claude-desktop` (or `-3p`, `remote_desktop`), VS Code `claude-vscode`, apps on the SDK
 * `sdk-ts` or `sdk-py` (Claude Code 2.1.302).
 */
const TERMINAL = new Set(['cli', 'sdk-cli']);

/** Whether `entrypoint` (CLAUDE_CODE_ENTRYPOINT, a transcript line's stamp) names a terminal: `cli` or `sdk-cli`. */
export const isTerminalEntrypoint = (entrypoint: unknown) => typeof entrypoint === 'string' && TERMINAL.has(entrypoint);

/**
 * Whether only a terminal ever ran this session, as far as the lines read say: at least one line
 * names who ran it, and every one that does is a terminal. Replies go only to those (#62 ruling):
 * whether a reply into a session the desktop app runs is safe is still open (research 0003).
 */
function runInTerminal(entries: Entry[]): boolean {
  const entrypoints = entries.flatMap((entry) => (typeof entry.entrypoint === 'string' ? [entry.entrypoint] : []));
  return entrypoints.length > 0 && entrypoints.every((entrypoint) => TERMINAL.has(entrypoint));
}

/** A Claude Code session id: a UUID. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * runInTerminal over the whole `file`, read in full at each send: the list reads only a large file's
 * ends, so a desktop-app run in its middle would go unseen there. False if it can't be read.
 */
async function runInTerminalThroughout(file: string): Promise<boolean> {
  try {
    const entrypoints = [...(await readFile(file, 'utf8')).matchAll(/"entrypoint":"([^"\\]*)"/g)].map(([, entrypoint]) => entrypoint);
    return entrypoints.length > 0 && entrypoints.every((entrypoint) => TERMINAL.has(entrypoint));
  } catch {
    return false;
  }
}

/** A file's entries from its start and from its end, each in file order. */
interface Ends {
  head: Entry[];
  tail: Entry[];
  /** The newest line is bigger than the tail window, so no turn entry of the end was read (#60). */
  newestCut: boolean;
}

/**
 * The entries in the first HEAD_BYTES and last TAIL_BYTES of a file (a small file is all tail). A
 * line cut by either window, or still being written, doesn't parse and is skipped.
 */
async function readEnds(file: string, size: number): Promise<Ends> {
  if (size <= HEAD_BYTES + TAIL_BYTES) return { head: [], tail: parse((await readWindows(file, [[0, size]]))[0]), newestCut: false };
  const [head, tail] = await readWindows(file, [
    [0, HEAD_BYTES],
    [size - TAIL_BYTES, TAIL_BYTES],
  ]);
  // The head's last line runs past its window; the tail's first line starts before it.
  const whole = tail.slice(1);
  return { head: parse(head.slice(0, -1)), tail: parse(whole), newestCut: whole.every((line) => line.trim() === '') };
}

/**
 * The newest part of a session's thread: the steps in its last THREAD_BYTES, at most THREAD_ITEMS
 * of them, so even a 160 MB session opens at once and sends the Peek page a bounded amount (#58).
 */
async function readThread({ file, size }: TranscriptFile): Promise<Thread> {
  const windowed = size > THREAD_BYTES;
  // A windowed read takes one byte more, from before the window: when that byte ends a line, the
  // window's first line is whole and is kept; otherwise it starts before the window and is dropped.
  const length = windowed ? THREAD_BYTES + 1 : size;
  const [lines] = await readWindows(file, [[size - length, length]]);
  const rest = windowed ? lines.slice(1) : lines;
  const entries = parse(rest);
  if (entries.length === 0) {
    // Nothing readable. One line spanning the whole window (a huge tool result) is healthy, only too
    // big to show; anything else, or a file cut short since the listing, gets the note its row has.
    const spanned = windowed && lines[0] !== '' && rest.every((line) => line.trim() === '');
    return noThread(spanned ? TOO_BIG : UNREADABLE);
  }
  const items = threadItems(entries);
  return { items: items.slice(-THREAD_ITEMS), earlier: windowed || items.length > THREAD_ITEMS, problem: null };
}

/** A thread with nothing to show but `problem`. */
const noThread = (problem: string): Thread => ({ items: [], earlier: false, problem });

/** The lines in each `[position, length]` window of `file`, read through one handle opened for reading only. */
async function readWindows(file: string, windows: [number, number][]): Promise<string[][]> {
  const handle = await open(file, 'r');
  try {
    const read: string[][] = [];
    for (const [position, length] of windows) {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, position);
      read.push(buffer.subarray(0, bytesRead).toString('utf8').split('\n'));
    }
    return read;
  } finally {
    await handle.close();
  }
}

/** The last non-null `pick` over the entries: the newest value in the file. */
function last<T>(entries: Entry[], pick: (entry: Entry) => T | null): T | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const value = pick(entries[i]);
    if (value !== null) return value;
  }
  return null;
}
