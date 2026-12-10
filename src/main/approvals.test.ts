import { describe, expect, it, vi } from 'vitest';
import { INPUT_MAX, type ApprovalAnswer } from '../shared/approval';
import { answeredHere, approvalRequest, createApprovals, type ApprovalRequest } from './approvals';

const SESSION = '11111111-2222-4333-8444-555555555555';
const OTHER = '99999999-2222-4333-8444-555555555555';
const write: ApprovalRequest = { session: SESSION, tool: 'Write', input: '{"file_path":"a.txt"}', reason: null, rule: 'Write' };

function setup() {
  let now = 1_000;
  let n = 0;
  const changed = vi.fn();
  const approvals = createApprovals({ now: () => now, newId: () => String(++n).padStart(32, '0'), onChange: changed });
  /** Adds `request`; returns its id and every answer its forwarder got. */
  const hold = (request: ApprovalRequest = write) => {
    const answers: (ApprovalAnswer | null)[] = [];
    const id = approvals.add(request, (answer) => answers.push(answer));
    return { id, answers };
  };
  return { approvals, hold, changed, tick: (ms: number) => (now += ms) };
}

describe('Approvals held for the Peek (#63)', () => {
  it('lists each request with a one-time id and when it was heard', () => {
    const { approvals, hold, changed } = setup();
    const { id } = hold();
    expect(approvals.list()).toEqual([{ id, ...write, since: 1_000 }]);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('takes exactly one answer per id, passes it to the waiting forwarder and lists it no more', () => {
    const { approvals, hold } = setup();
    const { id, answers } = hold();
    expect(approvals.answer(id, 'allow')).toBe(SESSION);
    expect(approvals.answer(id, 'deny')).toBeNull();
    expect(approvals.answer(id, 'allow')).toBeNull();
    expect(answers).toEqual(['allow']);
    expect(approvals.list()).toEqual([]);
  });

  it('takes Always only for a request that offers a rule; refused, it stays held', () => {
    const { approvals, hold } = setup();
    const { id, answers } = hold({ ...write, rule: null });
    expect(approvals.answer(id, 'always')).toBeNull();
    expect(approvals.list().map((approval) => approval.id)).toEqual([id]);
    expect(approvals.answer(id, 'deny')).toBe(SESSION);
    expect(answers).toEqual(['deny']);
  });

  it("takes an answer only for the request the Peek shows: its session's oldest", () => {
    const { approvals, hold } = setup();
    const first = hold();
    const second = hold();
    const theirs = hold({ ...write, session: OTHER });
    expect(approvals.answer(second.id, 'allow')).toBeNull(); // Queued behind the first: never drawn.
    expect(approvals.answer(theirs.id, 'deny')).toBe(OTHER); // Another session's own oldest.
    expect(approvals.answer(first.id, 'allow')).toBe(SESSION);
    expect(approvals.answer(second.id, 'allow')).toBe(SESSION);
    expect([first.answers, second.answers, theirs.answers]).toEqual([['allow'], ['allow'], ['deny']]);
  });

  it('refuses an id it never gave', () => {
    const { approvals, hold } = setup();
    const { answers } = hold();
    expect(approvals.answer('f'.repeat(32), 'allow')).toBeNull();
    expect(answers).toEqual([]);
  });

  it('never gives an id twice, even after the first is answered', () => {
    const { approvals, hold } = setup();
    const first = hold();
    approvals.answer(first.id, 'deny');
    const second = hold();
    expect(second.id).not.toBe(first.id);
    expect(approvals.answer(first.id, 'allow')).toBeNull();
    expect(second.answers).toEqual([]);
  });

  it('drops a request whose forwarder went (answered in the terminal, or timed out) without answering it', () => {
    const { approvals, hold, changed } = setup();
    const { id, answers } = hold();
    approvals.gone(id);
    expect(approvals.list()).toEqual([]);
    expect(approvals.answer(id, 'allow')).toBeNull();
    expect(answers).toEqual([]);
    expect(changed).toHaveBeenCalledTimes(2);
    approvals.gone(id); // Twice: nothing more.
    expect(changed).toHaveBeenCalledTimes(2);
  });

  describe('answered elsewhere: the session moved on without our answer', () => {
    it('a later event for the session settles its requests with no decision', () => {
      const { approvals, hold } = setup();
      const mine = hold();
      const theirs = hold({ ...write, session: OTHER });
      approvals.settle(SESSION, 'Stop');
      expect(mine.answers).toEqual([null]);
      expect(theirs.answers).toEqual([]);
      expect(approvals.list().map(({ session }) => session)).toEqual([OTHER]);
    });

    it('PostToolUse settles one request only, the oldest, when two wait with the same call (the same command twice)', () => {
      const { approvals, hold } = setup();
      const first = hold({ ...write, call: 'aaaaaaaaaaaaaaaa' });
      const second = hold({ ...write, call: 'aaaaaaaaaaaaaaaa' });
      approvals.settle(SESSION, 'PostToolUse', 'Write', 'aaaaaaaaaaaaaaaa');
      expect([first.answers, second.answers]).toEqual([[null], []]);
      expect(approvals.list().map((approval) => approval.id)).toEqual([second.id]);
    });

    it('PostToolUse settles only the same call when both carry one: another call of that tool may run alongside', () => {
      const { approvals, hold } = setup();
      const { answers } = hold({ ...write, call: 'aaaaaaaaaaaaaaaa' });
      approvals.settle(SESSION, 'PostToolUse', 'Write', 'bbbbbbbbbbbbbbbb');
      expect(answers).toEqual([]);
      approvals.settle(SESSION, 'PostToolUse', 'Write', 'aaaaaaaaaaaaaaaa');
      expect(answers).toEqual([null]);
    });

    it('PostToolUse settles only a request for the same tool: another tool may run alongside', () => {
      const { approvals, hold } = setup();
      const { answers } = hold();
      approvals.settle(SESSION, 'PostToolUse', 'Read');
      expect(answers).toEqual([]);
      approvals.settle(SESSION, 'PostToolUse', 'Write');
      expect(answers).toEqual([null]);
    });

    it('a Notification or another PermissionRequest for the session settles nothing', () => {
      const { approvals, hold } = setup();
      const { answers } = hold();
      approvals.settle(SESSION, 'Notification');
      approvals.settle(SESSION, 'PermissionRequest', 'Bash');
      expect(answers).toEqual([]);
      expect(approvals.list()).toHaveLength(1);
    });

    it('every ending event settles: prompt, stop, failure, start and end', () => {
      for (const event of ['UserPromptSubmit', 'Stop', 'StopFailure', 'SessionStart', 'SessionEnd']) {
        const { approvals, hold } = setup();
        const { answers } = hold();
        approvals.settle(SESSION, event);
        expect(answers, event).toEqual([null]);
      }
    });
  });

  it('clear() gives every waiting forwarder no decision (the app quits)', () => {
    const { approvals, hold } = setup();
    const a = hold();
    const b = hold({ ...write, session: OTHER });
    approvals.clear();
    expect([a.answers, b.answers]).toEqual([[null], [null]]);
    expect(approvals.list()).toEqual([]);
  });
});

describe('approvalRequest: what the app takes from a forwarder', () => {
  const hook = { session_id: SESSION, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: 'npm test', reason: 'Run the tests', rule: 'Bash(npm test)', nonce: 'n' };

  it('keeps the session, tool, input, reason and rule', () => {
    expect(approvalRequest(hook)).toEqual({ session: SESSION, tool: 'Bash', input: 'npm test', reason: 'Run the tests', rule: 'Bash(npm test)' });
    expect(approvalRequest({ ...hook, reason: undefined, rule: undefined, tool_input: undefined })).toEqual({ session: SESSION, tool: 'Bash', input: '', reason: null, rule: null });
  });

  it("keeps the forwarder's 16-hex call digest, and drops a malformed one", () => {
    expect(approvalRequest({ ...hook, tool_call: '0123456789abcdef' })).toMatchObject({ call: '0123456789abcdef' });
    for (const call of ['0123456789ABCDEF', '0123', `${'0'.repeat(16)}x`, 7]) {
      expect(approvalRequest({ ...hook, tool_call: call }), String(call)).not.toHaveProperty('call');
    }
  });

  it('refuses a request with no session id or tool name', () => {
    expect(approvalRequest({ ...hook, session_id: 'not an id!' })).toBeNull();
    expect(approvalRequest({ ...hook, tool_name: '' })).toBeNull();
    expect(approvalRequest({ ...hook, tool_name: 7 })).toBeNull();
  });

  it('caps every field and shows control characters as visible marks, whatever another local program sent', () => {
    const request = approvalRequest({ ...hook, tool_name: `Bash\u001b${'x'.repeat(500)}`, tool_input: `\u001b[2J${'y'.repeat(INPUT_MAX * 2)}`, reason: 'r'.repeat(5_000), rule: '<b>Bash</b>' })!;
    expect(request.tool.startsWith('Bash␛')).toBe(true);
    expect(request.tool.length).toBeLessThanOrEqual(128);
    expect(request.input).toHaveLength(INPUT_MAX);
    expect(request.input.startsWith('␛[2J')).toBe(true);
    expect(request.reason!.length).toBeLessThanOrEqual(500);
    expect(request.rule).toBe('<b>Bash</b>'); // Drawn as text by the page.
    expect(approvalRequest({ ...hook, rule: `Bash(${'x'.repeat(1_000)})` })!.rule!.length).toBeLessThanOrEqual(300);
  });
});

describe('answeredHere: which sessions the Peek may answer (#62 entrypoint rule)', () => {
  const listed = (canAnswer: boolean) => ({ canAnswer });

  it('a terminal (cli or sdk-cli) by the forwarder\'s environment, and by the transcript when listed', () => {
    expect(answeredHere('cli', undefined)).toBe(true);
    expect(answeredHere('sdk-cli', listed(true))).toBe(true);
    expect(answeredHere(undefined, listed(true))).toBe(true);
  });

  it('never the desktop app or anything unknown: those show Open Claude, and the terminal asks at once', () => {
    expect(answeredHere('claude-desktop', listed(true))).toBe(false);
    expect(answeredHere('claude-vscode', undefined)).toBe(false);
    expect(answeredHere('cli', listed(false))).toBe(false); // The transcript says another program ran it too.
    expect(answeredHere(undefined, undefined)).toBe(false);
    expect(answeredHere(undefined, listed(false))).toBe(false);
  });
});
