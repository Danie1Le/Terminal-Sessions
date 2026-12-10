import { randomBytes } from 'node:crypto';
import { isTerminalEntrypoint } from '../providers/claude-code';
import { INPUT_MAX, NAME_MAX, plainField, REASON_MAX, type Approval, type ApprovalAnswer } from '../shared/approval';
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
  const tool = plainField(hook.tool_name, NAME_MAX);
  if (!isSessionId(hook.session_id) || tool === null) return null;
  return {
    session: hook.session_id,
    tool,
    input: plainField(hook.tool_input, INPUT_MAX) ?? '',
    reason: plainField(hook.reason, REASON_MAX),
    rule: plainField(hook.rule, RULE_MAX),
    ...(isCall(hook.tool_call) && { call: hook.tool_call }),
  };
}

/**
 * Whether the Peek answers an Approval for a session (#63 ruling, #62's entrypoint rule): only one
 * run in a terminal, by the forwarder's `entrypoint` (CLAUDE_CODE_ENTRYPOINT) and, once the session
 * is `listed`, by its transcript too (canReply). The desktop app's sessions and anything unknown get
 * no decision at once, so the app or terminal asks as usual and the Peek shows Open Claude.
 */
export function answeredHere(entrypoint: unknown, listed: { canReply: boolean } | undefined): boolean {
  if (entrypoint !== undefined && !isTerminalEntrypoint(entrypoint)) return false;
  if (listed !== undefined) return listed.canReply;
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
    /** The user's answer from the Peek: passed on once per id. Answers the session it was for, or null if `id` waits no more. */
    answer: (id: string, answer: ApprovalAnswer): string | null => take([id], answer)?.session ?? null,
    /** The forwarder waiting for `id` went: nothing to tell it. */
    gone: (id: string) => void take([id]),
    /**
     * Hook event `event` (with its `tool` and `call` digest, for PostToolUse) came for `session`: any
     * request it settles gets no decision. A PostToolUse settles the same call when both carry a
     * digest, else any request for the same tool.
     */
    settle(session: string, event: string, tool?: string, call?: string) {
      const settled = [...held].filter(([, entry]) => {
        if (entry.approval.session !== session) return false;
        const sameCall = tool === entry.approval.tool && (call === undefined || entry.call === undefined || call === entry.call);
        return SETTLING.has(event) || (event === 'PostToolUse' && sameCall);
      });
      take(settled.map(([id]) => id), null);
    },
    /** Every waiting request, oldest first. */
    list: (): Approval[] => [...held.values()].map(({ approval }) => approval),
    /** The app quits: every forwarder gets no decision, so the terminal asks as usual. */
    clear() {
      take([...held.keys()], null);
    },
  };
}
