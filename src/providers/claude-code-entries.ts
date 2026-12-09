/**
 * What Claude Code's transcript entries say (spec #54): the JSONL lines claude-code.ts reads from a
 * session's file, turned into the user's prompts and the thread's steps. Pure, and defensive: the
 * format is Claude Code's own and changes between versions, so anything of an unknown shape is
 * passed over, never trusted.
 */
import { isObject } from '../shared/is-object';
import type { LineChange, ThreadItem } from './provider';

/** One parsed transcript line. */
export type Entry = Record<string, unknown>;

/** Longest message text the thread keeps: a long reply still reads, a pasted log can't swell the page. */
const TEXT_MAX = 10_000;
/** Longest tool name and target kept; the line cuts them anyway. */
const TOOL_MAX = 64;
const TARGET_MAX = 200;

/** The lines that parse as JSON objects. A half-written line, or one cut by a read window, is skipped. */
export function parse(lines: string[]): Entry[] {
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

/** A non-blank string, or null. */
export const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value : null);

/**
 * The tags Claude Code wraps its own lines in (slash commands, local command output, reminders,
 * background task notices): lines the user never typed.
 */
const WRAPPER = /^<(command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|system-reminder|task-notification)>/;

/**
 * What the user typed in a user entry, each text part on its own; none for Claude Code's own meta
 * lines, compact summaries, WRAPPER lines, a subagent's lines or tool results. Anything else is the
 * user's, even when it looks like markup.
 */
export function userTexts(entry: Entry): string[] {
  if (entry.type !== 'user' || entry.isMeta === true || entry.isSidechain === true || entry.isCompactSummary === true || !isObject(entry.message)) return [];
  const { content } = entry.message;
  // A message is a string, or a list of parts where Claude Code's context (a reminder) often comes
  // before what the user typed.
  const parts = Array.isArray(content) ? content.map((part) => (isObject(part) && part.type === 'text' ? part.text : null)) : [content];
  return parts.map(text).filter((part): part is string => part !== null && !WRAPPER.test(part.trimStart()));
}

/** The thread's steps in these entries, in file order: the user's messages, the Agent's text replies and its tool uses. */
export function threadItems(entries: Entry[]): ThreadItem[] {
  const items: ThreadItem[] = [];
  for (const entry of entries) {
    const typed = userTexts(entry);
    if (typed.length) items.push({ kind: 'you', text: cut(typed.join('\n\n'), TEXT_MAX) });
    // Thinking is left out: the thread is what was said and done.
    for (const part of partsOf(entry, 'assistant')) {
      if (!isObject(part)) continue;
      const reply = part.type === 'text' ? text(part.text) : null;
      if (reply !== null) items.push({ kind: 'agent', text: cut(reply, TEXT_MAX) });
      const tool = part.type === 'tool_use' ? text(part.name) : null;
      if (tool !== null) items.push(toolStep(tool, isObject(part.input) ? part.input : {}));
    }
  }
  return items;
}

/** The note Claude Code writes as the user's when they stop the Agent mid-turn: the turn is over. */
const INTERRUPTED = /^\[Request interrupted by user/;

/** The content parts of a `type` entry of the session's own (not a subagent's), or none. */
const partsOf = (entry: Entry, type: 'user' | 'assistant'): unknown[] =>
  entry.type === type && entry.isSidechain !== true && isObject(entry.message) && Array.isArray(entry.message.content) ? entry.message.content : [];

/**
 * Whether the newest turn in these entries (file order) is still going (#60): the newest entry that
 * is part of a turn is the user's prompt, a tool result, or the Agent calling a tool, rather than
 * a reply that ended the turn or the user stopping it. Lines that are no part of a turn (titles,
 * hook summaries, meta and slash-command lines, a subagent's) are looked past.
 */
export function replying(entries: Entry[]): boolean {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    const typed = userTexts(entry);
    if (typed.length) return !INTERRUPTED.test(typed[0]);
    if (partsOf(entry, 'user').some((part) => isObject(part) && part.type === 'tool_result')) return true;
    const parts = partsOf(entry, 'assistant');
    if (parts.length) return (entry.message as Entry).stop_reason === 'tool_use' || parts.some((part) => isObject(part) && part.type === 'tool_use');
  }
  return false;
}

