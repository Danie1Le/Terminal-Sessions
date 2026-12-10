/**
 * Helpers for any Provider's transcript lines, whatever their format (Claude Code's, Codex's): one
 * JSON object a line, parsed defensively, and the bounds every Thread and Done card cut text to.
 */
import { isObject } from '../shared/is-object';
import { cut, head } from '../shared/text-cut';
import type { LineChange, ThreadItem } from './provider';

/** One parsed transcript line. */
export type Entry = Record<string, unknown>;

/** Longest message text the thread keeps: a long reply still reads, a pasted log can't swell the page. */
export const TEXT_MAX = 10_000;
/** Longest tool name and target kept; the line cuts them anyway. */
const TOOL_MAX = 64;
const TARGET_MAX = 200;
/** Longest reply preview kept: a little more than the three lines the Done card shows (#60). */
const PREVIEW_MAX = 240;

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

/** Whitespace collapsed to single spaces, cut to `max`. */
export const oneLine = (value: string, max: number) => cut(value.replace(/\s+/g, ' ').trim(), max);

/** A tool use as one Thread line: its name, the first line of what it acted on, and for an edit the lines it changed. */
export const toolLine = (tool: string, target: string, change: LineChange | null = null): ThreadItem => ({
  kind: 'tool',
  tool: oneLine(tool, TOOL_MAX),
  target: oneLine(target.trim().split('\n')[0], TARGET_MAX),
  change,
});

/**
 * How a reply starts, as the Done card and a Done row preview it (#60): its first sentences, 240
 * characters at most (PREVIEW_MAX), on one line with heading marks dropped. Undefined for a reply
 * with no text. Reads only the start of `reply`, which may run to megabytes.
 */
export function previewOf(reply: unknown): string | undefined {
  if (typeof reply !== 'string') return undefined;
  const preview = oneLine(head(reply, PREVIEW_MAX * 4).replace(/^[ \t]*#{1,6}[ \t]+/gm, ''), PREVIEW_MAX);
  return preview || undefined;
}
