import { randomBytes } from 'node:crypto';
import { isTerminalEntrypoint } from '../shared/entrypoint';
import { INPUT_MAX, NAME_MAX, plainField, REASON_MAX, type Approval, type ApprovalAnswer } from '../shared/approval';
import type { ApprovalField, StatusField } from '../shared/hook-fields';
import { isSessionId } from '../shared/session-id';

/** An Approval as the hook channel hears it, before the app gives it an id and a time. */
export type ApprovalRequest = Omit<Approval, 'id' | 'since'> & {
  /** Its forwarder's `tool_call` digest, if it sent one: the PostToolUse of this call carries the same. */
  call?: string;
};

const isCall = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{16}$/.test(value);

/** Longest rule text kept; the forwarder makes none over about 200 characters. */
const RULE_MAX = 300;

/**
 * The Approval request in `hook`, the fields a forwarder sent (APPROVAL_FIELDS), or null unless it
 * names a session and a tool. Another program running as the user can send one too, so every field
 * is capped and made plain text here (plainField), whatever the forwarder did.
 */
export function approvalRequest(hook: Record<string, unknown>): ApprovalRequest | null {
  // By the names the forwarder sends (shared/hook-fields.ts), so the two can't drift.
  const field = (name: StatusField | ApprovalField) => hook[name];
  const session = field('session_id');
  const tool = plainField(field('tool_name'), NAME_MAX);
  const call = field('tool_call');
  if (!isSessionId(session) || tool === null) return null;
  return {
    session,
    tool,
    input: plainField(field('tool_input'), INPUT_MAX) ?? '',
    reason: plainField(field('reason'), REASON_MAX),
    rule: plainField(field('rule'), RULE_MAX),
    ...(isCall(call) && { call }),
  };
}

/**
 * Whether the Peek answers an Approval for a session (#63 ruling, #62's entrypoint rule): only one
 * run in a terminal, by the forwarder's `entrypoint` (CLAUDE_CODE_ENTRYPOINT) and, once the session
 * is `listed`, by its transcript too (canAnswer). The desktop app's sessions and anything unknown get
 * no decision at once, so the app or terminal asks as usual and the Peek shows Open Claude.
 */
export function answeredHere(entrypoint: unknown, listed: { canAnswer: boolean } | undefined): boolean {
  if (entrypoint !== undefined && !isTerminalEntrypoint(entrypoint)) return false;
  if (listed !== undefined) return listed.canAnswer;
  return entrypoint !== undefined;
}

/** Tells the forwarder that waits for one request the answer, or no decision (null). */
export type Respond = (answer: ApprovalAnswer | null) => void;

/** What createApprovals needs: a clock and ids for tests, and whom to tell of a change. */
export interface ApprovalsDeps {
  now?: () => number;
  /** A fresh one-time id (32 hex digits); random unless a test says. */
  newId?: () => string;
  /** Told after each change, so the Peek is sent the new list. */
  onChange(): void;
}

/**
 * Hook events after which an Approval for the same session can no longer be waiting: the Agent
 * moved on (a new prompt, the turn's end), or the process started or ended. PostToolUse counts only
 * for the same tool (another may run alongside). Notification and PermissionRequest come while one
 * still waits.
 */
const SETTLING = new Set(['UserPromptSubmit', 'Stop', 'StopFailure', 'SessionStart', 'SessionEnd']);

/**
 * The Approvals the app holds for the Peek (#63): each request a blocking PermissionRequest hook
 * sent, while its forwarder waits. Each gets a one-time id; exactly one answer is taken per id, then
 * it is gone, and an id is never given again. A request also goes when its forwarder does (the
 * terminal answered first and Claude Code ended the hook, or it gave up), or when a later hook event
 * says the session moved on without it: answered elsewhere, cleared without an error.
 */
export function createApprovals({ now = Date.now, newId = () => randomBytes(16).toString('hex'), onChange }: ApprovalsDeps) {
  const held = new Map<string, { approval: Approval; call?: string; respond: Respond }>();

  /** Takes each of `ids` out, telling its forwarder `answer` unless it is gone (undefined); the Peek is told once. */
  function take(ids: string[], answer?: ApprovalAnswer | null): Approval | null {
    const taken = ids.flatMap((id) => {
      const entry = held.get(id);
      if (!entry) return [];
      held.delete(id);
      if (answer !== undefined) entry.respond(answer);
      return [entry.approval];
    });
    if (taken.length > 0) onChange();
    return taken[0] ?? null;
  }

  return {
    /** Holds `request` until it is answered, settled or gone; `respond` tells its forwarder. Answers its id. */
    add(request: ApprovalRequest, respond: Respond): string {
      const id = newId();
      const { call, ...shown } = request;
      held.set(id, { approval: { id, ...shown, since: now() }, call, respond });
      onChange();
      return id;
    },
    /**
     * The user's answer from the Peek: passed on once per id, and only for the request the Peek
     * shows (its session's oldest), so a click can't answer one queued behind it. Always only when
     * the request offers a rule. Answers the session it was for, or null if it isn't taken.
     */
    answer(id: string, answer: ApprovalAnswer): string | null {
      const entry = held.get(id);
      if (!entry || (answer === 'always' && entry.approval.rule === null)) return null;
      const shown = [...held.values()].find(({ approval }) => approval.session === entry.approval.session);
      if (shown !== entry) return null;
      return take([id], answer)?.session ?? null;
    },
    /** The forwarder waiting for `id` went: nothing to tell it. */
    gone: (id: string) => void take([id]),
    /**
     * Hook event `event` (with its `tool` and `call` digest, for PostToolUse) came for `session`: any
     * request it settles gets no decision. A PostToolUse settles one request only, the oldest for
     * the same call when both carry a digest, else for the same tool: the same call can wait twice.
     */
    settle(session: string, event: string, tool?: string, call?: string) {
      const mine = [...held].filter(([, entry]) => entry.approval.session === session);
      if (SETTLING.has(event)) return void take(mine.map(([id]) => id), null);
      if (event !== 'PostToolUse') return;
      const ran = mine.find(([, entry]) => tool === entry.approval.tool && (call === undefined || entry.call === undefined || call === entry.call));
      if (ran) take([ran[0]], null);
    },
    /** Every waiting request, oldest first. */
    list: (): Approval[] => [...held.values()].map(({ approval }) => approval),
    /** The app quits: every forwarder gets no decision, so the terminal asks as usual (under `claude -p`, the tool is denied). */
    clear() {
      take([...held.keys()], null);
    },
  };
}