/** A preview of the Agent's newest text reply in these entries (file order), or null before its first. */
export function newestReply(entries: Entry[]): string | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const reply = partsOf(entries[i], 'assistant').findLast((part) => isObject(part) && part.type === 'text' && text(part.text) !== null);
    if (isObject(reply)) return previewOf(reply.text) ?? null;
  }
  return null;
}

/** The input fields that say what a tool acts on, most telling first (Read and Edit's file, Bash's command, Grep's pattern…). */
const TARGET_FIELDS = ['file_path', 'notebook_path', 'command', 'pattern', 'url', 'query', 'description', 'path'];

/** A tool use as one line: its name, what it acted on, and for a file edit the lines it added and removed. */
function toolStep(tool: string, input: Entry): ThreadItem {
  const target = TARGET_FIELDS.map((field) => text(input[field])).find((value) => value !== null) ?? '';
  return { kind: 'tool', tool: oneLine(tool, TOOL_MAX), target: oneLine(target.trim().split('\n')[0], TARGET_MAX), change: change(input) };
}

/**
 * How many lines a file edit added and removed: Edit's one replacement, MultiEdit's every one,
 * Write's whole content (what it replaced isn't in the transcript). Null for any other tool.
 */
function change(input: Entry): LineChange | null {
  if (typeof input.content === 'string' && typeof input.file_path === 'string') return { added: lines(input.content).length, removed: 0 };
  const edits = Array.isArray(input.edits) ? input.edits : [input];
  const replacements = edits.filter((edit) => isObject(edit) && typeof edit.old_string === 'string' && typeof edit.new_string === 'string');
  if (replacements.length === 0) return null;
  return replacements.reduce<LineChange>(
    (sum, edit) => {
      const { added, removed } = lineDiff(edit.old_string as string, edit.new_string as string);
      return { added: sum.added + added, removed: sum.removed + removed };
    },
    { added: 0, removed: 0 },
  );
}

/** A text's lines; one trailing newline ends the last line rather than starting another. */
const lines = (value: string) => (value === '' ? [] : value.replace(/\n$/, '').split('\n'));

/** Lines added and removed going from `before` to `after`, not counting the unchanged lines at either end. */
function lineDiff(before: string, after: string): LineChange {
  const old = lines(before);
  const next = lines(after);
  let start = 0;
  while (start < old.length && start < next.length && old[start] === next[start]) start++;
  let end = 0;
  while (end < old.length - start && end < next.length - start && old[old.length - 1 - end] === next[next.length - 1 - end]) end++;
  return { added: next.length - start - end, removed: old.length - start - end };
}

/** `value` cut to `max` characters, ending in an ellipsis when cut. */
const cut = (value: string, max: number) => (value.length > max ? `${head(value, max - 1)}…` : value);

/** The first `length` UTF-16 units of `value`, backing off one so a surrogate pair (an emoji) is never split. */
const head = (value: string, length: number) => {
  const unit = value.charCodeAt(length - 1);
  return value.slice(0, unit >= 0xd800 && unit <= 0xdbff && value.length > length ? length - 1 : length);
};

/** Whitespace collapsed to single spaces, cut to `max`. */
export const oneLine = (value: string, max: number) => cut(value.replace(/\s+/g, ' ').trim(), max);

/** Longest reply preview kept: a little more than the three lines the Done card shows (#60). */
const PREVIEW_MAX = 240;

/**
 * How a reply starts, as the Done card and a Done row preview it (#60): its first sentences, 240
 * characters at most (PREVIEW_MAX), on one line with heading marks dropped. Undefined for a reply with no text. Reads only the
 * start of `reply`, which may run to megabytes.
 */
export function previewOf(reply: unknown): string | undefined {
  if (typeof reply !== 'string') return undefined;
  const preview = oneLine(head(reply, PREVIEW_MAX * 4).replace(/^[ \t]*#{1,6}[ \t]+/gm, ''), PREVIEW_MAX);
  return preview || undefined;
}
