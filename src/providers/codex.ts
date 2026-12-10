/**
 * The Codex Provider (#133, research 0004): this computer's Codex threads, from the desktop app,
 * the CLI, `codex exec` and the IDE extension alike, read from the rollout files Codex keeps in
 * CODEX_HOME, `sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl`, one JSON line each.
 *
 * Read-only (#133): it only ever opens files for reading, and has no reply or start, so every
 * row's canReply and canAnswer are false. A rollout is read like a Claude Code transcript, both
 * ends only (transcript-file.ts), and each row is cached by its file's size and modified time.
 */
import { readdir, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { folderName } from '../shared/folder-name';
import { oneLine, parse, text } from './claude-code-entries';
import { isSubagent, newestReply, payloadOf, threadItems, turnOpen, userTexts } from './codex-entries';
import { GONE, type Provider, type SessionSummary, type Thread } from './provider';
import { last, noThread, plainFile, pollWatch, readEnds, readThread, UNREADABLE } from './transcript-file';

const NAME = 'Codex';
const MARK = 'CX';
/** The start of a rollout a row reads: its session_meta line carries Codex's whole base instructions, tens of KB. */
const META_BYTES = 512 * 1024;
/** How much of the end of session_index.jsonl is read: thousands of names. */
const INDEX_BYTES = 1024 * 1024;
/** Longest title kept; the row cuts it to one line anyway. */
const TITLE_MAX = 200;
/** A row's title when nothing names the Codex thread. */
const UNTITLED = 'Untitled session';
/** A rollout's file name: its thread id, and a reverted thread's own rollout id after it. */
const ROLLOUT = /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[0-9A-Za-z-]+)?\.jsonl$/i;

/**
 * Codex's home folder: CODEX_HOME if set, else ~/.codex, as Codex reads it. Also the seam that
 * points tests and smoke at a fixture folder instead of the user's own.
 */
export function codexHome(env: NodeJS.ProcessEnv, home: string): string {
  return env.CODEX_HOME || join(home, '.codex');
}

/** A rollout file, what its name says, and what stat said. */
interface Rollout {
  file: string;
  id: string;
  size: number;
  mtimeMs: number;
}

/** A rollout's row as last read, or null for a sub-agent's Codex thread, which gets none. */
interface Seen extends Rollout {
  summary: SessionSummary | null;
}

/** The Codex Provider over the folder `home` (codexHome). */
export function createCodexProvider(home: string): Provider {
  const sessions = join(home, 'sessions');
  const index = join(home, 'session_index.jsonl');
  /** By file path. */
  const cache = new Map<string, Seen>();
  /** session_index.jsonl's names as last read, by its size and modified time. */
  let names = { stamp: '', byId: new Map<string, string>() };

  async function readNames() {
    const info = await stat(index).catch(() => null);
    const stamp = info?.isFile() ? `${info.size}\n${info.mtimeMs}` : '';
    if (stamp === names.stamp) return names.byId;
    const byId = new Map<string, string>();
    if (info?.isFile()) {
      const length = Math.min(info.size, INDEX_BYTES);
      const [lines] = await plainFile(index, info.size).windows([[info.size - length, length]]).catch(() => [[]]);
      // Appended to: a later line for an id renames it.
      for (const { id, thread_name: name } of parse(lines)) if (typeof id === 'string' && text(name) !== null) byId.set(id, name as string);
    }
    names = { stamp, byId };
    return byId;
  }

  async function readAll() {
    const rollouts = await newestRollouts(sessions);
    const byId = await readNames();
    const listed: SessionSummary[] = [];
    for (const found of rollouts) {
      let seen = cache.get(found.file);
      if (!seen || seen.size !== found.size || seen.mtimeMs !== found.mtimeMs) {
        seen = { ...found, summary: await summarize(found) };
        cache.set(found.file, seen);
      }
      const name = byId.get(found.id);
      if (seen.summary) listed.push(name === undefined ? seen.summary : { ...seen.summary, title: oneLine(name, TITLE_MAX) });
    }
    const kept = new Set(rollouts.map(({ file }) => file));
    for (const file of cache.keys()) if (!kept.has(file)) cache.delete(file);
    return listed.sort((a, b) => b.lastActivity - a.lastActivity);
  }
  /** One list at a time: a list asked for while one runs waits for it, then reuses its cache. */
  let listing: Promise<SessionSummary[]> = Promise.resolve([]);

  /** Polls the rollouts' and the name index's sizes and times (pollWatch). */
  const watch = (onChange: () => void) =>
    pollWatch(async () => {
      const files = (await newestRollouts(sessions)).map(({ file, size, mtimeMs }) => `${file}\n${size}\n${mtimeMs}`);
      const named = await stat(index).then(({ size, mtimeMs }) => `${size}\n${mtimeMs}`, () => '');
      return [...files, named].join('\n');
    }, onChange);

  /** Code session `id`'s Thread. The id is only compared with the ids in the file names a listing found, never made into a path. */
  async function thread(id: string): Promise<Thread> {
    const found = (await newestRollouts(sessions)).find((rollout) => rollout.id === id);
    if (!found) return noThread(GONE);
    return readThread(plainFile(found.file, found.size), threadItems).catch(() => noThread(UNREADABLE));
  }

  // No send yet (research 0004, ticket 4): the guard Codex's writer lock gives is for that ticket to rely on.
  return { key: 'codex', guardsResume: false, list: () => (listing = listing.then(readAll, readAll)), thread, watch };
}

