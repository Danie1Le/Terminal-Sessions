/**
 * What Codex's rollout lines say (#133, research 0004): the JSONL lines codex.ts reads from a
 * thread's rollout file, `{timestamp, type, payload}` each, turned into the user's messages, the
 * Thread's steps and the newest turn's state. Pure, and defensive: the format is Codex's own and
 * changes between versions, so anything of an unknown shape is passed over, never trusted.
 */
import { isObject } from '../shared/is-object';
import { cut } from '../shared/text-cut';
import { previewOf, text, TEXT_MAX, toolLine, type Entry } from './entries';
import type { ThreadItem } from './provider';

/** The payload of a line of `type` (session_meta, turn_context, response_item, event_msg), or null. */
export const payloadOf = (entry: Entry, type: string): Entry | null => (entry.type === type && isObject(entry.payload) ? entry.payload : null);

/**
 * Whether a thread's session_meta says a sub-agent runs it: its `source` is `subagent`, or an
 * object naming one (`{"subagent": …}`), or its `thread_source` is `subagent`. The Session list
 * skips these, as Claude Code's reader skips subagent files.
 */
export function isSubagent(meta: Entry): boolean {
  return meta.thread_source === 'subagent' || meta.source === 'subagent' || (isObject(meta.source) && 'subagent' in meta.source);
}

/**
 * The context Codex sends as the user's own message rather than anything they typed: AGENTS.md,
 * the environment, instructions, a shell command's record. Newer rollouts send these as
 * `developer`, which the Thread skips anyway; older ones as `user`, starting with these markers.
 */
const INJECTED = /^(<(environment_context|user_instructions|user_shell_command|turn_aborted|subagent_notification|skill)>|# AGENTS\.md instructions for )/;

/** What the user typed in a line, each text part on its own; none for any other line or Codex's injected context. */
export function userTexts(entry: Entry): string[] {
  return messageTexts(entry, 'user', 'input_text').filter((part) => !INJECTED.test(part.trimStart()));
}

/** The text parts (`kind`) of a `role` message line. */
function messageTexts(entry: Entry, role: 'user' | 'assistant', kind: string): string[] {
  const item = payloadOf(entry, 'response_item');
  if (item?.type !== 'message' || item.role !== role || !Array.isArray(item.content)) return [];
  return item.content.map((part) => (isObject(part) && part.type === kind ? text(part.text) : null)).filter((part): part is string => part !== null);
}

/**
 * The Thread's steps in these lines, in file order: the user's messages, the Agent's replies and
 * its tool calls. Read from `response_item` lines only: both history modes write them, while
 * the event lines that echo them differ between modes (research 0004). Reasoning is left out.
 */
export function threadItems(entries: Entry[]): ThreadItem[] {
  const items: ThreadItem[] = [];
  for (const entry of entries) {
    const typed = userTexts(entry);
    if (typed.length) items.push({ kind: 'you', text: cut(typed.join('\n\n'), TEXT_MAX) });
    const reply = messageTexts(entry, 'assistant', 'output_text');
    if (reply.length) items.push({ kind: 'agent', text: cut(reply.join('\n\n'), TEXT_MAX) });
    const tool = toolStep(payloadOf(entry, 'response_item'));
    if (tool !== null) items.push(tool);
  }
  return items;
}

/** A tool call as one Thread line, or null for any other item. */
function toolStep(item: Entry | null): ThreadItem | null {
  const action = isObject(item?.action) ? item.action : {};
  const name = text(item?.name);
  switch (item?.type) {
    case 'function_call':
      return name === null ? null : toolLine(name, targetOf(argumentsOf(item.arguments)));
    case 'custom_tool_call':
      return name === null ? null : customStep(name, typeof item.input === 'string' ? item.input : '');
    case 'local_shell_call':
      return toolLine('shell', targetOf(action));
    case 'web_search_call':
      return toolLine('web_search', targetOf(action));
    default:
      return null;
  }
}

/** A function call's arguments, a JSON object in a string; empty when they aren't one. */
function argumentsOf(value: unknown): Entry {
  try {
    const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : value;
    return isObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** The fields that say what a tool acts on, most telling first: a command, a file, a search. */
const TARGET_FIELDS = ['command', 'cmd', 'file_path', 'path', 'pattern', 'query', 'url'];

/** What a tool call acts on: its command (a `bash -lc` style wrapper unwrapped), file or search, or ''. */
function targetOf(fields: Entry): string {
  for (const field of TARGET_FIELDS) {
    const value = fields[field];
    if (Array.isArray(value) && value.every((part) => typeof part === 'string')) return unwrap(value);
    if (text(value) !== null) return value as string;
  }
  return '';
}

/** A command given as argv, as one line: a shell's `-c` script on its own (`bash -lc "npm test"` is `npm test`). */
const unwrap = (argv: string[]) => (argv.length === 3 && /^-(l?c|Command)$/i.test(argv[1]) ? argv[2] : argv.join(' '));

/**
 * A freeform tool call: for `apply_patch` the first file the patch touches and the lines it adds
 * and removes, as Claude Code's edits show; for any other the first line of its input.
 */
function customStep(tool: string, input: string): ThreadItem {
  if (tool !== 'apply_patch') return toolLine(tool, input);
  const lines = input.split('\n');
  const file = lines.map((line) => /^\*\*\* (?:Add|Update|Delete) File: (.+)$/.exec(line)?.[1]).find((name) => name !== undefined);
  const count = (mark: string) => lines.filter((line) => line.startsWith(mark) && !line.startsWith(mark.repeat(3))).length;
  return toolLine(tool, file ?? '', { added: count('+'), removed: count('-') });
}

/** Whether an event line starts a turn, or ends one (each has an alias in newer Codex). */
const startsTurn = (event: Entry) => event.type === 'task_started' || event.type === 'turn_started';
const endsTurn = (event: Entry) => event.type === 'task_complete' || event.type === 'turn_complete' || event.type === 'turn_aborted';

/** The event lines' payloads, in file order. */
const eventsOf = (entries: Entry[]) => entries.map((entry) => payloadOf(entry, 'event_msg')).filter((event) => event !== null);

/**
 * Whether the newest turn in these lines (file order) is still going (#60's rule, research 0004):
 * the newest start has no end with its turn id after it. An end or a start with no turn id (it is
 * optional in Codex's protocol) matches any. An interrupted turn (`turn_aborted`) is over.
 * Undefined when the lines hold no turn event at all.
 */
export function turnOpen(entries: Entry[]): boolean | undefined {
  const events = eventsOf(entries);
  const start = events.findLastIndex(startsTurn);
  if (start < 0) return events.some(endsTurn) ? false : undefined;
  const { turn_id: turn } = events[start];
  return !events.slice(start + 1).some((event) => endsTurn(event) && (turn === undefined || event.turn_id === undefined || event.turn_id === turn));
}

/**
 * Whether the newest turn event is an interrupted turn's end (`turn_aborted`): the turn stopped
 * with no reply, so it isn't Done (research 0004).
 */
export function turnInterrupted(entries: Entry[]): boolean {
  const events = eventsOf(entries);
  return events.findLast((event) => startsTurn(event) || endsTurn(event))?.type === 'turn_aborted';
}

/**
 * A preview of the newest turn end's closing reply (`last_agent_message`) in these lines; null
 * before the first, or when that turn ended with none (interrupted), never an older turn's.
 */
export function newestReply(entries: Entry[]): string | null {
  return previewOf(eventsOf(entries).findLast(endsTurn)?.last_agent_message) ?? null;
}
