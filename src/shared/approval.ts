/**
 * Answering an Approval from the Peek (#63, ADR 0003, research 0003): what the panel shows, what it
 * may send back, and what our blocking PermissionRequest hook prints for each answer. Shared by the
 * forwarder (which prints), the main process (which holds requests) and the Peek page (which draws).
 */
import { isObject } from './is-object';

/** The user's answer in the Peek's Approval panel. */
export type ApprovalAnswer = 'allow' | 'deny' | 'always';
const ANSWERS: readonly string[] = ['allow', 'deny', 'always'] satisfies ApprovalAnswer[];

/**
 * How long Claude Code lets our PermissionRequest hook run, in seconds (the hook entry's `timeout`).
 * Long, as the user may be away; in `claude -p` a hook that times out counts as Deny (research 0003).
 */
export const APPROVAL_HOOK_TIMEOUT_S = 600;
/**
 * How long the forwarder waits for the Peek's answer before giving no decision: a margin under the
 * hook's own timeout (the forwarder's start included), so a wait never turns into a Deny (#63 ruling).
 */
export const APPROVAL_WAIT_MS = (APPROVAL_HOOK_TIMEOUT_S - 30) * 1000;

/** Longest tool input the panel gets; a whole file's content is cut here. */
export const INPUT_MAX = 20_000;
/** Longest tool name kept (a tool name is 1 to this many letters, digits, `_` or `-`). */
export const NAME_MAX = 128;
/** Longest reason kept. */
export const REASON_MAX = 500;

/** One Approval waiting in a terminal-run Code session, as the Peek draws it. Plain data: it crosses IPC. */
export interface Approval {
  /** A one-time id: the app takes exactly one answer for it. */
  id: string;
  /** The Code session's id. */
  session: string;
  /** The tool the Agent wants to run. */
  tool: string;
  /** What it wants to run it with, as text (toolInputText); drawn as text only, never markup. */
  input: string;
  /** Why, when the request says; else null. */
  reason: string | null;
  /** The rule "Always in this project" adds, as the settings file will hold it; null when none is offered. */
  rule: string | null;
  /** When the app heard it, in ms since the epoch. */
  since: number;
}

/** An answer the Peek sends: the Approval's one-time id and the user's choice. */
export interface ApprovalChoice {
  id: string;
  answer: ApprovalAnswer;
}

/** An Approval's id, or a request's nonce: 32 lowercase hex digits (16 random bytes). */
export const isApprovalId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
/** One of the three answers the Peek offers. */
export const isApprovalAnswer = (value: unknown): value is ApprovalAnswer => typeof value === 'string' && ANSWERS.includes(value);

/** True for exactly `{id, answer}`, an ApprovalChoice. */
export function isApprovalChoice(value: unknown): value is ApprovalChoice {
  return isObject(value) && Object.keys(value).length === 2 && isApprovalId(value.id) && isApprovalAnswer(value.answer);
}

/** A permission rule as Claude Code's `addRules` takes it. */
export interface PermissionRule {
  toolName: string;
  ruleContent?: string;
}

/** A tool name Claude Code could have sent: letters, digits, `_` and `-` (MCP tools: mcp__server__tool). */
const TOOL_NAME = /^[A-Za-z0-9_-]{1,128}$/;
/**
 * A Bash command a rule matches exactly and nothing more: one line, no wildcard, no parentheses
 * (which end the rule's text), no control or direction characters, not over 200 characters.
 */
const EXACT_COMMAND = /^[^*()\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]{1,200}$/;

/**
 * The one rule "Always in this project" adds for `tool` run with `input` (#63 ruling: exactly the
 * rule the user saw): the exact command for Bash, the tool alone for any other (as the spike saw
 * Claude Code accept). None when a rule could read wider than what is shown: a Bash command with a
 * wildcard, parentheses or more than one line, or Bash with no command (which would allow every one).
 */
export function alwaysRule(tool: string, input: unknown): PermissionRule | null {
  if (!TOOL_NAME.test(tool)) return null;
  if (tool !== 'Bash') return { toolName: tool };
  const command = isObject(input) ? input.command : undefined;
  if (typeof command !== 'string' || command.trim() === '' || !EXACT_COMMAND.test(command)) return null;
  return { toolName: tool, ruleContent: command };
}

/** `rule` as Claude Code writes it in `permissions.allow`: `Bash(npm test)`, or `Write`. */
export const ruleText = (rule: PermissionRule) => (rule.ruleContent === undefined ? rule.toolName : `${rule.toolName}(${rule.ruleContent})`);

/** `text` cut to `max` characters, with an ellipsis when it was longer; never splitting a surrogate pair (an emoji). */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const unit = text.charCodeAt(max - 2);
  return `${text.slice(0, unit >= 0xd800 && unit <= 0xdbff ? max - 2 : max - 1)}…`;
}

/** What the Agent wants to run, as the panel shows it: Bash's command, else the tool input as JSON, cut to INPUT_MAX. */
export function toolInputText(tool: string, input: unknown): string {
  if (input === undefined) return '';
  const command = tool === 'Bash' && isObject(input) && typeof input.command === 'string' ? input.command : null;
  let text: string;
  try {
    text = command ?? JSON.stringify(input, null, 2) ?? '';
  } catch {
    text = ''; // Nested too deeply to write out.
  }
  return cut(text, INPUT_MAX);
}

/**
 * `text` with every control character shown as its visible picture (ESC as ␛, CR as ␍), and
 * direction overrides as �, so what the panel shows is what is there: no terminal codes, no text
 * that reads backwards. Line breaks and tabs stay.
 */
export function plainText(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000b-\u001f]/g, (c) => String.fromCharCode(0x2400 + c.charCodeAt(0)))
    .replace(/\u007f/g, '␡')
    .replace(/[\u0080-\u009f‎‏‪-‮⁦-⁩]/g, '�');
}

/** `value` as plain text of at most `max` characters, or null if it isn't text or is blank. */
export function plainField(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.trim() !== '' ? plainText(cut(value, max)) : null;
}

/** What the Agent reads when the user denies from the Peek. */
const DENIED = 'The user denied this in Terminal-Sessions.';

/**
 * What our PermissionRequest hook prints for `answer` (null: no answer), Claude Code's hook output
 * (code.claude.com/docs/en/hooks, research 0003). `rule` is the one alwaysRule gave for this
 * request: Always adds it to the project's `.claude/settings.local.json`, which Claude Code writes
 * itself. No answer, or Always with no rule, prints `{}`: no decision, so Claude Code asks as it
 * would without us.
 */
export function approvalOutput(answer: ApprovalAnswer | null, rule: PermissionRule | null): string {
  if (answer === null || (answer === 'always' && rule === null)) return '{}';
  const decision =
    answer === 'deny'
      ? { behavior: 'deny', message: DENIED }
      : answer === 'allow'
        ? { behavior: 'allow' }
        : { behavior: 'allow', updatedPermissions: [{ type: 'addRules', rules: [rule], behavior: 'allow', destination: 'localSettings' }] };
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } });
}