/**
 * Each Codex thread's newest rollout under `sessions`: `rollout-*.jsonl` at any depth, the newest
 * modified of a reverted Codex thread's several. An empty or vanished file, or anything that isn't
 * a regular file, is skipped.
 */
async function newestRollouts(sessions: string): Promise<Rollout[]> {
  const paths = (await readdir(sessions, { recursive: true }).catch(() => [] as string[])).filter((path) => ROLLOUT.test(basename(path)));
  const infos = await Promise.all(paths.map((path) => stat(join(sessions, path)).catch(() => null)));
  const newest = new Map<string, Rollout>();
  for (const [i, path] of paths.entries()) {
    const info = infos[i];
    const file = join(sessions, path);
    if (!info?.isFile() || info.size === 0) continue;
    const [, id] = ROLLOUT.exec(basename(path))!;
    const rollout = { file, id: id.toLowerCase(), size: info.size, mtimeMs: info.mtimeMs };
    const other = newest.get(rollout.id);
    if (!other || other.mtimeMs < rollout.mtimeMs) newest.set(rollout.id, rollout);
  }
  return [...newest.values()];
}

/** Reads one rollout's ends into its row (null for a sub-agent's Codex thread); one that can't be read gets the UNREADABLE note. */
async function summarize(rollout: Rollout): Promise<SessionSummary | null> {
  const row = { id: rollout.id, provider: NAME, mark: MARK, canReply: false, canAnswer: false, claudeApp: false };
  const unreadable = { ...row, title: UNTITLED, project: null, lastActivity: rollout.mtimeMs, replying: null, preview: null, problem: UNREADABLE };
  const ends = await readEnds(plainFile(rollout.file, rollout.size), META_BYTES).catch(() => null);
  const entries = ends === null ? [] : [...ends.head, ...ends.tail];
  if (ends === null || entries.length === 0) return unreadable;
  const meta = entries.map((entry) => payloadOf(entry, 'session_meta')).find((payload) => payload !== null) ?? {};
  if (isSubagent(meta)) return null;
  const cwd = text(meta.cwd) ?? last(entries, (entry) => text(payloadOf(entry, 'turn_context')?.cwd));
  const times = ends.tail.map((entry) => (typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN)).filter((time) => !Number.isNaN(time));
  return {
    ...row,
    title: oneLine(entries.map((entry) => userTexts(entry)[0]).find((typed) => typed !== undefined) ?? UNTITLED, TITLE_MAX),
    project: cwd === null ? null : folderName(cwd),
    lastActivity: times.length ? times.reduce((a, b) => Math.max(a, b)) : rollout.mtimeMs,
    // With every line read, a rollout with no turn yet isn't Working; else its turn is out of sight.
    replying: ends.newestCut ? null : (turnOpen(ends.tail) ?? (ends.whole ? false : null)),
    preview: newestReply(entries),
    problem: null,
  };
}
