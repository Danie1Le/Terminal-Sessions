import type { SessionSummary } from '../providers/provider';
import type { ApprovalChoice } from '../shared/approval';
import { answeredHere, approvalRequest, type createApprovals } from './approvals';
import type { HookEvent } from './hook-adapter';
import type { ApprovalReply } from './hook-channel';
import { CLAUDE_CODE } from '../shared/provider-keys';

export interface ApprovalWiringDeps {
  approvals: ReturnType<typeof createApprovals>;
  /** The Session list as last read: whether a session's Approvals may be answered (canAnswer). */
  listed(): readonly Pick<SessionSummary, 'id' | 'canAnswer'>[];
  /** The key of the Provider that listed session `id` last (ProviderSet.providerOf), if any did. */
  providerOf(id: string): string | undefined;
  /** Feeds a hook's Status to the state machine. */
  dispatch(event: HookEvent): void;
}

const text = (value: unknown) => (typeof value === 'string' ? value : undefined);

/** The Provider whose hook entry ran the forwarder that sent `hook` (#149); an untagged one is Claude Code's, as the forwarder's own default. */
const taggedFor = (hook: Record<string, unknown>) => text(hook.provider) ?? CLAUDE_CODE;

/**
 * How main joins the hook channel, the Approvals it holds and the Peek (#63, ADR 0003): the
 * channel's two callbacks and the Peek's answer handler.
 */
export function approvalWiring({ approvals, listed, providerOf, dispatch }: ApprovalWiringDeps) {
  /**
   * Whether `hook`'s event may speak for session `id` (#149, no cross-firing): only if the Provider
   * whose entry ran it lists the session, so another tool's Claude-shaped event can't land on the
   * wrong row. A Claude Code event may also come for a session no Provider lists yet: its
   * SessionStart, and often its first prompt, come before its transcript does (#62), and a quick
   * first turn's Stop can beat the list's next read of it, so every event is kept, not just those two.
   * The cost: another tool that runs our Claude Code entry (research 0004) can set a Status, and a
   * Done card, for its own session; never an Approval, which needs a listed terminal session.
   */
  function fromItsProvider(id: string, hook: Record<string, unknown>) {
    const tag = taggedFor(hook);
    const owner = providerOf(id);
    return owner === tag || (owner === undefined && tag === CLAUDE_CODE);
  }

  return {
    /** Every hook event: a session that moved on had its Approval answered elsewhere (the terminal), so it goes; then its Status. */
    onEvent(event: HookEvent, hook: Record<string, unknown>) {
      if (!fromItsProvider(event.id, hook)) return;
      const name = text(hook.hook_event_name);
      if (name !== undefined) approvals.settle(event.id, name, text(hook.tool_name), text(hook.tool_call));
      dispatch(event);
    },
    /**
     * A PermissionRequest waiting for an answer: held for the Peek if a terminal runs its Claude Code
     * session, else no decision at once. Codex's own dialog answers its Approvals (#149): its forwarder
     * never asks, and this refuses one tagged Codex anyway, so neither check alone decides.
     */
    onApproval(hook: Record<string, unknown>, reply: ApprovalReply) {
      const request = approvalRequest(hook);
      if (!request || taggedFor(hook) !== CLAUDE_CODE || !answeredHere(hook.entrypoint, listed().find(({ id }) => id === request.session))) return reply.respond(null);
      const id = approvals.add(request, reply.respond);
      reply.onGone(() => approvals.gone(id));
    },
    /** The Peek's answer: whether it was taken. */
    answer: ({ id, answer }: ApprovalChoice) => approvals.answer(id, answer) !== null,
  };
}
