/**
 * Bounded reads of a session's transcript file, one JSON entry per line, shared by the Providers
 * that read such files (Claude Code, Codex). A transcript can be hundreds of MB and is appended to
 * while read, so a list reads only both ends of it (readEnds) and a thread only its end
 * (readThread); a line cut by a read window, or still being written, doesn't parse and is skipped.
 * Both watch their files the same way too (pollWatch).
 */
import { open } from 'node:fs/promises';
import { parse, type Entry } from './entries';
import type { Thread, ThreadItem } from './provider';

/** The start of a file: where the first prompt is. */
export const HEAD_BYTES = 64 * 1024;
/** The end of a file: where the newest title, folder and activity are. */
export const TAIL_BYTES = 256 * 1024;
/** How much of a session's end its thread is read from: thousands of messages, but never a whole 160 MB file. */
const THREAD_BYTES = 4 * 1024 * 1024;
/** How many bytes from its end readThread takes: THREAD_BYTES and one more (see there). */
export const THREAD_WINDOW = THREAD_BYTES + 1;
/** How often a watch looks for new or changed files: well under the time a user waits for a row. */
const WATCH_POLL_MS = 1_000;
/** The most thread steps sent to the Peek: the newest, which is what the thread view opens on. */
const THREAD_ITEMS = 200;
/** Longest title a row keeps; the row cuts it to one line anyway. */
export const TITLE_MAX = 200;
/** A row's title when nothing names its session. */
export const UNTITLED = 'Untitled session';
/** What a row or thread says when its file can't be read. */
export const UNREADABLE = 'Couldn’t read this session’s file';
/** What the thread view says when the newest step alone is bigger than THREAD_BYTES. */
const TOO_BIG = 'The newest step is too big to show here';

/**
 * A transcript's bytes as a reader takes windows of them: a plain file (plainFile), or what a
 * compressed one kept of its ends once decompressed (Codex's `.jsonl.zst`).
 */
export interface TranscriptBytes {
  /** Its length in bytes. */
  size: number;
  /** The lines in each `[position, length]` window. */
  windows(windows: [number, number][]): Promise<string[][]>;
}

/** The plain file `file`, `size` bytes long as stat said, read through one handle opened for reading only. */
export const plainFile = (file: string, size: number): TranscriptBytes => ({
  size,
  async windows(windows) {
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
  },
});

/** A file's entries from its start and from its end, each in file order. */
export interface Ends {
  head: Entry[];
  tail: Entry[];
  /** The newest line is bigger than the tail window, so no turn entry of the end was read (#60). */
  newestCut: boolean;
  /** Every line was read: the transcript fit both ends. */
  whole: boolean;
}

/**
 * The entries in the first `headBytes` and last TAIL_BYTES of a transcript (a small one is all
 * tail). A line cut by either window, or still being written, doesn't parse and is skipped.
 */
export async function readEnds({ size, windows }: TranscriptBytes, headBytes = HEAD_BYTES): Promise<Ends> {
  if (size <= headBytes + TAIL_BYTES) return { head: [], tail: parse((await windows([[0, size]]))[0]), newestCut: false, whole: true };
  const [head, tail] = await windows([
    [0, headBytes],
    [size - TAIL_BYTES, TAIL_BYTES],
  ]);
  // The head's last line runs past its window; the tail's first line starts before it.
  const tailLines = tail.slice(1);
  return { head: parse(head.slice(0, -1)), tail: parse(tailLines), newestCut: tailLines.every((line) => line.trim() === ''), whole: false };
}

/**
 * The newest part of a session's thread, its steps by `items`: the steps in its last THREAD_BYTES,
 * at most THREAD_ITEMS of them, so even a 160 MB session opens at once and sends the Peek page a
 * bounded amount (#58).
 */
export async function readThread({ size, windows }: TranscriptBytes, items: (entries: Entry[]) => ThreadItem[]): Promise<Thread> {
  const windowed = size > THREAD_BYTES;
  // A windowed read takes one byte more, from before the window: when that byte ends a line, the
  // window's first line is whole and is kept; otherwise it starts before the window and is dropped.
  const length = windowed ? THREAD_WINDOW : size;
  const [lines] = await windows([[size - length, length]]);
  const rest = windowed ? lines.slice(1) : lines;
  const entries = parse(rest);
  if (entries.length === 0) {
    // Nothing readable. One line spanning the whole window (a huge tool result) is healthy, only too
    // big to show; anything else, or a file cut short since the listing, gets the note its row has.
    const spanned = windowed && lines[0] !== '' && rest.every((line) => line.trim() === '');
    return noThread(spanned ? TOO_BIG : UNREADABLE);
  }
  const steps = items(entries);
  return { items: steps.slice(-THREAD_ITEMS), earlier: windowed || steps.length > THREAD_ITEMS, problem: null };
}

/** A thread with nothing to show but `problem`. */
export const noThread = (problem: string): Thread => ({ items: [], earlier: false, problem });

/** The last non-null `pick` over the entries: the newest value in the file. */
export function last<T>(entries: Entry[], pick: (entry: Entry) => T | null): T | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const value = pick(entries[i]);
    if (value !== null) return value;
  }
  return null;
}

/**
 * A Provider's watch: calls `onChange` soon after it starts and whenever `fingerprint` (the files'
 * names, sizes and times) answers differently, polled every WATCH_POLL_MS. Polling rather than
 * fs.watch reads nothing but folder listings, needs no special case for a folder that doesn't exist
 * yet or is replaced, and behaves the same on every OS. Returns a stop function.
 */
export function pollWatch(fingerprint: () => Promise<string>, onChange: () => void): () => void {
  let lastFingerprint: string | null = null;
  let busy = false;
  let stopped = false;
  const poll = async () => {
    if (busy) return; // A slow disk: the next poll after this one finishes compares again.
    busy = true;
    const next = await fingerprint();
    busy = false;
    if (next === lastFingerprint || stopped) return;
    lastFingerprint = next;
    onChange();
  };
  const timer = setInterval(poll, WATCH_POLL_MS);
  void poll();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
