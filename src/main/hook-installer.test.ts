import { describe, expect, it } from 'vitest';
import { addHooks, claudeSettingsFile, hookEntries, removeHooks, updateHooks } from './hook-installer';

/** What a handler of ours sends besides the payload (#8): the Remote Control session id, while there is one. */
const BRIDGE = { headers: { 'X-Claude-Bridge-Session': '$CLAUDE_CODE_BRIDGE_SESSION_ID' }, allowedEnvVars: ['CLAUDE_CODE_BRIDGE_SESSION_ID'] };

const ours = (port: number) => ({ hooks: [{ type: 'http', url: `http://127.0.0.1:${port}/hooks`, timeout: 5, ...BRIDGE }] });
/** A handler group of ours as #7 installed it, before it carried the Remote Control session id. */
const oldOurs = (port: number) => ({ hooks: [{ type: 'http', url: `http://127.0.0.1:${port}/hooks`, timeout: 5 }] });

/** The README's manual setup at port 47615: what install must add to an empty file. */
const README_HOOKS = {
  UserPromptSubmit: [ours(47615)],
  Stop: [ours(47615)],
  StopFailure: [ours(47615)],
  Notification: [{ matcher: 'permission_prompt', ...ours(47615) }],
  PostToolUse: [ours(47615)],
  SessionEnd: [ours(47615)],
};

const changedText = (result: ReturnType<typeof addHooks>) => {
  if (result.kind !== 'changed') throw new Error(`expected a change, got ${JSON.stringify(result)}`);
  return result.text;
};
const changed = (result: ReturnType<typeof addHooks>) => JSON.parse(changedText(result)) as Record<string, unknown>;
const addedText = (text: string) => changedText(addHooks(text, 47615));

/** `hooks` without its Stop entry, as a user who opted out of Done alone would leave it. */
const withoutStop = <T extends { Stop?: unknown }>({ Stop: _, ...rest }: T) => rest;

