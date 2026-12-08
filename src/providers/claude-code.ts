/**
 * The Claude Code Provider (spec #54, ADR 0002): this computer's Code sessions, read from the
 * transcript files Claude Code keeps in its config folder, `projects/<project>/<session id>.jsonl`,
 * one JSON entry per line. Sessions started in the Claude desktop app, a terminal or VS Code all
 * write there.
 *
 * Read-only: files are only ever opened for reading, never written, renamed or deleted. Defensive:
 * transcripts can be hundreds of MB, are appended to while read, and change shape between Claude
 * Code versions, so only both ends of a file are read (HEAD_BYTES, TAIL_BYTES), lines that don't
 * parse (the half-written last one) and entry types it doesn't know are skipped, and a file that
 * can't be read lists with a note instead of failing the list.
 */
import { open, readdir, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { folderName } from '../shared/folder-name';
import { isObject } from '../shared/is-object';
import type { Provider, SessionSummary } from './provider';

const NAME = 'Claude Code';
const MARK = 'CC';
/** The start of a file: where the first prompt is. */
const HEAD_BYTES = 64 * 1024;
/** The end of a file: where the newest title, folder and activity are. */
const TAIL_BYTES = 256 * 1024;
/** Longest title kept; the row cuts it to one line anyway. */
const TITLE_MAX = 200;
/** How often watch looks for new or changed files: well under the time a user waits for a row. */
const WATCH_POLL_MS = 1_000;
/** What a row says when its file can't be read. */
const UNREADABLE = 'Couldn’t read this session’s file';
/** A row's title when its file names none. */
const UNTITLED = 'Untitled session';

/**
 * Claude Code's config folder: CLAUDE_CONFIG_DIR if set, else ~/.claude, as Claude Code reads it.
 * Also the seam that points tests and smoke at a fixture folder instead of the user's own.
 */
export function claudeConfigDir(env: NodeJS.ProcessEnv, home: string): string {
  return env.CLAUDE_CONFIG_DIR || join(home, '.claude');
}

type Entry = Record<string, unknown>;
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

  return { name: NAME, mark: MARK, list, watch };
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
  const unreadable = { ...row, title: UNTITLED, project: null, lastActivity: mtimeMs, problem: UNREADABLE };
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
        entries.map(prompt).find((p) => p !== null) ??
        newest('last-prompt', 'lastPrompt') ??
        UNTITLED,
    ),
    project: cwd === null ? null : folderName(cwd),
    lastActivity: times.length ? times.reduce((a, b) => Math.max(a, b)) : mtimeMs,
    problem: null,
  };
}

/** A file's entries from its start and from its end, each in file order. */
interface Ends {
  head: Entry[];
  tail: Entry[];
}

/**
 * The entries in the first HEAD_BYTES and last TAIL_BYTES of a file (a small file is all tail). A
 * line cut by either window, or still being written, doesn't parse and is skipped.
 */
async function readEnds(file: string, size: number): Promise<Ends> {
  const handle = await open(file, 'r');
  try {
    const read = async (position: number, length: number) => {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, position);
      return buffer.subarray(0, bytesRead).toString('utf8').split('\n');
    };
    if (size <= HEAD_BYTES + TAIL_BYTES) return { head: [], tail: parse(await read(0, size)) };
    const head = (await read(0, HEAD_BYTES)).slice(0, -1); // Its last line runs past the window.
    const tail = (await read(size - TAIL_BYTES, TAIL_BYTES)).slice(1); // Its first line starts before it.
    return { head: parse(head), tail: parse(tail) };
  } finally {
    await handle.close();
  }
}

function parse(lines: string[]): Entry[] {
  const entries: Entry[] = [];
  for (const line of lines) {
    try {
      const value: unknown = JSON.parse(line);
      if (isObject(value)) entries.push(value);
    } catch {
      // Half-written or cut by a read window: skipped.
    }
  }
  return entries;
}

/** The last non-null `pick` over the entries: the newest value in the file. */
function last<T>(entries: Entry[], pick: (entry: Entry) => T | null): T | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const value = pick(entries[i]);
    if (value !== null) return value;
  }
  return null;
}

/** A non-blank string, or null. */
const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value : null);

/** The tags Claude Code wraps its own lines in (slash commands, local command output, reminders). */
const WRAPPER = /^<(command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|system-reminder)>/;

/**
 * What the user typed in a user entry, or null: not Claude Code's own meta lines or WRAPPER lines,
 * a subagent's, or tool results. Anything else is the user's, even when it looks like markup.
 */
function prompt(entry: Entry): string | null {
  if (entry.type !== 'user' || entry.isMeta === true || entry.isSidechain === true || !isObject(entry.message)) return null;
  const { content } = entry.message;
  // A message is a string, or a list of parts where Claude Code's context (a reminder) often comes
  // before what the user typed: the first text part that is neither blank nor a wrapper.
  const parts = Array.isArray(content) ? content.map((part) => (isObject(part) && part.type === 'text' ? part.text : null)) : [content];
  for (const part of parts) {
    const value = text(part);
    if (value !== null && !WRAPPER.test(value.trimStart())) return value;
  }
  return null;
}

/** Whitespace collapsed to single spaces, cut to TITLE_MAX. */
function oneLine(value: string): string {
  const line = value.replace(/\s+/g, ' ').trim();
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line;
}
