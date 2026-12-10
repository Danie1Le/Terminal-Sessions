import { describe, expect, it, vi } from 'vitest';
import type { ApprovalAnswer } from '../shared/approval';
import { approvalWiring } from './approval-wiring';
import { createApprovals } from './approvals';
import type { HookEvent } from './hook-adapter';

const SESSION = '11111111-2222-4333-8444-555555555555';
const ask = { session_id: SESSION, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: 'npm test', rule: 'Bash(npm test)', tool_call: 'aaaaaaaaaaaaaaaa' };
const status = { type: 'status', id: SESSION, status: 'working' } as HookEvent;

function setup(listed: { id: string; canAnswer: boolean }[] = []) {
  const changed = vi.fn();
  const approvals = createApprovals({ onChange: changed });
  const dispatch = vi.fn();
  const wiring = approvalWiring({ approvals, listed: () => listed, dispatch });
  /** A forwarder's reply as the channel gives it: what it was told, and its going. */
  const reply = () => {
    const told: (ApprovalAnswer | null)[] = [];
    let gone = () => {};
    return { told, go: () => gone(), reply: { respond: (answer: ApprovalAnswer | null) => void told.push(answer), onGone: (listener: () => void) => void (gone = listener) } };
  };
  return { approvals, wiring, dispatch, reply };
}

describe('approvalWiring: the channel, the held Approvals and the Peek (#63)', () => {
  it('holds a terminal session’s Approval and passes the Peek’s answer to its forwarder', () => {
    const { approvals, wiring, reply } = setup();
    const forwarder = reply();
    wiring.onApproval({ ...ask, entrypoint: 'cli' }, forwarder.reply);
    const [shown] = approvals.list();
    expect(shown).toMatchObject({ session: SESSION, tool: 'Bash', rule: 'Bash(npm test)' });

    expect(wiring.answer({ id: shown.id, answer: 'allow' })).toBe(true);
    expect(wiring.answer({ id: shown.id, answer: 'allow' })).toBe(false);
    expect(forwarder.told).toEqual(['allow']);
  });

  it('gives no decision at once to a session not run in a terminal, by its environment or its transcript', () => {
    const { approvals, wiring, reply } = setup([{ id: SESSION, canAnswer: false }]);
    const desktop = reply();
    wiring.onApproval({ ...ask, entrypoint: 'claude-desktop' }, desktop.reply);
    const listedOff = reply();
    wiring.onApproval({ ...ask, entrypoint: 'cli' }, listedOff.reply);
    const malformed = reply();
    wiring.onApproval({ ...ask, session_id: 'not a session!' }, malformed.reply);

    expect([desktop.told, listedOff.told, malformed.told]).toEqual([[null], [null], [null]]);
    expect(approvals.list()).toEqual([]);
  });

  it('drops a held Approval when its forwarder goes, and when the session moves on; Status still flows', () => {
    const { approvals, wiring, dispatch, reply } = setup([{ id: SESSION, canAnswer: true }]);
    const killed = reply();
    wiring.onApproval(ask, killed.reply);
    killed.go();
    expect(approvals.list()).toEqual([]);

    const ran = reply();
    wiring.onApproval(ask, ran.reply);
    wiring.onEvent(status, { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_call: 'aaaaaaaaaaaaaaaa' });
    expect(ran.told).toEqual([null]);
    expect(approvals.list()).toEqual([]);
    expect(dispatch).toHaveBeenCalledWith(status);
  });
});
