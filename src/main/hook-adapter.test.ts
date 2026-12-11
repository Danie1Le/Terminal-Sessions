import { describe, expect, it } from 'vitest';
import { eventFromHook } from './hook-adapter';

// Payloads shaped like Claude Code's hook input (code.claude.com/docs/en/hooks), Windows paths included.
const common = {
  session_id: 'abc123',
  transcript_path: 'C:\\Users\\me\\.claude\\projects\\repo\\abc123.jsonl',
  cwd: 'C:\\Users\\me\\code\\Terminal-Sessions',
  permission_mode: 'default',
};

describe('hook adapter', () => {
  it('turns UserPromptSubmit into Working, named after the folder the Code session runs in', () => {
    const payload = { ...common, hook_event_name: 'UserPromptSubmit', prompt: 'Write a factorial function' };

    expect(eventFromHook(payload)).toEqual({ type: 'status', id: 'abc123', name: 'Terminal-Sessions', status: 'working', preview: null });
  });

  it('turns Stop into Done previewing the first sentences of the reply, on one line', () => {
    const payload = {
      ...common,
      hook_event_name: 'Stop',
      stop_hook_active: false,
      last_assistant_message: "\n## Summary\n\n  I've completed the refactoring.  \nHere's a summary...",
      background_tasks: [],
      session_crons: [],
    };

    expect(eventFromHook(payload)).toEqual({
      type: 'status',
      id: 'abc123',
      name: 'Terminal-Sessions',
      status: 'done',
      preview: "Summary I've completed the refactoring. Here's a summary...",
    });
  });

  it.each([
    ['no reply text', {}],
    ['an empty reply', { last_assistant_message: '' }],
    ['a blank reply', { last_assistant_message: ' \n\t\n' }],
    ['a reply that is not text', { last_assistant_message: 42 }],
  ])('turns Stop with %s into Done with no preview', (_case, extra) => {
    const status = eventFromHook({ ...common, hook_event_name: 'Stop', ...extra });

    expect(status).toEqual({ type: 'status', id: 'abc123', name: 'Terminal-Sessions', status: 'done', preview: null });
  });

  it('cuts a long reply to a 240-character preview, ending in an ellipsis', () => {
    const status = eventFromHook({ ...common, hook_event_name: 'Stop', last_assistant_message: 'x'.repeat(5_000) });

    expect(status).toMatchObject({ preview: `${'x'.repeat(239)}…` });
  });

  it('keeps a reply of exactly 240 characters whole', () => {
    const status = eventFromHook({ ...common, hook_event_name: 'Stop', last_assistant_message: 'x'.repeat(240) });

    expect(status).toMatchObject({ preview: 'x'.repeat(240) });
  });

  it('turns StopFailure (a turn that ended on an API error) into Done with no reply line', () => {
    const payload = { ...common, hook_event_name: 'StopFailure', error: 'rate_limit' };

    expect(eventFromHook(payload)).toEqual({ type: 'status', id: 'abc123', name: 'Terminal-Sessions', status: 'done', preview: null });
  });

  it('refuses a session_id the Peek would refuse: too long, so a local poster cannot pin memory, or not an id at all', () => {
    for (const session_id of ['i'.repeat(129), 'i'.repeat(5_000), '../a', 'a b']) {
      expect(eventFromHook({ ...common, session_id, hook_event_name: 'Stop' }), session_id).toBeNull();
      expect(eventFromHook({ ...common, session_id, hook_event_name: 'SessionEnd' }), session_id).toBeNull();
    }
    expect(eventFromHook({ ...common, session_id: 'i'.repeat(128), hook_event_name: 'SessionEnd' })).toEqual({ type: 'codeSessionEnded', id: 'i'.repeat(128) });
  });

  it('cuts a very long session_title to 200 characters', () => {
    const payload = { ...common, hook_event_name: 'UserPromptSubmit', session_title: 't'.repeat(5_000) };

    expect(eventFromHook(payload)).toMatchObject({ name: 't'.repeat(200) });
  });

  it('cuts a very long folder name to 200 characters', () => {
    const payload = { ...common, cwd: `/home/${'d'.repeat(5_000)}`, hook_event_name: 'UserPromptSubmit' };

    expect(eventFromHook(payload)).toMatchObject({ name: 'd'.repeat(200) });
  });

  it('turns a permission_prompt Notification into Needs approval', () => {
    const payload = {
      ...common,
      hook_event_name: 'Notification',
      message: 'Claude needs your permission to use Bash',
      notification_type: 'permission_prompt',
    };

    expect(eventFromHook(payload)).toEqual({ type: 'status', id: 'abc123', name: 'Terminal-Sessions', status: 'needs-approval', preview: null });
  });

  it('turns a PermissionRequest into Needs approval at once: `claude -p` sends no Notification (#63)', () => {
    const payload = { ...common, hook_event_name: 'PermissionRequest', tool_name: 'Write', tool_input: { file_path: 'x' } };

    expect(eventFromHook(payload)).toEqual({ type: 'status', id: 'abc123', name: 'Terminal-Sessions', status: 'needs-approval', preview: null });
  });

  it.each(['idle_prompt', 'auth_success', 'elicitation_dialog', undefined])('ignores a %s Notification', (notification_type) => {
    expect(eventFromHook({ ...common, hook_event_name: 'Notification', message: 'hi', notification_type })).toBeNull();
  });

  it.each(['startup', 'resume', 'clear', 'fork'])('discovers a Code session on SessionStart (%s) as Idle, opened by a process (#62)', (source) => {
    const payload = { ...common, hook_event_name: 'SessionStart', source, model: 'claude-opus-5' };

    expect(eventFromHook(payload)).toEqual({ type: 'status', id: 'abc123', name: 'Terminal-Sessions', status: 'idle', preview: null, opened: true });
  });

  it("passes on the marker of a reply the app started (#62), on any event, and drops one that isn't 16 hex digits", () => {
    const marker = '0123456789abcdef';
    expect(eventFromHook({ ...common, hook_event_name: 'SessionStart', source: 'resume', reply_marker: marker })).toMatchObject({ opened: true, marker });
    expect(eventFromHook({ ...common, hook_event_name: 'SessionEnd', reply_marker: marker })).toEqual({ type: 'codeSessionEnded', id: 'abc123', marker });
    for (const bad of ['0123456789ABCDEF', '0123', 'x'.repeat(16), 42]) {
      expect(eventFromHook({ ...common, hook_event_name: 'SessionEnd', reply_marker: bad })).toEqual({ type: 'codeSessionEnded', id: 'abc123' });
    }
  });

  it('ignores SessionStart after a compaction, which happens mid-turn and changes nothing', () => {
    expect(eventFromHook({ ...common, hook_event_name: 'SessionStart', source: 'compact' })).toBeNull();
  });

  it('prefers the Code session title the user set over the folder name', () => {
    const payload = { ...common, hook_event_name: 'UserPromptSubmit', prompt: 'hi', session_title: 'Fix login bug' };

    expect(eventFromHook(payload)).toMatchObject({ name: 'Fix login bug' });
  });

  it.each([
    ['a macOS folder', '/Users/me/code/overlay/', 'overlay'],
    ['a drive root', 'C:\\', 'Code session'],
    ['no folder', undefined, 'Code session'],
    ['a folder that is not text', 7, 'Code session'],
  ])('names a Code session in %s', (_case, cwd, name) => {
    expect(eventFromHook({ session_id: 's', cwd, hook_event_name: 'UserPromptSubmit' })).toMatchObject({ name });
  });

  it('ignores unknown fields', () => {
    const payload = { ...common, hook_event_name: 'UserPromptSubmit', prompt: 'hi', effort: { level: 'high' }, future_field: [1] };

    expect(eventFromHook(payload)).toMatchObject({ status: 'working' });
  });

  it('turns a Codex Interrupt into Idle with no reply (#149): a stopped turn is not Done, and no Stop follows it', () => {
    const payload = { session_id: '019b0000-0000-7000-8000-000000000001', turn_id: 't1', cwd: '/home/me/app', model: 'gpt-5', permission_mode: 'default', transcript_path: null, hook_event_name: 'Interrupt' };

    expect(eventFromHook(payload)).toEqual({ type: 'status', id: payload.session_id, name: 'app', status: 'idle', preview: null });
  });

  it('turns PostToolUse back into Working, so an answered Approval stops showing blue', () => {
    const payload = {
      ...common,
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'npm test' },
      tool_response: { stdout: 'ok' },
      tool_use_id: 'toolu_1',
      duration_ms: 1200,
    };

    expect(eventFromHook(payload)).toEqual({ type: 'status', id: 'abc123', name: 'Terminal-Sessions', status: 'working', preview: null });
  });

  it.each(['clear', 'resume', 'logout', 'prompt_input_exit', 'other', undefined])('reports the Code session gone on SessionEnd (%s)', (reason) => {
    expect(eventFromHook({ ...common, hook_event_name: 'SessionEnd', reason })).toEqual({ type: 'codeSessionEnded', id: 'abc123' });
  });

  it.each(['PreToolUse', 'SubagentStop', 'SomethingNew'])('ignores the %s event', (event) => {
    expect(eventFromHook({ ...common, hook_event_name: event })).toBeNull();
  });

  it.each([
    ['null', null],
    ['a string', 'Stop'],
    ['an array', [common]],
    ['no session id', { ...common, session_id: undefined, hook_event_name: 'Stop' }],
    ['an empty session id', { ...common, session_id: '', hook_event_name: 'Stop' }],
    ['a session id that is not text', { ...common, session_id: 5, hook_event_name: 'Stop' }],
    ['no event name', { ...common }],
  ])('ignores a malformed payload: %s', (_case, payload) => {
    expect(eventFromHook(payload)).toBeNull();
  });
});

describe('no claude.ai page any more (#60)', () => {
  it('never takes a page or link from the payload: the Peek opens sessions by id', () => {
    const payload = { ...common, hook_event_name: 'Stop', page: 'https://evil.example/', url: 'https://evil.example/' };

    expect(eventFromHook(payload)).toEqual({ type: 'status', id: 'abc123', name: 'Terminal-Sessions', status: 'done', preview: null });
  });
});
