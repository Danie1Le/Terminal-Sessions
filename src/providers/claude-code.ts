/**
 * The Claude Code Provider (spec #54, ADR 0002): this computer's Code sessions, read from the
 * transcript files Claude Code keeps in its config folder, `projects/<project>/<session id>.jsonl`,
 * one JSON entry per line. Sessions started in the Claude desktop app, a terminal or VS Code all
 * write there.
 *
 * Read-only: files are only ever opened for reading, never written, renamed or deleted. Defensive:
 * transcripts can be hundreds of MB, are appended to while read, and change shape between Claude
 * Code versions, so the list reads only both ends of a file (HEAD_BYTES, TAIL_BYTES) and a thread
 * only its end (THREAD_BYTES), lines that don't parse (the half-written last one) and entry types it
 * doesn't know are skipped (claude-code-entries.ts), and a file that can't be read lists with a
 * note instead of failing the list.
 */
import { open, readdir, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { folderName } from '../shared/folder-name';
import { newestReply, oneLine, parse, replying, text, threadItems, userTexts, type Entry } from './claude-code-entries';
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

/**
 * Claude Code's config folder: CLAUDE_CONFIG_DIR if set, else ~/.claude, as Claude Code reads it.
 * Also the seam that points tests and smoke at a fixture folder instead of the user's own.
 */
export function claudeConfigDir(env: NodeJS.ProcessEnv, home: string): string {
  return env.CLAUDE_CONFIG_DIR || join(home, '.claude');
}

/** A transcript file as last read, so an unchanged one isn't read again. */
interface Seen extends TranscriptFile {
  summary: SessionSummary;
}

/** The Claude Code Provider over the config folder `configDir` (claudeConfigDir). */
export function createClaudeCodeProvider(configDir: string): Provider {
  const projects = join(configDir, 'projects');
  /** By file path. */
  const cache = new Map<string, Seen>();

  async function readAll() {
    const files = await transcriptFiles(projects);
    const sessions: SessionSummary[] = [];
    for (const found of files) {
      let seen = cache.get(found.file);
      if (!seen || seen.size !== found.size || seen.mtimeMs !== found.mtimeMs) {
        seen = { ...found, summary: await summarize(found) };
        cache.set(found.file, seen);
      }
      sessions.push(seen.summary);
    }
    const listed = new Set(files.map(({ file }) => file));
    for (const file of cache.keys()) if (!listed.has(file)) cache.delete(file);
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
      const fingerprint = (await transcriptFiles(projects)).map(({ file, size, mtimeMs }) => `${file}\n${size}\n${mtimeMs}`).join('\n');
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
    if (!found) return noThread(GONE);
    return readThread(found).catch(() => noThread(UNREADABLE));
  }

  return { name: NAME, mark: MARK, list, thread, watch };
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

/** Reads one transcript's ends into its row; a file that can't be read gets the UNREADABLE note. */
async function summarize({ file, size, mtimeMs }: TranscriptFile): Promise<SessionSummary> {
  const row = { id: basename(file, '.jsonl'), provider: NAME, mark: MARK };
  const unreadable = { ...row, title: UNTITLED, project: null, lastActivity: mtimeMs, replying: null, preview: null, problem: UNREADABLE };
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
  return {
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
  };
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
