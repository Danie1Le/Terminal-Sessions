import { describe, expect, it } from 'vitest';
import { claudePage } from './claude-policy';
import { eventFromHook } from './hook-adapter';

// Payloads shaped like Claude Code's hook input (code.claude.com/docs/en/hooks), Windows paths included.
const common = {
  session_id: 'abc123',
  transcript_path: 'C:\\Users\\me\\.claude\\projects\\repo\\abc123.jsonl',
  cwd: 'C:\\Users\\me\\code\\Terminal-Sessions',
  permission_mode: 'default',
};

/** Where every Code session from hooks opens (#8). */
const page = 'https://claude.ai/code';

describe('hook adapter', () => {
  it('turns UserPromptSubmit into Working, named after the folder the Code session runs in', () => {
    const payload = { ...common, hook_event_name: 'UserPromptSubmit', prompt: 'Write a factorial function' };

    expect(eventFromHook(payload)).toEqual({ type: 'status', id: 'abc123', name: 'Terminal-Sessions', status: 'working', source: 'hook', page });
  });

  it('turns Stop into Done with the first line of the reply', () => {
    const payload = {
      ...common,
      hook_event_name: 'Stop',
      stop_hook_active: false,
      last_assistant_message: "\n  I've completed the refactoring.  \nHere's a summary...",
      background_tasks: [],
      session_crons: [],
    };

    expect(eventFromHook(payload)).toEqual({
      type: 'status',
      id: 'abc123',
      name: 'Terminal-Sessions',
      status: 'done',
      firstLine: "I've completed the refactoring.",
      source: 'hook',
      page,
    });
  });

  it.each([
    ['no reply text', {}],
    ['an empty reply', { last_assistant_message: '' }],
    ['a blank reply', { last_assistant_message: ' \n\t\n' }],
    ['a reply that is not text', { last_assistant_message: 42 }],
  ])('turns Stop with %s into Done with no first line', (_case, extra) => {
    const status = eventFromHook({ ...common, hook_event_name: 'Stop', ...extra });

    expect(status).toEqual({ type: 'status', id: 'abc123', name: 'Terminal-Sessions', status: 'done', source: 'hook', page });
  });

  it('cuts a very long first line short', () => {
    const status = eventFromHook({ ...common, hook_event_name: 'Stop', last_assistant_message: 'x'.repeat(5_000) });

    expect(status).toMatchObject({ firstLine: 'x'.repeat(200) });
  });

  it('turns StopFailure (a turn that ended on an API error) into Done with no reply line', () => {
    const payload = { ...common, hook_event_name: 'StopFailure', error: 'rate_limit' };

    expect(eventFromHook(payload)).toEqual({ type: 'status', id: 'abc123', name: 'Terminal-Sessions', status: 'done', source: 'hook', page });
  });

  it('cuts a very long session_id to 128 characters, so a local poster cannot pin memory', () => {
    const status = eventFromHook({ ...common, session_id: 'i'.repeat(5_000), hook_event_name: 'Stop' });

    expect(status).toMatchObject({ id: 'i'.repeat(128) });
    expect(eventFromHook({ ...common, session_id: 'i'.repeat(5_000), hook_event_name: 'SessionEnd' })).toEqual({
      type: 'codeSessionEnded',
      id: 'i'.repeat(128),
    });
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

    expect(eventFromHook(payload)).toEqual({ type: 'status', id: 'abc123', name: 'Terminal-Sessions', status: 'needs-approval', source: 'hook', page });
  });

  it.each(['idle_prompt', 'auth_success', 'elicitation_dialog', undefined])('ignores a %s Notification', (notification_type) => {
    expect(eventFromHook({ ...common, hook_event_name: 'Notification', message: 'hi', notification_type })).toBeNull();
  });

  it.each(['startup', 'resume', 'clear', 'fork'])('discovers a Code session on SessionStart (%s) as Idle', (source) => {
    const payload = { ...common, hook_event_name: 'SessionStart', source, model: 'claude-opus-5' };

    expect(eventFromHook(payload)).toEqual({ type: 'status', id: 'abc123', name: 'Terminal-Sessions', status: 'idle', source: 'hook', page });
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

    expect(eventFromHook(payload)).toEqual({ type: 'status', id: 'abc123', name: 'Terminal-Sessions', status: 'working', source: 'hook', page });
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

describe('the page a Code session opens on (#8)', () => {
  it('points every event at the Code session list, Needs approval included, as the payload names no better page', () => {
    const payload = { ...common, hook_event_name: 'Notification', notification_type: 'permission_prompt' };

    expect(eventFromHook(payload)).toMatchObject({ page });
  });

  it('never takes a page from the payload: hook data is untrusted, from any local process', () => {
    const payload = {
      ...common,
      hook_event_name: 'Stop',
      page: 'https://evil.example/',
      url: 'https://evil.example/',
      session_url: 'https://claude.ai/settings',
      transcript_path: 'https://evil.example/t.jsonl',
    };

    expect(eventFromHook(payload)).toMatchObject({ page });
  });
});

describe('the exact page of a Code session with Remote Control on (#8)', () => {
  const stop = { ...common, hook_event_name: 'Stop' };

  it.each(['session_01AbCdEfGhIjKlMnOpQrStUv', 'session_011CUz9xYp', 'session_a'])('opens %s at its own claude.ai/code page', (id) => {
    expect(eventFromHook(stop, id)).toMatchObject({ page: `${page}/${id}` });
  });

  it.each([
    ['no header', undefined],
    ['an empty header (Remote Control off)', ''],
    ['no session_ prefix', '01AbCdEf'],
    ['the other id form', 'cse_01AbCdEf'],
    ['nothing after the prefix', 'session_'],
    ['a path', 'session_01/../../settings'],
    ['a query', 'session_01?x=1'],
    ['escapes', 'session_01%2F'],
    ['spaces', 'session_01 AbC'],
    ['a URL', 'https://evil.example/'],
    ['non-ASCII', 'session_01Abé'],
    ['one character too long', `session_${'a'.repeat(121)}`],
  ])('falls back to the Code session list for %s', (_case, id) => {
    expect(eventFromHook(stop, id)).toMatchObject({ page });
  });

  it('accepts the longest id, and the page built from it is one claudePage keeps unchanged', () => {
    const longest = `session_${'a'.repeat(120)}`;
    const opened = eventFromHook(stop, longest);

    expect(opened).toMatchObject({ page: `${page}/${longest}` });
    // The adapter's limit and the URL allowlist's are one rule: a page the adapter makes must pass it.
    expect(claudePage((opened as { page: string }).page)).toBe(`${page}/${longest}`);
  });

  it('accepts the shortest id', () => {
    expect(eventFromHook(stop, 'session_a')).toMatchObject({ page: `${page}/session_a` });
  });

  it('still ends the Code session on SessionEnd, header or not', () => {
    expect(eventFromHook({ ...common, hook_event_name: 'SessionEnd' }, 'session_01AbC')).toEqual({ type: 'codeSessionEnded', id: 'abc123' });
  });
});
