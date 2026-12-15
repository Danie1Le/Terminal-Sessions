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
 * Code versions, so the list reads only both ends of a file and a thread only its end
 * (transcript-file.ts), lines that don't parse (the half-written last one) and entry types it
 * doesn't know are skipped (claude-code-entries.ts), and a file that can't be read lists with a
 * note instead of failing the list.
 */
import { readdir, readFile, stat, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { allTerminal, APP_ENTRYPOINT } from '../shared/entrypoint';
import { NOT_STARTED } from '../shared/start-problem';
import { FOLDER_GONE } from '../shared/folder';
import { folderName } from '../shared/folder-name';
import { newestReply, replying, threadItems, userTexts } from './claude-code-entries';
import { oneLine, parse, text, type Entry } from './entries';
import { findClaude, installFolders, isFolder, NOT_INSTALLED, replyArgs, runClaude, startArgs, type ClaudeCommand } from './claude-code-runner';
import { GONE, type OnSteps, type Provider, type SessionSummary, type Thread } from './provider';
import { CLAUDE_CODE } from '../shared/provider-keys';
import { last, noThread, plainFile, pollWatch, readEnds, readThread, TITLE_MAX, UNREADABLE, UNTITLED, type Ends } from './transcript-file';


const NAME = 'Claude Code';
const MARK = 'CC';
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
  /**
   * Whether a reply to a session the Claude desktop app runs can be typed into the app
   * (SessionSummary.appReply): main's to say, true on Windows. False by default.
   */
  typesIntoApp: boolean;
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
export function createClaudeCodeProvider(configDir: string, options: Partial<ClaudeCodeOptions> = {}): Provider & Required<Pick<Provider, 'send' | 'start'>> {
  const env = options.env ?? process.env;
  const { timeoutMs = REPLY_TIMEOUT_MS, signal, log = console.info, typesIntoApp = false } = options;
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
        seen = { ...found, ...(await summarize(found, typesIntoApp)) };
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

  /** Polls the transcripts' sizes and times, and the sessions being started (pollWatch). */
  const watch = (onChange: () => void) =>
    pollWatch(async () => [...(await transcriptFiles(projects)).map(({ file, size, mtimeMs }) => `${file}\n${size}\n${mtimeMs}`), ...starting.keys()].join('\n'), onChange);

  /**
   * Session `id`'s thread. The id is only ever compared with the names of the files a listing
   * found, never made into a path, so a page can't point the reader at any other file.
   */
  async function thread(id: string): Promise<Thread> {
    const found = (await transcriptFiles(projects)).find(({ file }) => basename(file, '.jsonl') === id);
    if (!found) return starting.has(id) ? { items: [], earlier: false, problem: null } : noThread(GONE);
    return readThread(plainFile(found.file, found.size), threadItems).catch(() => noThread(UNREADABLE));
  }

  /** The sessions a reply runs for now, by id. */
  const sending = new Set<string>();

  /**
   * A reply to session `id`, by the newest list: only to one it holds that a terminal ran, in the
   * folder its file names, never two at once. The id is only compared with listed file names.
   */
  async function send(id: string, text: string, onSteps: OnSteps, marker?: string): Promise<string | null> {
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
  async function start(id: string, folder: string, text: string, onSteps: OnSteps, marker?: string): Promise<string | null> {
    if (text.trim() === '') return NOTHING_TO_SEND;
    // A fresh UUID only: never one that reads as an option, nor one a session has or is starting with.
    if (!UUID.test(id) || starting.has(id) || [...cache.values()].some(({ summary }) => summary.id === id)) return NOT_STARTED;
    if (!isFolder(folder)) return FOLDER_GONE;
    const command = claude();
    if (command === null) return NOT_INSTALLED;
    // Our own `claude -p` runs it (sdk-cli): its Approvals can be answered from the Peek (#63).
    starting.set(id, { id, provider: NAME, mark: MARK, title: oneLine(text, TITLE_MAX), project: folderName(folder), lastActivity: Date.now(), replying: true, interrupted: false, preview: null, problem: null, canReply: false, canAnswer: true, claudeApp: true, appReply: false });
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

  // Claude Code forks a session a second process resumes (research 0003): replies need Released.
  return { key: CLAUDE_CODE, guardsResume: false, list, thread, watch, send, start };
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
async function summarize({ file, size, mtimeMs }: TranscriptFile, typesIntoApp: boolean): Promise<Summarized> {
  const row = { id: basename(file, '.jsonl'), provider: NAME, mark: MARK, claudeApp: true, interrupted: false };
  const unreadable = { cwd: null, summary: { ...row, title: UNTITLED, project: null, lastActivity: mtimeMs, replying: null, preview: null, problem: UNREADABLE, canReply: false, canAnswer: false, appReply: false } };
  let ends: Ends;
  try {
    ends = await readEnds(plainFile(file, size));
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
    canAnswer: runInTerminal(entries),
    // The newest line that names who ran it: the app holds the session it last ran.
    appReply: typesIntoApp && last(entries, (e) => text(e.entrypoint)) === APP_ENTRYPOINT,
  };
  return { summary, cwd };
}

/**
 * Whether only a terminal ever ran this session, as far as the lines read say: at least one line
 * names who ran it, and every one that does is a terminal. Replies go only to those (#62 ruling):
 * the desktop app holds each session it runs, so a reply sent beside it forks it (research 0003);
 * the Peek types those into the app instead (appReply).
 */
function runInTerminal(entries: Entry[]): boolean {
  return allTerminal(entries.flatMap((entry) => (typeof entry.entrypoint === 'string' ? [entry.entrypoint] : [])));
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
    return allTerminal(entrypoints);
  } catch {
    return false;
  }
}
