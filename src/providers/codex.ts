/**
 * The Codex Provider (#133, research 0004): this computer's Codex threads, from the desktop app,
 * the CLI, `codex exec` and the IDE extension alike, read from the rollout files Codex keeps in
 * CODEX_HOME, `sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl`, one JSON line each.
 *
 * Read-only (ADR 0004): it only ever opens files for reading, and has no reply or start, so every
 * row's canReply and canAnswer are false. A rollout untouched for 7 days is compressed in place to
 * `.jsonl.zst`; one reopened is plain again, and the plain file wins. The compressed one is
 * decompressed as a stream through Node's own zlib, keeping only its ends (decompressedEnds), and
 * each row is cached by its file's size and modified time, so it is decompressed again only once it
 * changes. A plain one is read like a Claude Code transcript, both ends only (transcript-file.ts).
 */
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createZstdDecompress } from 'node:zlib';
import { folderName } from '../shared/folder-name';
import { oneLine, parse, text } from './claude-code-entries';
import { isSubagent, newestReply, payloadOf, threadItems, turnOpen, userTexts } from './codex-entries';
import { GONE, type Provider, type SessionSummary, type Thread } from './provider';
import { last, noThread, plainFile, pollWatch, readEnds, readThread, TAIL_BYTES, THREAD_WINDOW, UNREADABLE, type TranscriptBytes } from './transcript-file';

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
/** A rollout's file name: its thread id, a reverted thread's own rollout id after it, and whether it is compressed. */
const ROLLOUT = /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[0-9A-Za-z-]+)?\.jsonl(\.zst)?$/i;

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
  compressed: boolean;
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
    return bytesOf(found, 0, THREAD_WINDOW)
      .then((bytes) => readThread(bytes, threadItems))
      .catch(() => noThread(UNREADABLE));
  }

  // No send yet (research 0004, ticket 4): the guard Codex's writer lock gives is for that ticket to rely on.
  return { key: 'codex', guardsResume: false, list: () => (listing = listing.then(readAll, readAll)), thread, watch };
}

/**
 * Each Codex thread's newest rollout under `sessions`: `rollout-*.jsonl` or `.jsonl.zst` at any
 * depth, the plain file winning over its own compressed copy, and the newest modified of a
 * reverted Codex thread's several. An empty or vanished file, or anything that isn't a regular
 * file, is skipped.
 */
async function newestRollouts(sessions: string): Promise<Rollout[]> {
  const paths = (await readdir(sessions, { recursive: true }).catch(() => [] as string[])).filter((path) => ROLLOUT.test(basename(path)));
  const plain = new Set(paths.filter((path) => path.endsWith('.jsonl')));
  const wanted = paths.filter((path) => !(path.endsWith('.zst') && plain.has(path.slice(0, -'.zst'.length))));
  const infos = await Promise.all(wanted.map((path) => stat(join(sessions, path)).catch(() => null)));
  const newest = new Map<string, Rollout>();
  for (const [i, path] of wanted.entries()) {
    const info = infos[i];
    const file = join(sessions, path);
    if (!info?.isFile() || info.size === 0) continue;
    const [, id, zst] = ROLLOUT.exec(basename(path))!;
    const rollout = { file, id: id.toLowerCase(), compressed: zst !== undefined, size: info.size, mtimeMs: info.mtimeMs };
    const other = newest.get(rollout.id);
    if (!other || other.mtimeMs < rollout.mtimeMs) newest.set(rollout.id, rollout);
  }
  return [...newest.values()];
}

/** A rollout's bytes: the plain file itself, or a compressed one's first `headBytes` and last `tailBytes` once decompressed. */
const bytesOf = ({ file, size, compressed }: Rollout, headBytes: number, tailBytes: number): Promise<TranscriptBytes> =>
  compressed ? decompressedEnds(file, headBytes, tailBytes) : Promise.resolve(plainFile(file, size));

/**
 * Decompresses the zstd file `file` as a stream, keeping only its first `headBytes` and its last
 * `tailBytes`, so memory stays bounded however big it is; windows can be taken in either end, or
 * anywhere when it all fit.
 */
async function decompressedEnds(file: string, headBytes: number, tailBytes: number): Promise<TranscriptBytes> {
  const head: Buffer[] = [];
  const tail: Buffer[] = [];
  let headSize = 0;
  let tailSize = 0;
  let size = 0;
  await pipeline(createReadStream(file), createZstdDecompress(), async (chunks: AsyncIterable<Buffer>) => {
    for await (let chunk of chunks) {
      size += chunk.length;
      if (headSize < headBytes) {
        const taken = chunk.subarray(0, headBytes - headSize);
        head.push(taken);
        headSize += taken.length;
        chunk = chunk.subarray(taken.length);
      }
      if (chunk.length === 0) continue;
      tail.push(chunk);
      tailSize += chunk.length;
      while (tailSize - tail[0].length >= tailBytes) tailSize -= tail.shift()!.length;
    }
  });
  const kept = Buffer.concat([...head, ...tail]);
  /** Where the kept tail starts in the whole: right after the head when nothing was dropped. */
  const tailStart = size - tailSize;
  return {
    size,
    async windows(windows) {
      return windows.map(([position, length]) => {
        const end = position + length;
        if (end > headSize && position < tailStart && tailStart > headSize) throw new RangeError(`Bytes ${position}-${end} of ${file} weren't kept`);
        const at = (offset: number) => (offset <= headSize ? offset : headSize + offset - tailStart);
        return kept.subarray(at(position), at(end)).toString('utf8').split('\n');
      });
    },
  };
}

/** Reads one rollout's ends into its row (null for a sub-agent's Codex thread); one that can't be read gets the UNREADABLE note. */
async function summarize(rollout: Rollout): Promise<SessionSummary | null> {
  const row = { id: rollout.id, provider: NAME, mark: MARK, canReply: false, canAnswer: false, claudeApp: false };
  const unreadable = { ...row, title: UNTITLED, project: null, lastActivity: rollout.mtimeMs, replying: null, preview: null, problem: UNREADABLE };
  const ends = await bytesOf(rollout, META_BYTES, TAIL_BYTES)
    .then((bytes) => readEnds(bytes, META_BYTES))
    .catch(() => null);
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
