import { describe, expect, it } from 'vitest';
import { addHooks, claudeSettingsFile, hasOurHook, hookEntries, removeHooks, updateHooks } from './hook-installer';

/** The forwarder as a packaged app on Windows would run it (#65). */
const FWD = { command: 'C:\\Apps\\Terminal-Sessions.exe', args: ['--terminal-sessions-hook', 'C:\\Users\\me\\AppData\\Roaming\\terminal-sessions\\hook-channel'] };
/** The same app after it moved (reinstalled elsewhere, or run from another checkout). */
const MOVED = { command: 'D:\\Terminal-Sessions\\Terminal-Sessions.exe', args: ['--terminal-sessions-hook', 'D:\\data\\hook-channel'] };

const ours = (fwd = FWD) => ({ hooks: [{ type: 'command', ...fwd, timeout: 5 }] });
/** A handler group of ours as #8 installed it: an http hook to the fixed port, with the Remote Control header. */
const httpOurs = (port = 47615) => ({
  hooks: [{ type: 'http', url: `http://127.0.0.1:${port}/hooks`, timeout: 5, headers: { 'X-Claude-Bridge-Session': '$CLAUDE_CODE_BRIDGE_SESSION_ID' }, allowedEnvVars: ['CLAUDE_CODE_BRIDGE_SESSION_ID'] }],
});
/** As #7 installed it, before the header. */
const oldHttpOurs = (port = 47615) => ({ hooks: [{ type: 'http', url: `http://127.0.0.1:${port}/hooks`, timeout: 5 }] });

/** What install adds to an empty file (README "Claude Code hooks"). */
const ENTRIES = {
  SessionStart: [ours()],
  UserPromptSubmit: [ours()],
  Stop: [ours()],
  StopFailure: [ours()],
  Notification: [{ matcher: 'permission_prompt', ...ours() }],
  // Blocks while the Peek is asked (#63): Claude Code lets it run 10 minutes.
  PermissionRequest: [{ hooks: [{ type: 'command', ...FWD, timeout: 600 }] }],
  PostToolUse: [ours()],
  SessionEnd: [ours()],
};
/** The same events as #8 installed them, http to the fixed port. */
const HTTP_ENTRIES = {
  UserPromptSubmit: [httpOurs()],
  Stop: [httpOurs()],
  StopFailure: [httpOurs()],
  Notification: [{ matcher: 'permission_prompt', ...httpOurs() }],
  PostToolUse: [httpOurs()],
  SessionEnd: [httpOurs()],
};

const changedText = (result: ReturnType<typeof addHooks>) => {
  if (result.kind !== 'changed') throw new Error(`expected a change, got ${JSON.stringify(result)}`);
  return result.text;
};
const changed = (result: ReturnType<typeof addHooks>) => JSON.parse(changedText(result)) as Record<string, unknown>;
const hooksOf = (result: ReturnType<typeof addHooks>) => changed(result).hooks as Record<string, unknown>;
const addedText = (text: string) => changedText(addHooks(text, FWD));

/** `hooks` without its Stop entry, as a user who opted out of Done alone would leave it. */
const withoutStop = <T extends { Stop?: unknown }>({ Stop: _, ...rest }: T) => rest;

/** `hooks` without its SessionStart entry, as every version before #62 installed them. */
const withoutStart = <T extends { SessionStart?: unknown }>({ SessionStart: _, ...rest }: T) => rest;

/** `hooks` without its PermissionRequest entry, as every version before #63 installed them. */
const withoutApproval = <T extends { PermissionRequest?: unknown }>({ PermissionRequest: _, ...rest }: T) => rest;

/** Our Notification entry as a user might tune it: wider matcher, longer timeout, a status message. */
const TUNED = { matcher: 'permission_prompt|idle_prompt', hooks: [{ type: 'command', ...FWD, timeout: 30, statusMessage: 'Telling Terminal-Sessions' }] };

describe('hookEntries', () => {
  it('run the forwarder in exec form for each event, Approvals only for Notification', () => {
    expect(hookEntries(FWD)).toEqual(ENTRIES);
  });
});

