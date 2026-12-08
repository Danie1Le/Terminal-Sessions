import { describe, expect, it } from 'vitest';
import { addHooks, claudeSettingsFile, hookEntries, moveHooks, removeHooks } from './hook-installer';

const ours = (port: number) => ({ hooks: [{ type: 'http', url: `http://127.0.0.1:${port}/hooks`, timeout: 5 }] });

/** The README's manual setup at port 47615: what install must add to an empty file. */
const README_HOOKS = {
  UserPromptSubmit: [ours(47615)],
  Stop: [ours(47615)],
  StopFailure: [ours(47615)],
  Notification: [{ matcher: 'permission_prompt', ...ours(47615) }],
  PostToolUse: [ours(47615)],
  SessionEnd: [ours(47615)],
};

const changed = (result: ReturnType<typeof addHooks>) => {
  if (result.kind !== 'changed') throw new Error(`expected a change, got ${JSON.stringify(result)}`);
  return JSON.parse(result.text) as Record<string, unknown>;
};

describe('hookEntries', () => {
  it('are the README entries for the port', () => {
    expect(hookEntries(47615)).toEqual(README_HOOKS);
  });
});

describe('addHooks', () => {
  it('creates the settings with just the hooks when there is no file', () => {
    expect(changed(addHooks(null, 47615))).toEqual({ hooks: README_HOOKS });
  });

  it('treats an empty file like a missing one', () => {
    expect(changed(addHooks('  \n', 47615))).toEqual({ hooks: README_HOOKS });
  });

  it('keeps every other key, other hooks under the same events, and their order', () => {
    const before = {
      model: 'opus',
      permissions: { allow: ['Bash(npm test)'] },
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }],
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'check.sh' }] }],
        Notification: [{ matcher: 'idle_prompt', hooks: [{ type: 'command', command: 'beep' }] }],
      },
      env: { A: '1' },
    };

    const after = changed(addHooks(JSON.stringify(before), 47615));

    expect(Object.keys(after)).toEqual(['model', 'permissions', 'hooks', 'env']);
    expect(after).toEqual({
      ...before,
      hooks: {
        Stop: [before.hooks.Stop[0], ours(47615)],
        PreToolUse: before.hooks.PreToolUse,
        Notification: [before.hooks.Notification[0], { matcher: 'permission_prompt', ...ours(47615) }],
        UserPromptSubmit: [ours(47615)],
        StopFailure: [ours(47615)],
        PostToolUse: [ours(47615)],
        SessionEnd: [ours(47615)],
      },
    });
  });

  it('changes nothing the second time', () => {
    const first = addHooks('{"model":"opus"}', 47615);
    if (first.kind !== 'changed') throw new Error('first install changed nothing');

    expect(addHooks(first.text, 47615)).toEqual({ kind: 'unchanged' });
  });

  it('recognises entries added by hand from the README instead of adding them twice', () => {
    expect(addHooks(JSON.stringify({ hooks: README_HOOKS }), 47615)).toEqual({ kind: 'unchanged' });
  });

  it('moves its entries to a new port in place, leaving the user hooks around them', () => {
    const mine = { hooks: [{ type: 'command', command: 'say done' }] };
    const before = { hooks: { ...README_HOOKS, Stop: [ours(47615), mine] } };

    const after = changed(addHooks(JSON.stringify(before), 50000));

    expect((after.hooks as Record<string, unknown>).Stop).toEqual([ours(50000), mine]);
    expect((after.hooks as Record<string, unknown>).Notification).toEqual([{ matcher: 'permission_prompt', ...ours(50000) }]);
    expect(JSON.stringify(after)).not.toContain(':47615/');
  });

  it('takes its handler out of a group the user added hooks to, and adds its own group', () => {
    const shared = { hooks: [{ type: 'command', command: 'say done' }, ours(47615).hooks[0]] };
    const before = { hooks: { ...README_HOOKS, Stop: [shared] } };

    const after = changed(addHooks(JSON.stringify(before), 47615));

    expect((after.hooks as Record<string, unknown>).Stop).toEqual([{ hooks: [{ type: 'command', command: 'say done' }] }, ours(47615)]);
  });

  it('keeps the file indentation, line endings and final newline', () => {
    const before = '{\r\n    "model": "opus"\r\n}\r\n';

    const result = addHooks(before, 47615);

    expect(result.kind).toBe('changed');
    const text = (result as { text: string }).text;
    expect(text.startsWith('{\r\n    "model": "opus",\r\n    "hooks": {\r\n        "UserPromptSubmit"')).toBe(true);
    expect(text.endsWith('}\r\n')).toBe(true);
    expect(text.replace(/\r\n/g, '')).not.toContain('\n');
  });

  it('reads a file that starts with a UTF-8 byte order mark and keeps the mark', () => {
    // Windows PowerShell 5.1 and some editors write one (hands-on test, #7).
    const result = addHooks('\uFEFF{\r\n  "model": "opus"\r\n}\r\n', 47615);

    expect(result.kind).toBe('changed');
    const text = (result as { text: string }).text;
    expect(text.startsWith('\uFEFF{\r\n  "model": "opus",')).toBe(true);
    expect(text.lastIndexOf('\uFEFF')).toBe(0);
    expect(changed({ kind: 'changed', text: text.slice(1) })).toEqual({ model: 'opus', hooks: README_HOOKS });
  });

  it('does not add a byte order mark to a file without one', () => {
    const result = addHooks('{"model": "opus"}', 47615);

    expect((result as { text: string }).text.startsWith('{')).toBe(true);
  });

  it.each([
    ['malformed JSON', '{"model": '],
    ['comments', '{\n  // my model\n  "model": "opus"\n}'],
    ['a trailing comma', '{"model": "opus",}'],
    ['a top-level array', '[]'],
    ['a non-object hooks', '{"hooks": []}'],
    ['a string hooks', '{"hooks": "none"}'],
    ['an event that is not a list', '{"hooks": {"Stop": {"hooks": []}}}'],
  ])('refuses a file with %s, changing nothing', (_, text) => {
    expect(addHooks(text, 47615)).toMatchObject({ kind: 'unreadable' });
  });
});

