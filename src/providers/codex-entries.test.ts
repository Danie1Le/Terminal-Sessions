import { describe, expect, it } from 'vitest';
import { isSubagent, newestReply, threadItems, turnInterrupted, turnOpen, userTexts } from './codex-entries';

// What Codex's rollout lines say (#133), line by line, in the shapes research 0004 documents.
const line = (type: string, payload: unknown) => ({ timestamp: '2026-12-09T08:00:00.000Z', type, payload });
const said = (role: string, ...parts: string[]) =>
  line('response_item', { type: 'message', role, content: parts.map((text) => ({ type: role === 'assistant' ? 'output_text' : 'input_text', text })) });
const event = (payload: object) => line('event_msg', payload);
const call = (name: string, args: object) => line('response_item', { type: 'function_call', name, arguments: JSON.stringify(args), call_id: 'c' });

describe('userTexts', () => {
  it("keeps what the user typed, past the context Codex sends as the user's", () => {
    const injected = ['<environment_context>\n<cwd>C:\\x</cwd>\n</environment_context>', '# AGENTS.md instructions for C:\\x\n\nBe brief.', '<user_instructions>Be brief.</user_instructions>', '<user_shell_command>ls</user_shell_command>'];

    expect(userTexts(said('user', ...injected, 'Fix the build'))).toEqual(['Fix the build']);
    expect(userTexts(said('user', '<div> is a tag I typed'))).toEqual(['<div> is a tag I typed']);
  });

  it("is empty for the developer's and the Agent's messages, and for any other line", () => {
    expect(userTexts(said('developer', 'Sandbox: read-only'))).toEqual([]);
    expect(userTexts(said('assistant', 'Hi'))).toEqual([]);
    expect(userTexts(event({ type: 'user_message', message: 'Fix the build' }))).toEqual([]);
    expect(userTexts(line('response_item', 'not an object'))).toEqual([]);
  });
});

describe('threadItems', () => {
  it('names each tool call by what it acts on', () => {
    expect(
      threadItems([
        call('shell', { command: ['bash', '-lc', 'npm test\nnpm run build'] }),
        call('shell', { command: ['git', 'status'] }),
        call('shell_command', { command: 'rg TODO' }),
        call('read_file', { path: 'src/a.ts' }),
        call('view_image', {}),
        line('response_item', { type: 'function_call', name: 'odd', arguments: '{not json' }),
        line('response_item', { type: 'custom_tool_call', name: 'apply_patch', input: '*** Begin Patch\n*** Add File: docs/new.md\n+# New\n+\n*** End Patch' }),
        line('response_item', { type: 'custom_tool_call', name: 'js_repl', input: 'console.log(1)\nmore' }),
        line('response_item', { type: 'function_call', name: ' ', arguments: '{}' }),
      ]),
    ).toEqual([
      { kind: 'tool', tool: 'shell', target: 'npm test', change: null },
      { kind: 'tool', tool: 'shell', target: 'git status', change: null },
      { kind: 'tool', tool: 'shell_command', target: 'rg TODO', change: null },
      { kind: 'tool', tool: 'read_file', target: 'src/a.ts', change: null },
      { kind: 'tool', tool: 'view_image', target: '', change: null },
      { kind: 'tool', tool: 'odd', target: '', change: null },
      { kind: 'tool', tool: 'apply_patch', target: 'docs/new.md', change: { added: 2, removed: 0 } },
      { kind: 'tool', tool: 'js_repl', target: 'console.log(1)', change: null },
    ]);
  });

  it("joins a message's text parts and skips reasoning and tool output", () => {
    expect(
      threadItems([
        said('assistant', 'First part.', 'Second part.'),
        line('response_item', { type: 'reasoning', summary: [], encrypted_content: 'x' }),
        line('response_item', { type: 'function_call_output', call_id: 'c', output: 'lots' }),
      ]),
    ).toEqual([{ kind: 'agent', text: 'First part.\n\nSecond part.' }]);
  });
});

describe('turnOpen', () => {
  const started = (turn: string) => event({ type: 'task_started', turn_id: turn });

  it('is true while the newest turn has no end with its id, false once one ends it, completed or interrupted', () => {
    expect(turnOpen([started('t1')])).toBe(true);
    expect(turnOpen([started('t1'), event({ type: 'task_complete', turn_id: 't1' })])).toBe(false);
    expect(turnOpen([started('t1'), event({ type: 'turn_aborted', turn_id: 't1', reason: 'interrupted' })])).toBe(false);
    expect(turnOpen([started('t1'), started('t2'), event({ type: 'task_complete', turn_id: 't1' })])).toBe(true);
  });

  it('lets an end with no turn id close the newest start, and an end close a start with no id', () => {
    expect(turnOpen([started('t1'), event({ type: 'turn_aborted', reason: 'interrupted' })])).toBe(false);
    expect(turnOpen([event({ type: 'task_started' }), event({ type: 'task_complete', turn_id: 't1' })])).toBe(false);
  });

  it('is false for an end whose start is out of sight, and undefined with no turn event at all', () => {
    expect(turnOpen([event({ type: 'turn_complete', turn_id: 't0' })])).toBe(false);
    expect(turnOpen([said('user', 'Hi'), event({ type: 'token_count' })])).toBeUndefined();
  });
});

describe('newestReply', () => {
  const ended = (message: string | null) => event({ type: 'task_complete', turn_id: 't', last_agent_message: message });

  it("previews the newest turn end's last reply", () => {
    expect(newestReply([ended('Old'), ended('## Done\nAll tests pass.')])).toBe('Done All tests pass.');
    expect(newestReply([said('assistant', 'Not a turn end')])).toBeNull();
  });

  it('is null when the newest turn ended with no reply, never an older turn\'s', () => {
    expect(newestReply([ended('Old'), ended(null)])).toBeNull();
    expect(newestReply([ended('Old'), event({ type: 'task_started', turn_id: 't2' }), event({ type: 'turn_aborted', turn_id: 't2', reason: 'interrupted' })])).toBeNull();
  });
});

describe('turnInterrupted', () => {
  const started = (turn: string) => event({ type: 'task_started', turn_id: turn });

  it('is true once a Working turn is interrupted, and false again when the next turn starts or one completes', () => {
    const working = [started('t1')];
    const interrupted = [...working, event({ type: 'turn_aborted', turn_id: 't1', reason: 'interrupted' })];

    expect(turnInterrupted(working)).toBe(false);
    expect(turnInterrupted(interrupted)).toBe(true);
    expect(turnInterrupted([...interrupted, started('t2')])).toBe(false);
    expect(turnInterrupted([...interrupted, started('t2'), event({ type: 'task_complete', turn_id: 't2', last_agent_message: 'Done' })])).toBe(false);
    expect(turnInterrupted([said('user', 'Hi')])).toBe(false);
  });
});

describe('isSubagent', () => {
  it("knows a sub-agent's thread by its source, in either form, or its thread source", () => {
    expect(isSubagent({ source: { subagent: 'review' } })).toBe(true);
    expect(isSubagent({ source: 'subagent' })).toBe(true);
    expect(isSubagent({ source: 'cli', thread_source: 'subagent' })).toBe(true);
    expect(isSubagent({ source: 'vscode', originator: 'Codex Desktop' })).toBe(false);
  });
});