describe('addHooks', () => {
  it('adds only the events it is given, beside ours already there (#62: what a newer version asks about)', () => {
    const before = { model: 'opus', hooks: withoutStart(ENTRIES) };

    expect(changed(addHooks(JSON.stringify(before), FWD, ['SessionStart']))).toEqual({ model: 'opus', hooks: { ...withoutStart(ENTRIES), SessionStart: ENTRIES.SessionStart } });
    expect(changed(addHooks(null, FWD, ['SessionStart']))).toEqual({ hooks: { SessionStart: ENTRIES.SessionStart } });
  });

  it('creates the settings with just the hooks when there is no file', () => {
    expect(changed(addHooks(null, FWD))).toEqual({ hooks: ENTRIES });
  });

  it('treats an empty file like a missing one', () => {
    expect(changed(addHooks('  \n', FWD))).toEqual({ hooks: ENTRIES });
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

    const after = changed(addHooks(JSON.stringify(before), FWD));

    expect(Object.keys(after)).toEqual(['model', 'permissions', 'hooks', 'env']);
    expect(after).toEqual({
      ...before,
      hooks: {
        Stop: [before.hooks.Stop[0], ours()],
        PreToolUse: before.hooks.PreToolUse,
        Notification: [before.hooks.Notification[0], { matcher: 'permission_prompt', ...ours() }],
        SessionStart: [ours()],
        UserPromptSubmit: [ours()],
        StopFailure: [ours()],
        PermissionRequest: ENTRIES.PermissionRequest,
        PostToolUse: [ours()],
        SessionEnd: [ours()],
      },
    });
  });

  it('changes nothing the second time, nor for entries added by hand from the README', () => {
    const first = changedText(addHooks('{"model":"opus"}', FWD));

    expect(addHooks(first, FWD)).toEqual({ kind: 'unchanged' });
    expect(addHooks(JSON.stringify({ hooks: ENTRIES }), FWD)).toEqual({ kind: 'unchanged' });
  });

  it('points its entries at the app where it now is, in place, leaving the user hooks around them', () => {
    const mine = { hooks: [{ type: 'command', command: 'say done' }] };
    const before = { hooks: { ...ENTRIES, Stop: [ours(), mine] } };

    const after = hooksOf(addHooks(JSON.stringify(before), MOVED));

    expect(after.Stop).toEqual([ours(MOVED), mine]);
    expect(after.Notification).toEqual([{ matcher: 'permission_prompt', ...ours(MOVED) }]);
    expect(JSON.stringify(after)).not.toContain('Apps');
  });

  it('leaves its handler in a group the user added hooks to, re-pointing it there', () => {
    const shared = { hooks: [{ type: 'command', command: 'say done' }, ours().hooks[0]] };
    const before = { hooks: { ...ENTRIES, Stop: [shared] } };

    expect(addHooks(JSON.stringify(before), FWD)).toEqual({ kind: 'unchanged' });
    expect(hooksOf(addHooks(JSON.stringify(before), MOVED)).Stop).toEqual([{ hooks: [{ type: 'command', command: 'say done' }, ours(MOVED).hooks[0]] }]);
  });

  it('keeps the user tweaks to its entries, and adds only the events that hold none of them', () => {
    const before = { hooks: { ...withoutStop(ENTRIES), Notification: [TUNED] } };

    const after = hooksOf(addHooks(JSON.stringify(before), FWD));

    expect(after.Notification).toEqual([TUNED]);
    expect(after.Stop).toEqual([ours()]);
  });

  it('turns the http entries of earlier versions into the command hook, instead of adding it twice', () => {
    expect(changed(addHooks(JSON.stringify({ hooks: HTTP_ENTRIES }), FWD))).toEqual({ hooks: ENTRIES });
  });

  it('keeps the file indentation, line endings and final newline', () => {
    const text = addedText('{\r\n    "model": "opus"\r\n}\r\n');

    expect(text.startsWith('{\r\n    "model": "opus",\r\n    "hooks": {\r\n        "SessionStart"')).toBe(true);
    expect(text.endsWith('}\r\n')).toBe(true);
    expect(text.replace(/\r\n/g, '')).not.toContain('\n');
  });

  it('reads a file that starts with a UTF-8 byte order mark and keeps the mark', () => {
    // Windows PowerShell 5.1 and some editors write one (hands-on test, #7).
    const text = addedText('\uFEFF{\r\n  "model": "opus"\r\n}\r\n');

    expect(text.startsWith('\uFEFF{\r\n  "model": "opus",')).toBe(true);
    expect(text.lastIndexOf('\uFEFF')).toBe(0);
    expect(JSON.parse(text.slice(1))).toEqual({ model: 'opus', hooks: ENTRIES });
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
    expect(addHooks(text, FWD)).toMatchObject({ kind: 'unreadable' });
  });

  it('refuses a file nested too deeply to write back, instead of throwing', () => {
    // V8 parses deep nesting, but its stringify recurses and runs out of stack.
    const deep = `{"x":${'['.repeat(200_000)}${']'.repeat(200_000)}}`;

    expect(addHooks(deep, FWD)).toMatchObject({ kind: 'unreadable' });
    expect(removeHooks(deep)).toMatchObject({ kind: 'unreadable' });
    expect(updateHooks(deep, FWD)).toMatchObject({ kind: 'unreadable' });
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

    expect(removeHooks(addedText(before))).toEqual({ kind: 'changed', text: before });
  });

  it('removes from a file with a UTF-8 byte order mark, giving it back as it was, mark included', () => {
    const before = '\uFEFF{\n  "model": "opus"\n}\n';

    expect(removeHooks(addedText(before))).toEqual({ kind: 'changed', text: before });
  });

  it('drops the hooks object it created', () => {
    expect(changed(removeHooks(addedText('{"model":"opus"}')))).toEqual({ model: 'opus' });
  });

  it('removes its entries wherever the app was, and only its handler from a shared group', () => {
    const before = {
      hooks: {
        Stop: [{ hooks: [{ type: 'command', command: 'say done' }, ours(MOVED).hooks[0]] }],
        SessionEnd: [ours()],
      },
    };

    expect(changed(removeHooks(JSON.stringify(before)))).toEqual({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } });
  });

  it('takes out the http entries of earlier versions too (--remove-hooks before the first start of this one)', () => {
    const mixed = { model: 'opus', hooks: { Stop: [oldHttpOurs()], SessionEnd: [httpOurs(50000)], Notification: [ours()] } };

    expect(changed(removeHooks(JSON.stringify(mixed)))).toEqual({ model: 'opus' });
  });

  it('leaves alone other hooks: other addresses, and commands without our flag, the app itself included', () => {
    const before = JSON.stringify({
      hooks: {
        Stop: [
          {
            hooks: [
              { type: 'http', url: 'http://127.0.0.1:9000/other' },
              { type: 'http', url: 'https://example.com/hooks' },
              { type: 'command', command: FWD.command, args: ['--something-else'] },
              { type: 'command', command: 'echo --terminal-sessions-hook' },
            ],
          },
        ],
      },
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

    expect(removeHooks(addedText(before))).toEqual({ kind: 'changed', text: before });
  });
});

describe('updateHooks (each start, with hooks on)', () => {
  it('points the entries that are there at the app where it now is', () => {
    expect(changed(updateHooks(JSON.stringify({ hooks: ENTRIES }), MOVED))).toEqual({ hooks: hookEntries(MOVED) });
  });

  it('changes nothing when they already point at it, and refuses what it cannot read', () => {
    expect(updateHooks(JSON.stringify({ hooks: ENTRIES }), FWD)).toEqual({ kind: 'unchanged' });
    expect(updateHooks('{,}', FWD)).toMatchObject({ kind: 'unreadable' });
  });

  it('does not add back entries or events the user took out by hand', () => {
    expect(updateHooks('{"model":"opus"}', FWD)).toEqual({ kind: 'unchanged' });
    expect(updateHooks(null, FWD)).toEqual({ kind: 'unchanged' });
    expect(changed(updateHooks(JSON.stringify({ hooks: withoutStop(ENTRIES) }), MOVED))).toEqual({ hooks: withoutStop(hookEntries(MOVED)) });
  });

  it('keeps the user tweaks and a group the user shares', () => {
    const shared = { hooks: [{ type: 'command', command: 'say done' }, ours().hooks[0]] };

    expect(changed(updateHooks(JSON.stringify({ hooks: { Notification: [TUNED], Stop: [shared] } }), MOVED))).toEqual({
      hooks: {
        Notification: [{ ...TUNED, hooks: [{ ...TUNED.hooks[0], ...MOVED }] }],
        Stop: [{ hooks: [{ type: 'command', command: 'say done' }, ours(MOVED).hooks[0]] }],
      },
    });
  });
});

describe('upgrading the http entries of earlier versions in place (#65)', () => {
  it('replaces each http handler of ours with the command hook, at start, adding no event they lacked', () => {
    expect(changed(updateHooks(JSON.stringify({ hooks: HTTP_ENTRIES }), FWD))).toEqual({ hooks: withoutApproval(withoutStart(ENTRIES)) });
  });

  it('upgrades the #7 shape and any port alike', () => {
    const before = { hooks: { Stop: [oldHttpOurs()], SessionEnd: [httpOurs(50000)] } };

    expect(changed(updateHooks(JSON.stringify(before), FWD))).toEqual({ hooks: { Stop: [ours()], SessionEnd: [ours()] } });
  });

  it("leaves another program's http hook on another loopback port alone, even at /hooks", () => {
    const theirs = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'http', url: 'http://127.0.0.1:9000/hooks', headers: { Authorization: 'x' } }] }] } });

    expect(updateHooks(theirs, FWD)).toEqual({ kind: 'unchanged' });
    expect(removeHooks(theirs)).toEqual({ kind: 'unchanged' });
  });

  it('does not add back events the user took out, and keeps the user hooks around them', () => {
    const mine = { hooks: [{ type: 'command', command: 'say done' }] };
    const before = { hooks: { ...withoutStop(HTTP_ENTRIES), SessionEnd: [mine, httpOurs()] } };

    expect(changed(updateHooks(JSON.stringify(before), FWD))).toEqual({ hooks: { ...withoutStop(withoutApproval(withoutStart(ENTRIES))), SessionEnd: [mine, ours()] } });
  });

  it('keeps the matcher and timeout the user set; the http-only headers and env vars go', () => {
    const tuned = { matcher: 'permission_prompt|idle_prompt', hooks: [{ ...httpOurs().hooks[0], timeout: 30, headers: { A: '$MINE' }, allowedEnvVars: ['MINE'] }] };

    expect(changed(updateHooks(JSON.stringify({ hooks: { Notification: [tuned] } }), FWD))).toEqual({
      hooks: { Notification: [{ matcher: 'permission_prompt|idle_prompt', hooks: [{ type: 'command', ...FWD, timeout: 30 }] }] },
    });
  });

  it('upgrades only our handler in a group shared with the user, and only once', () => {
    const before = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }, httpOurs().hooks[0]] }] } };

    const after = changedText(updateHooks(JSON.stringify(before), FWD));

    expect(JSON.parse(after)).toEqual({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }, ours().hooks[0]] }] } });
    expect(updateHooks(after, FWD)).toEqual({ kind: 'unchanged' });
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

describe('hasOurHook (#62)', () => {
  it('finds our handler on an event, where install or an upgrade left it', () => {
    expect(hasOurHook(addedText('{}'), 'SessionStart')).toBe(true);
    expect(hasOurHook(JSON.stringify({ hooks: { SessionStart: [TUNED] } }), 'SessionStart')).toBe(true);
  });

  it('finds none where the event is missing, holds only the user hooks, or the file is no settings', () => {
    expect(hasOurHook(JSON.stringify({ hooks: withoutStart(ENTRIES) }), 'SessionStart')).toBe(false);
    expect(hasOurHook(JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'say hi' }] }] } }), 'SessionStart')).toBe(false);
    expect(hasOurHook(JSON.stringify({ hooks: { SessionStart: [httpOurs()] } }), 'SessionStart')).toBe(false);
    for (const text of [null, '', 'not json', '[]', '{"hooks": 3}', '{"hooks": {"SessionStart": 3}}', '{"hooks": {"SessionStart": [null, 1]}}']) {
      expect(hasOurHook(text, 'SessionStart'), String(text)).toBe(false);
    }
  });
});