/** Our Notification entry as a user might tune it: wider matcher, longer timeout, a header and env var of their own. */
const TUNED = {
  matcher: 'permission_prompt|idle_prompt',
  hooks: [
    {
      type: 'http',
      url: 'http://127.0.0.1:47615/hooks',
      timeout: 30,
      headers: { A: '$MINE', ...BRIDGE.headers },
      allowedEnvVars: ['MINE', ...BRIDGE.allowedEnvVars],
    },
  ],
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

  it('leaves its handler in a group the user added hooks to, moving it there', () => {
    const shared = { hooks: [{ type: 'command', command: 'say done' }, ours(47615).hooks[0]] };
    const before = { hooks: { ...README_HOOKS, Stop: [shared] } };

    expect(addHooks(JSON.stringify(before), 47615)).toEqual({ kind: 'unchanged' });
    expect((changed(addHooks(JSON.stringify(before), 50000)).hooks as Record<string, unknown>).Stop).toEqual([
      { hooks: [{ type: 'command', command: 'say done' }, ours(50000).hooks[0]] },
    ]);
  });

  it('keeps the user tweaks to its entries, and adds only the events that hold none of them', () => {
    const before = { hooks: { ...withoutStop(README_HOOKS), Notification: [TUNED] } };

    const after = changed(addHooks(JSON.stringify(before), 47615)).hooks as Record<string, unknown>;

    expect(after.Notification).toEqual([TUNED]);
    expect(after.Stop).toEqual([ours(47615)]);
  });

  it('keeps the file indentation, line endings and final newline', () => {
    const before = '{\r\n    "model": "opus"\r\n}\r\n';

    const text = addedText(before);

    expect(text.startsWith('{\r\n    "model": "opus",\r\n    "hooks": {\r\n        "UserPromptSubmit"')).toBe(true);
    expect(text.endsWith('}\r\n')).toBe(true);
    expect(text.replace(/\r\n/g, '')).not.toContain('\n');
  });

  it('reads a file that starts with a UTF-8 byte order mark and keeps the mark', () => {
    // Windows PowerShell 5.1 and some editors write one (hands-on test, #7).
    const text = addedText('\uFEFF{\r\n  "model": "opus"\r\n}\r\n');

    expect(text.startsWith('\uFEFF{\r\n  "model": "opus",')).toBe(true);
    expect(text.lastIndexOf('\uFEFF')).toBe(0);
    expect(changed({ kind: 'changed', text: text.slice(1) })).toEqual({ model: 'opus', hooks: README_HOOKS });
  });

  it('does not add a byte order mark to a file without one', () => {
    expect(addedText('{"model": "opus"}').startsWith('{')).toBe(true);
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

  it('refuses a file nested too deeply to write back, instead of throwing', () => {
    // V8 parses deep nesting, but its stringify recurses and runs out of stack.
    const deep = `{"x":${'['.repeat(200_000)}${']'.repeat(200_000)}}`;

    expect(addHooks(deep, 47615)).toMatchObject({ kind: 'unreadable' });
    expect(removeHooks(deep)).toMatchObject({ kind: 'unreadable' });
    expect(updateHooks(deep, 50000)).toMatchObject({ kind: 'unreadable' });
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

describe('updateHooks', () => {
  it('moves entries that are there to the new port', () => {
    const installed = addHooks('{}', 47615);
    if (installed.kind !== 'changed') throw new Error('install changed nothing');

    expect(changed(updateHooks(installed.text, 50000))).toEqual({ hooks: hookEntries(50000) });
  });

  it('does not add back entries the user took out by hand', () => {
    expect(updateHooks('{"model":"opus"}', 50000)).toEqual({ kind: 'unchanged' });
    expect(updateHooks(null, 50000)).toEqual({ kind: 'unchanged' });
  });

  it('does not add back events the user took out by hand while keeping others', () => {
    const partial = JSON.stringify({ hooks: withoutStop(README_HOOKS) });

    expect(changed(updateHooks(partial, 50000))).toEqual({ hooks: withoutStop(hookEntries(50000)) });
    expect(updateHooks(partial, 47615)).toEqual({ kind: 'unchanged' });
  });

  it('changes only the port, keeping the user tweaks and a group the user shares', () => {
    const shared = { hooks: [{ type: 'command', command: 'say done' }, ours(47615).hooks[0]] };
    const before = { hooks: { Notification: [TUNED], Stop: [shared] } };

    expect(changed(updateHooks(JSON.stringify(before), 50000))).toEqual({
      hooks: {
        Notification: [{ ...TUNED, hooks: [{ ...TUNED.hooks[0], url: 'http://127.0.0.1:50000/hooks' }] }],
        Stop: [{ hooks: [{ type: 'command', command: 'say done' }, ours(50000).hooks[0]] }],
      },
    });
  });

  it('changes nothing when they are already on the port, and refuses what it cannot read', () => {
    expect(updateHooks(JSON.stringify({ hooks: README_HOOKS }), 47615)).toEqual({ kind: 'unchanged' });
    expect(updateHooks('{,}', 47615)).toMatchObject({ kind: 'unreadable' });
  });
});

describe('upgrading the #7 entries to carry the Remote Control session id (#8)', () => {
  /** README_HOOKS as #7 installed them. */
  const OLD = {
    UserPromptSubmit: [oldOurs(47615)],
    Stop: [oldOurs(47615)],
    StopFailure: [oldOurs(47615)],
    Notification: [{ matcher: 'permission_prompt', ...oldOurs(47615) }],
    PostToolUse: [oldOurs(47615)],
    SessionEnd: [oldOurs(47615)],
  };

  it('adds the header and its env var to each entry of ours in place, at start', () => {
    expect(changed(updateHooks(JSON.stringify({ hooks: OLD }), 47615))).toEqual({ hooks: README_HOOKS });
  });

  it('does not add back events the user took out, and keeps the user hooks around them', () => {
    const mine = { hooks: [{ type: 'command', command: 'say done' }] };
    const before = { hooks: { ...withoutStop(OLD), SessionEnd: [mine, oldOurs(47615)] } };

    expect(changed(updateHooks(JSON.stringify(before), 47615))).toEqual({
      hooks: { ...withoutStop(README_HOOKS), SessionEnd: [mine, ours(47615)] },
    });
  });

  it('keeps the user tweaks: timeout, matcher, their own headers and env vars', () => {
    const tuned = { matcher: 'permission_prompt|idle_prompt', hooks: [{ type: 'http', url: 'http://127.0.0.1:47615/hooks', timeout: 30, headers: { A: '$MINE' }, allowedEnvVars: ['MINE'] }] };

    expect(changed(updateHooks(JSON.stringify({ hooks: { Notification: [tuned] } }), 47615))).toEqual({ hooks: { Notification: [TUNED] } });
  });

  it('replaces a header of the same name in other letter case, so Claude Code never sends two', () => {
    const before = { hooks: { Stop: [{ hooks: [{ ...oldOurs(47615).hooks[0], headers: { 'x-claude-bridge-session': 'mine', A: '1' } }] }] } };

    expect(changed(updateHooks(JSON.stringify(before), 47615))).toEqual({
      hooks: { Stop: [{ hooks: [{ ...ours(47615).hooks[0], headers: { A: '1', ...BRIDGE.headers } }] }] },
    });
  });

  it('moves the port and adds the header together, as the first start after a hookPort change does', () => {
    const moved = changed(updateHooks(JSON.stringify({ hooks: OLD }), 50000));

    expect(moved).toEqual({ hooks: hookEntries(50000) });
    expect(updateHooks(JSON.stringify(moved), 50000)).toEqual({ kind: 'unchanged' });
  });

  it.each([
    ['ours first, then a header of the user', { 'X-Claude-Bridge-Session': '$CLAUDE_CODE_BRIDGE_SESSION_ID', A: '1' }],
    ['ours after a header of the user', { A: '1', 'X-Claude-Bridge-Session': '$CLAUDE_CODE_BRIDGE_SESSION_ID' }],
    ['the ${VAR} form', { 'X-Claude-Bridge-Session': '${CLAUDE_CODE_BRIDGE_SESSION_ID}' }],
    ['the name in another letter case', { 'x-claude-bridge-session': '$CLAUDE_CODE_BRIDGE_SESSION_ID', A: '1' }],
  ])('writes nothing to a handler that already carries our header: %s', (_case, headers) => {
    const handler = { ...ours(47615).hooks[0], headers };
    const text = JSON.stringify({ hooks: { Stop: [{ hooks: [handler] }] } }, null, 4);

    expect(updateHooks(text, 47615)).toEqual({ kind: 'unchanged' });
    // Install adds only the events it lacks; this one stays as it was.
    expect((changed(addHooks(text, 47615)).hooks as { Stop: unknown }).Stop).toEqual([{ hooks: [handler] }]);
  });

  it('still rebuilds our header when its value is not the variable', () => {
    const before = { hooks: { Stop: [{ hooks: [{ ...ours(47615).hooks[0], headers: { 'X-Claude-Bridge-Session': 'mine' } }] }] } };

    expect(changed(updateHooks(JSON.stringify(before), 47615))).toEqual({ hooks: { Stop: [ours(47615)] } });
  });

  it('upgrades them on install too, instead of adding them twice', () => {
    expect(changed(addHooks(JSON.stringify({ hooks: OLD }), 47615))).toEqual({ hooks: README_HOOKS });
  });

  it('takes out the old shape and the new one alike (--remove-hooks after an upgrade or before it)', () => {
    const mixed = { model: 'opus', hooks: { Stop: [oldOurs(47615)], SessionEnd: [ours(50000)] } };

    expect(changed(removeHooks(JSON.stringify(mixed)))).toEqual({ model: 'opus' });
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
