import { describe, expect, it, vi } from 'vitest';
import type { ApprovalAnswer } from '../shared/approval';
import { approvalWiring } from './approval-wiring';
import { createApprovals } from './approvals';
import type { HookEvent } from './hook-adapter';

const SESSION = '11111111-2222-4333-8444-555555555555';
const ask = { session_id: SESSION, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: 'npm test', rule: 'Bash(npm test)', tool_call: 'aaaaaaaaaaaaaaaa' };
const status = { type: 'status', id: SESSION, status: 'working' } as HookEvent;

function setup(listed: { id: string; canAnswer: boolean }[] = [], listedBy: Record<string, string> = {}) {
  const changed = vi.fn();
  const approvals = createApprovals({ onChange: changed });
  const dispatch = vi.fn();
  const wiring = approvalWiring({ approvals, listed: () => listed, providerOf: (id) => listedBy[id], dispatch });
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

  it("drops an event its Provider doesn't list (#149): a Codex event for a session Codex hasn't listed, or one another Provider lists", () => {
    const CODEX_ID = '019b0000-0000-7000-8000-000000000001';
    const { approvals, wiring, dispatch, reply } = setup([{ id: SESSION, canAnswer: true }], { [SESSION]: 'claude-code', [CODEX_ID]: 'codex' });
    const held = reply();
    wiring.onApproval(ask, held.reply);
    const event = (id: string) => ({ ...status, id }) as HookEvent;

    // A Claude-shaped event Codex's entry ran, for Claude Code's session: neither shown nor settling its Approval.
    wiring.onEvent(event(SESSION), { hook_event_name: 'Stop', provider: 'codex' });
    wiring.onEvent(event('019b0000-0000-7000-8000-00000000ffff'), { hook_event_name: 'Stop', provider: 'codex' });
    wiring.onEvent(event(CODEX_ID), { hook_event_name: 'Stop', provider: 'claude-code' });
    wiring.onEvent(event(CODEX_ID), { hook_event_name: 'Stop', provider: 'grok' });
    expect(dispatch).not.toHaveBeenCalled();
    expect(approvals.list()).toHaveLength(1);

    wiring.onEvent(event(CODEX_ID), { hook_event_name: 'Stop', provider: 'codex' });
    expect(dispatch).toHaveBeenCalledExactlyOnceWith(event(CODEX_ID));
  });

  it('keeps a Claude Code event for a session no Provider lists yet: its SessionStart comes before its transcript (#62)', () => {
    const { wiring, dispatch } = setup();
    wiring.onEvent(status, { hook_event_name: 'SessionStart', provider: 'claude-code' });
    wiring.onEvent(status, { hook_event_name: 'UserPromptSubmit' }); // Untagged: Claude Code's, as the forwarder's own default.
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it('never holds an Approval tagged for another Provider: Codex answers its own (#149)', () => {
    const { approvals, wiring, reply } = setup([{ id: SESSION, canAnswer: true }], { [SESSION]: 'codex' });
    const forwarder = reply();
    wiring.onApproval({ ...ask, provider: 'codex' }, forwarder.reply);
    expect(forwarder.told).toEqual([null]);
    expect(approvals.list()).toEqual([]);
  });
});