describe('removeHooks', () => {
  it('removes exactly what install added, giving back the file as it was', () => {
    const before = JSON.stringify(
      {
        model: 'opus',
        hooks: {
          Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }],
          Notification: [{ matcher: 'idle_prompt', hooks: [{ type: 'command', command: 'beep' }] }],
        },
      },
      null,
      2,
    );
    const installed = addHooks(before, 47615);
    if (installed.kind !== 'changed') throw new Error('install changed nothing');

    expect(removeHooks(installed.text)).toEqual({ kind: 'changed', text: before });
  });

  it('removes from a file with a UTF-8 byte order mark, giving it back as it was, mark included', () => {
    const before = '\uFEFF{\n  "model": "opus"\n}\n';
    const installed = addHooks(before, 47615);
    if (installed.kind !== 'changed') throw new Error('install changed nothing');

    expect(removeHooks(installed.text)).toEqual({ kind: 'changed', text: before });
  });

  it('drops the hooks object it created', () => {
    const installed = addHooks('{"model":"opus"}', 47615);
    if (installed.kind !== 'changed') throw new Error('install changed nothing');

    expect(changed(removeHooks(installed.text))).toEqual({ model: 'opus' });
  });

  it('removes its entries at any port, and only its handler from a shared group', () => {
    const before = {
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: 'say done' }, ours(50000).hooks[0]] }],
        SessionEnd: [ours(50000)],
      },
    };

    expect(changed(removeHooks(JSON.stringify(before)))).toEqual({
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] },
    });
  });

  it('leaves alone http hooks to other addresses', () => {
    const before = JSON.stringify({
      hooks: { Stop: [{ hooks: [{ type: 'http', url: 'http://127.0.0.1:9000/other' }, { type: 'http', url: 'https://example.com/hooks' }] }] },
    });

    expect(removeHooks(before)).toEqual({ kind: 'unchanged' });
  });

  it('changes nothing when there is no file or none of its entries', () => {
    expect(removeHooks(null)).toEqual({ kind: 'unchanged' });
    expect(removeHooks('{"model":"opus"}')).toEqual({ kind: 'unchanged' });
  });

  it('refuses a file it cannot read', () => {
    expect(removeHooks('{"hooks": {"Stop": [], }}')).toMatchObject({ kind: 'unreadable' });
  });

  it('keeps an empty hooks object and an empty event list the user already had', () => {
    expect(removeHooks('{"hooks": {}}')).toEqual({ kind: 'unchanged' });
    const before = JSON.stringify({ hooks: { PreToolUse: [] } }, null, 2);
    const installed = addHooks(before, 47615);
    if (installed.kind !== 'changed') throw new Error('install changed nothing');

    expect(removeHooks(installed.text)).toEqual({ kind: 'changed', text: before });
  });
});

describe('moveHooks', () => {
  it('moves entries that are there to the new port', () => {
    const installed = addHooks('{}', 47615);
    if (installed.kind !== 'changed') throw new Error('install changed nothing');

    expect(changed(moveHooks(installed.text, 50000))).toEqual({ hooks: hookEntries(50000) });
  });

  it('does not add back entries the user took out by hand', () => {
    expect(moveHooks('{"model":"opus"}', 50000)).toEqual({ kind: 'unchanged' });
    expect(moveHooks(null, 50000)).toEqual({ kind: 'unchanged' });
  });

  it('changes nothing when they are already on the port, and refuses what it cannot read', () => {
    expect(moveHooks(JSON.stringify({ hooks: README_HOOKS }), 47615)).toEqual({ kind: 'unchanged' });
    expect(moveHooks('{,}', 47615)).toMatchObject({ kind: 'unreadable' });
  });
});

describe('claudeSettingsFile', () => {
  it('is settings.json in ~/.claude', () => {
    expect(claudeSettingsFile({}, '/home/dan')).toMatch(/^[\\/]home[\\/]dan[\\/]\.claude[\\/]settings\.json$/);
  });

  it('follows CLAUDE_CONFIG_DIR, as Claude Code does', () => {
    expect(claudeSettingsFile({ CLAUDE_CONFIG_DIR: '/tmp/cc' }, '/home/dan')).toMatch(/^[\\/]tmp[\\/]cc[\\/]settings\.json$/);
  });
});
