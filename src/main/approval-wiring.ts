import type { SessionSummary } from '../providers/provider';
import type { ApprovalChoice } from '../shared/approval';
import { answeredHere, approvalRequest, type createApprovals } from './approvals';
import type { HookEvent } from './hook-adapter';
import type { ApprovalReply } from './hook-channel';

export interface ApprovalWiringDeps {
  approvals: ReturnType<typeof createApprovals>;
  /** The Session list as last read: whether a session's Approvals may be answered (canAnswer). */
  listed(): readonly Pick<SessionSummary, 'id' | 'canAnswer'>[];
  /** Feeds a hook's Status to the state machine. */
  dispatch(event: HookEvent): void;
}

const text = (value: unknown) => (typeof value === 'string' ? value : undefined);

/**
 * How main joins the hook channel, the Approvals it holds and the Peek (#63, ADR 0003): the
 * channel's two callbacks and the Peek's answer handler.
 */
export function approvalWiring({ approvals, listed, dispatch }: ApprovalWiringDeps) {
  return {
    /** Every hook event: a session that moved on had its Approval answered elsewhere (the terminal), so it goes; then its Status. */
    onEvent(event: HookEvent, hook: Record<string, unknown>) {
      const name = text(hook.hook_event_name);
      if (name !== undefined) approvals.settle(event.id, name, text(hook.tool_name), text(hook.tool_call));
      dispatch(event);
    },
    /** A PermissionRequest waiting for an answer: held for the Peek if a terminal runs its session, else no decision at once. */
    onApproval(hook: Record<string, unknown>, reply: ApprovalReply) {
      const request = approvalRequest(hook);
      if (!request || !answeredHere(hook.entrypoint, listed().find(({ id }) => id === request.session))) return reply.respond(null);
      const id = approvals.add(request, reply.respond);
      reply.onGone(() => approvals.gone(id));
    },
    /** The Peek's answer: whether it was taken. */
    answer: ({ id, answer }: ApprovalChoice) => approvals.answer(id, answer) !== null,
  };
}
