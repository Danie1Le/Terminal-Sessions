import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { codexInstaller } from './codex-hooks';
import { CLAUDE_CHOICE, CODEX_CHOICE, createHookChoice, removeHooksAndForget } from './hook-choice';
import { claudeInstaller } from './hook-installer';
import type { LoginItemHost } from './login-item';

/** Set to a path to make the next rename onto it fail, as Windows does (EPERM) while something holds it open. */
const rename = vi.hoisted(() => ({ blocked: '' }));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return {
    ...fs,
    renameSync: (from: string, to: string) => {
      if (to === rename.blocked) throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
      fs.renameSync(from, to);
    },
  };
});

// A temp Claude Code settings file stands in for the user's real one.
let dir: string;
let file: string;
beforeEach(() => {
  // realpath: the file adapter writes to the settings file's real path, and macOS's temp folder is a
  // link (/var -> /private/var), so `rename.blocked` must name the real one.
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'ts-choice-')));
  file = join(dir, 'settings.json');
});
afterEach(() => {
  rename.blocked = '';
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/** The forwarder as the app runs it now, and after it moved (#65). */
const FWD = { command: '/apps/terminal-sessions', args: ['--terminal-sessions-hook', '/data/hook-channel'] };
const MOVED = { command: '/moved/terminal-sessions', args: ['--terminal-sessions-hook', '/data/hook-channel'] };
/** An http hook as earlier versions added it (#6-#8). */
const OLD_HTTP = JSON.stringify({ model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'http', url: 'http://127.0.0.1:47615/hooks', timeout: 5 }] }] } });

const choice = (saved: boolean | null, forwarder = FWD, saves = true, savedEvents: string[] | null = null) => {
  const save = vi.fn(() => saves);
  const log = vi.fn();
  const onStartupProblem = vi.fn();
  return { save, log, onStartupProblem, hooks: createHookChoice({ file, installer: claudeInstaller(forwarder), keys: CLAUDE_CHOICE, saved, savedEvents, save, log, onStartupProblem }) };
};
/** The command each of our handlers in the file runs. */
const ourHandlers = () => JSON.stringify(JSON.parse(readFileSync(file, 'utf8'))).match(/"command":"[^"]*","args":\["--terminal-sessions-hook"/g) ?? [];

describe('createHookChoice', () => {
  it('shows the file and the exact entries before anything is written', () => {
    const { hooks } = choice(null);

    const status = hooks.status();

    expect(status).toMatchObject({ on: false, file, problem: null });
    expect(status.entries.Notification).toEqual([{ matcher: 'permission_prompt', hooks: [{ type: 'command', ...FWD, timeout: 5 }] }]);
    expect(existsSync(file)).toBe(false);
  });

  it('adds the hooks on yes, and saves the choice', () => {
    const { hooks, save } = choice(null);

    expect(hooks.turn(true)).toMatchObject({ on: true, problem: null });

    expect(ourHandlers()).toHaveLength(8);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ claudeHooks: true }));
  });

  it('declining with none of ours there writes nothing, and saves the choice', () => {
    const before = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } });
    writeFileSync(file, before);
    const { hooks, save } = choice(null);

    expect(hooks.decline()).toMatchObject({ on: false, problem: null });

    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(readdirSync(dir)).toEqual(['settings.json']);
    expect(save).toHaveBeenCalledWith({ claudeHooks: false });
  });

  it('declining with no file creates none', () => {
    expect(choice(null).hooks.decline()).toMatchObject({ on: false, problem: null });

    expect(existsSync(file)).toBe(false);
  });

  it("declining takes out ours already there (added by hand, or an earlier version's), then saves the choice", () => {
    writeFileSync(file, OLD_HTTP);
    const { hooks, save } = choice(null);

    expect(hooks.decline()).toMatchObject({ on: false, problem: null });

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ model: 'opus' });
    expect(save).toHaveBeenCalledWith({ claudeHooks: false });
  });

  it('declining after a yes whose choice could not be saved takes the added entries out again', () => {
    writeFileSync(file, '{"model":"opus"}');
    const save = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    const hooks = createHookChoice({ file, installer: claudeInstaller(FWD), keys: CLAUDE_CHOICE, saved: null, save });
    expect(hooks.turn(true).problem).toMatch(/Couldn't save this choice/);

    expect(hooks.decline()).toMatchObject({ on: false, problem: null });

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ model: 'opus' });
    expect(save).toHaveBeenLastCalledWith({ claudeHooks: false });
  });

  it('declining saves nothing and says why when our entries cannot be taken out', () => {
    writeFileSync(file, '{ // mine\n}');
    const { hooks, save } = choice(null);

    const status = hooks.decline();

    expect(status.on).toBeNull();
    expect(status.problem).toMatch(/not plain JSON/);
    expect(save).not.toHaveBeenCalled();
  });

  it('turning off removes exactly the added entries', () => {
    writeFileSync(file, '{"model":"opus"}');
    const { hooks } = choice(null);
    hooks.turn(true);

    expect(hooks.turn(false)).toMatchObject({ on: false, problem: null });

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ model: 'opus' });
  });

  it('keeps the choice as it was and says why when the file cannot be changed', () => {
    writeFileSync(file, '{ // mine\n}');
    const { hooks, save } = choice(null);

    const status = hooks.turn(true);

    expect(status.on).toBeNull();
    expect(status.problem).toMatch(/not plain JSON/);
    expect(save).not.toHaveBeenCalled();
  });

  it.each([
    ['turning on', true],
    ['turning off', false],
  ])('says so when %s changes the file but the choice cannot be saved', (_case, next) => {
    const { hooks } = choice(null, FWD, false);

    expect(hooks.turn(next).problem).toMatch(/Couldn't save this choice/);
  });

  it('says so when a no cannot be saved', () => {
    expect(choice(null, FWD, false).hooks.decline().problem).toMatch(/Couldn't save this choice/);
  });

  it('on start, points hooks that are on at the app where it now is', () => {
    choice(null, FWD).hooks.turn(true);

    expect(choice(true, MOVED).hooks.refresh()).toMatchObject({ on: true, problem: null });

    expect(new Set(ourHandlers())).toEqual(new Set(['"command":"/moved/terminal-sessions","args":["--terminal-sessions-hook"']));
  });

  it("on start, turns an earlier version's http hooks into the command hook, in place, once (#65)", () => {
    writeFileSync(file, OLD_HTTP);

    expect(choice(true).hooks.refresh()).toMatchObject({ on: true, problem: null });

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', ...FWD, timeout: 5 }] }] } });
    const settled = readFileSync(file, 'utf8');
    choice(true).hooks.refresh();
    expect(readFileSync(file, 'utf8')).toBe(settled);
  });

  it.each([false, null])("on start with the choice %s, takes an earlier version's http hooks out, adds nothing, logs it and shows off (#65)", (saved) => {
    writeFileSync(file, OLD_HTTP);
    const { hooks, log, onStartupProblem } = choice(saved);

    expect(hooks.refresh()).toMatchObject({ on: false, problem: null });

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ model: 'opus' });
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/earlier version's http hooks/));
    expect(onStartupProblem).not.toHaveBeenCalled();
  });

  it("with the choice off, takes out only an earlier version's http hooks: the user's, another program's and a current one of ours stay", () => {
    const user = { type: 'command', command: 'notify-send done' };
    const otherProgram = { type: 'http', url: 'http://127.0.0.1:9000/hooks' };
    const current = { type: 'command', ...FWD, timeout: 5 };
    const oldWithHeader = { type: 'http', url: 'http://127.0.0.1:50000/hooks', headers: { 'X-Claude-Bridge-Session': '$CLAUDE_CODE_BRIDGE_SESSION_ID' } };
    writeFileSync(
      file,
      JSON.stringify({
        hooks: {
          Stop: [{ hooks: [user, { type: 'http', url: 'http://127.0.0.1:47615/hooks', timeout: 5 }] }, { hooks: [otherProgram] }],
          PostToolUse: [{ hooks: [oldWithHeader] }],
          UserPromptSubmit: [{ hooks: [current] }],
        },
      }),
    );
    const { hooks, log } = choice(false);

    expect(hooks.refresh()).toMatchObject({ on: true, problem: null }); // A current one of ours is still there: the switch says so.

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      hooks: { Stop: [{ hooks: [user] }, { hooks: [otherProgram] }], UserPromptSubmit: [{ hooks: [current] }] },
    });
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("with the choice off and none of an earlier version's hooks there, writes nothing and logs nothing", () => {
    writeFileSync(file, '{"model":"opus"}');
    const { hooks, log } = choice(false);

    hooks.refresh();

    expect(readFileSync(file, 'utf8')).toBe('{"model":"opus"}');
    expect(log).not.toHaveBeenCalled();
  });

  it("with the choice off, says why an earlier version's hooks couldn't be taken out, in Settings and to the tray, until they are gone", () => {
    writeFileSync(file, OLD_HTTP);
    rename.blocked = file;
    const { hooks, onStartupProblem } = choice(false);

    const status = hooks.refresh();

    expect(status).toMatchObject({ on: true, problem: expect.stringMatching(/earlier version's hooks.*EPERM/) });
    expect(onStartupProblem).toHaveBeenLastCalledWith(status.problem);
    expect(readFileSync(file, 'utf8')).toBe(OLD_HTTP);
    expect(hooks.status().problem).toBe(status.problem); // Still standing.

    writeFileSync(file, '{"model":"opus"}'); // Taken out by hand.
    expect(hooks.status()).toMatchObject({ on: false, problem: null });
    expect(onStartupProblem).toHaveBeenLastCalledWith(null);
  });

  it('with hooks on, tells the tray when the start-up update fails, and when that stops mattering', () => {
    writeFileSync(file, OLD_HTTP);
    rename.blocked = file;
    const { hooks, onStartupProblem } = choice(true);

    const status = hooks.refresh();

    expect(status).toMatchObject({ on: true, problem: expect.stringMatching(/EPERM/) });
    expect(onStartupProblem).toHaveBeenCalledTimes(1);
    expect(onStartupProblem).toHaveBeenLastCalledWith(status.problem);
    rename.blocked = '';
    expect(hooks.turn(true).problem).toBeNull();
    expect(onStartupProblem).toHaveBeenLastCalledWith(null);
  });

  it('on start, does not add back hooks the user took out by hand', () => {
    writeFileSync(file, '{"model":"opus"}');

    expect(choice(true).hooks.refresh()).toMatchObject({ on: false, problem: null });

    expect(readFileSync(file, 'utf8')).toBe('{"model":"opus"}');
  });

  it('shows off when the choice is on but our entries were taken out by hand (or by --remove-hooks)', () => {
    writeFileSync(file, '{"model":"opus"}');

    expect(choice(true).hooks.status()).toMatchObject({ on: false, problem: null });
  });

  it('then one yes adds them back and saves it', () => {
    writeFileSync(file, '{"model":"opus"}');
    const { hooks, save } = choice(true);

    expect(hooks.turn(true)).toMatchObject({ on: true, problem: null });

    expect(ourHandlers()).toHaveLength(8);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ claudeHooks: true }));
  });

  it('shows on when our entries are in the file, whatever the saved choice', () => {
    writeFileSync(file, OLD_HTTP);

    expect(choice(null).hooks.status().on).toBe(true);
    expect(choice(false).hooks.status().on).toBe(true);
  });

  it('says why when the file cannot be parsed, with the saved choice on the switch', () => {
    writeFileSync(file, '{ // mine\n}');

    expect(choice(true).hooks.status()).toMatchObject({ on: true, problem: expect.stringMatching(/Couldn't read .*not plain JSON/) });
    expect(choice(null).hooks.status()).toMatchObject({ on: null, problem: expect.stringMatching(/not plain JSON/) });
  });

  it('says why when the file cannot be read at all', () => {
    mkdirSync(file); // A folder where the file should be: reading it fails.

    expect(choice(false).hooks.status()).toMatchObject({ on: false, problem: expect.stringMatching(/^Couldn't read /) });
  });

  it('drops a failed start-up update once the file, fixed by hand, runs the app where it now is, writing nothing', () => {
    choice(null, FWD).hooks.turn(true);
    const atOldPlace = readFileSync(file, 'utf8');
    writeFileSync(file, `// mine\n${atOldPlace}`);
    const { hooks } = choice(true, MOVED);
    expect(hooks.refresh().problem).toMatch(/not plain JSON/);

    writeFileSync(file, atOldPlace); // Comment gone, but still the old place.
    expect(hooks.status().problem).toMatch(/not plain JSON/);
    expect(readFileSync(file, 'utf8')).toBe(atOldPlace);

    const atNewPlace = atOldPlace.replaceAll(FWD.command, MOVED.command);
    writeFileSync(file, atNewPlace);
    expect(hooks.status()).toMatchObject({ on: true, problem: null });
    expect(readFileSync(file, 'utf8')).toBe(atNewPlace);
  });

  it('keeps showing why a start-up move failed, until a change goes through', () => {
    choice(null, FWD).hooks.turn(true);
    const withComment = `// mine\n${readFileSync(file, 'utf8')}`;
    writeFileSync(file, withComment);
    const { hooks } = choice(true, MOVED);

    expect(hooks.refresh().problem).toMatch(/not plain JSON/);

    expect(hooks.status().problem).toMatch(/not plain JSON/);
    expect(readFileSync(file, 'utf8')).toBe(withComment);
    writeFileSync(file, withComment.replace('// mine\n', ''));
    expect(hooks.turn(true).problem).toBeNull();
    expect(hooks.status().problem).toBeNull();
  });

  it('on start, leaves the file alone when hooks are off or not chosen yet', () => {
    choice(false).hooks.refresh();
    choice(null).hooks.refresh();

    expect(existsSync(file)).toBe(false);
  });
});

describe('removeHooksAndForget (--remove-hooks)', () => {
  const appSettings = () => join(dir, 'app-settings.json');
  const ours = OLD_HTTP;

  it('removes the hooks and clears the saved choice, so a reinstall asks again (exit 0)', () => {
    writeFileSync(file, ours);
    writeFileSync(appSettings(), '{"claudeHooks": true, "edge": "left"}');

    expect(removeHooksAndForget(file, appSettings())).toEqual({ code: 0, message: null });

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ model: 'opus' });
    expect(JSON.parse(readFileSync(appSettings(), 'utf8'))).toEqual({ edge: 'left' });
  });

  it('clears a saved no as well', () => {
    writeFileSync(appSettings(), '{"claudeHooks": false}');

    expect(removeHooksAndForget(file, appSettings())).toEqual({ code: 0, message: null });

    expect(JSON.parse(readFileSync(appSettings(), 'utf8'))).toEqual({});
  });

  it('creates neither file when they are missing (exit 0)', () => {
    expect(removeHooksAndForget(file, appSettings())).toEqual({ code: 0, message: null });

    expect(existsSync(file)).toBe(false);
    expect(existsSync(appSettings())).toBe(false);
  });

  it('leaves a file it cannot parse and the saved choice alone, and says why (exit 1)', () => {
    const commented = '{ // mine\n}';
    writeFileSync(file, commented);
    writeFileSync(appSettings(), '{"claudeHooks": true}');

    const result = removeHooksAndForget(file, appSettings());

    expect(result.code).toBe(1);
    expect(result.message).toMatch(/not plain JSON/);
    expect(readFileSync(file, 'utf8')).toBe(commented);
    expect(readFileSync(appSettings(), 'utf8')).toBe('{"claudeHooks": true}');
  });

  it('takes our Codex entries out of its hooks.json too, keeping the rest, and forgets that choice (#149)', () => {
    const codexFile = join(dir, 'hooks.json');
    const theirs = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } };
    writeFileSync(codexFile, (codexInstaller(FWD).add(JSON.stringify(theirs)) as { text: string }).text);
    writeFileSync(file, ours);
    writeFileSync(appSettings(), '{"claudeHooks": true, "codexHooks": true, "codexHookEvents": ["Stop"]}');

    expect(removeHooksAndForget(file, appSettings(), codexFile)).toEqual({ code: 0, message: null });

    expect(JSON.parse(readFileSync(codexFile, 'utf8'))).toEqual(theirs);
    expect(JSON.parse(readFileSync(appSettings(), 'utf8'))).toEqual({});
  });

  it("still takes the Claude Code hooks out when Codex's hooks.json can't be parsed, and says why (exit 1)", () => {
    const codexFile = join(dir, 'hooks.json');
    writeFileSync(codexFile, '{ oops');
    writeFileSync(file, ours);
    writeFileSync(appSettings(), '{"claudeHooks": true, "codexHooks": true}');

    const result = removeHooksAndForget(file, appSettings(), codexFile);

    expect(result.code).toBe(1);
    expect(result.message).toMatch(/hooks\.json.*not plain JSON/);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ model: 'opus' });
    expect(readFileSync(codexFile, 'utf8')).toBe('{ oops');
    expect(JSON.parse(readFileSync(appSettings(), 'utf8'))).toEqual({ codexHooks: true });
  });

  it('says so when the hooks are out but the saved choice cannot be cleared (exit 1)', () => {
    writeFileSync(file, ours);
    writeFileSync(appSettings(), '{"claudeHooks": true}');
    rename.blocked = appSettings();
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = removeHooksAndForget(file, appSettings());

    expect(result.code).toBe(1);
    expect(result.message).toMatch(/couldn't clear the saved choice/);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ model: 'opus' });
  });

  describe('launch at login (#161)', () => {
    /** An app whose OS login item is `registered`, recording what it is told; `fails` makes unregistering throw. */
    const app = (registered: boolean, { isPackaged = true, fails = false } = {}) => {
      const setLoginItemSettings = vi.fn(() => {
        if (fails) throw new Error('registry is locked');
      });
      const host: LoginItemHost = { isPackaged, getLoginItemSettings: () => ({ openAtLogin: registered }), setLoginItemSettings };
      return { host, setLoginItemSettings };
    };

    it('unregisters the login item and saves launchAtLogin off, so a later start does not register it again', () => {
      const { host, setLoginItemSettings } = app(true);
      writeFileSync(appSettings(), '{"edge": "left"}');

      expect(removeHooksAndForget(file, appSettings(), undefined, host)).toEqual({ code: 0, message: null });

      expect(setLoginItemSettings.mock.calls).toEqual([[{ openAtLogin: false }]]);
      expect(JSON.parse(readFileSync(appSettings(), 'utf8'))).toEqual({ edge: 'left', launchAtLogin: false });
    });

    it('does not touch the login item when none is registered, but still saves the choice off', () => {
      const { host, setLoginItemSettings } = app(false);

      expect(removeHooksAndForget(file, appSettings(), undefined, host)).toEqual({ code: 0, message: null });

      expect(setLoginItemSettings).not.toHaveBeenCalled();
      expect(JSON.parse(readFileSync(appSettings(), 'utf8'))).toEqual({ launchAtLogin: false });
    });

    it('reports a login item it cannot unregister without failing the hooks part (exit 0), and still saves the choice off', () => {
      const { host } = app(true, { fails: true });
      writeFileSync(file, ours);

      const result = removeHooksAndForget(file, appSettings(), undefined, host);

      expect(result.code).toBe(0);
      expect(result.message).toMatch(/login item.*registry is locked/);
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ model: 'opus' });
      expect(JSON.parse(readFileSync(appSettings(), 'utf8'))).toEqual({ launchAtLogin: false });
    });

    it('takes the login item out even when the hooks could not come out (exit 1)', () => {
      const { host, setLoginItemSettings } = app(true);
      writeFileSync(file, '{ // mine\n}');

      expect(removeHooksAndForget(file, appSettings(), undefined, host).code).toBe(1);

      expect(setLoginItemSettings).toHaveBeenCalledOnce();
    });

    it('notes, without failing the hooks part (exit 0), that the choice cannot be saved off', () => {
      const { host } = app(false);
      writeFileSync(file, ours);
      writeFileSync(appSettings(), '{"edge": "left"}');
      rename.blocked = appSettings();
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      const result = removeHooksAndForget(file, appSettings(), undefined, host);

      expect(result.code).toBe(0);
      expect(result.message).toMatch(/Couldn't save launch at login as off/);
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ model: 'opus' });
    });

    it('keeps exit 0 when settings.json is not a JSON object, leaving it as it was, and says so', () => {
      const { host } = app(false);
      writeFileSync(file, ours);
      writeFileSync(appSettings(), '[1, 2]');
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      const result = removeHooksAndForget(file, appSettings(), undefined, host);

      expect(result.code).toBe(0);
      expect(result.message).toMatch(/Couldn't save launch at login as off/);
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ model: 'opus' });
      expect(readFileSync(appSettings(), 'utf8')).toBe('[1, 2]');
    });

    it('never registers or unregisters a development build, but still saves the choice off', () => {
      const { host, setLoginItemSettings } = app(true, { isPackaged: false });

      removeHooksAndForget(file, appSettings(), undefined, host);

      expect(setLoginItemSettings).not.toHaveBeenCalled();
      expect(JSON.parse(readFileSync(appSettings(), 'utf8'))).toEqual({ launchAtLogin: false });
    });
  });
});

describe('startHooked (#62)', () => {
  it('says whether our SessionStart hook is in the file now, read afresh each time', () => {
    const { hooks } = choice(null);
    expect(hooks.startHooked()).toBe(false);

    hooks.turn(true);
    expect(hooks.startHooked()).toBe(true);

    // Taken out by hand, the rest of ours left: an install from before #62 looks the same.
    const settings = JSON.parse(readFileSync(file, 'utf8'));
    delete settings.hooks.SessionStart;
    writeFileSync(file, JSON.stringify(settings));
    expect(hooks.startHooked()).toBe(false);

    hooks.turn(false);
    expect(hooks.startHooked()).toBe(false);
  });

  it('is false for a file it cannot read', () => {
    writeFileSync(file, '{ "hooks": { "SessionStart": [ // a comment');
    expect(choice(true).hooks.startHooked()).toBe(false);
  });
});

describe('a newer version that installs more hook events (#62)', () => {
  const ALL = ['SessionStart', 'UserPromptSubmit', 'Stop', 'StopFailure', 'Notification', 'PermissionRequest', 'PostToolUse', 'SessionEnd'];
  /** The file as a yes from before #62 left it: every one of ours but SessionStart (and PermissionRequest, #63). */
  function installedBefore62() {
    choice(null).hooks.turn(true);
    const settings = JSON.parse(readFileSync(file, 'utf8'));
    delete settings.hooks.SessionStart;
    delete settings.hooks.PermissionRequest;
    writeFileSync(file, JSON.stringify(settings));
    return readFileSync(file, 'utf8');
  }

  it('asks about only the events the yes did not cover, without writing anything', () => {
    const before = installedBefore62();
    const { hooks } = choice(true);

    expect(hooks.newEvents()).toEqual(['SessionStart', 'PermissionRequest']);
    expect(Object.keys(hooks.status().newEntries ?? {})).toEqual(['SessionStart', 'PermissionRequest']);
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('adds just those on yes, beside the rest as they are, and saves that the yes now covers every event', () => {
    installedBefore62();
    const settings = JSON.parse(readFileSync(file, 'utf8'));
    settings.hooks.Stop[0].hooks[0].timeout = 9; // Tuned by the user: stays.
    writeFileSync(file, JSON.stringify(settings));
    const { hooks, save } = choice(true);

    expect(hooks.addNew()).toMatchObject({ on: true, problem: null, newEntries: null });

    const after = JSON.parse(readFileSync(file, 'utf8'));
    expect(Object.keys(after.hooks)).toEqual([...Object.keys(settings.hooks), 'SessionStart', 'PermissionRequest']);
    expect(after.hooks.Stop[0].hooks[0].timeout).toBe(9);
    expect(ourHandlers()).toHaveLength(8);
    expect(save).toHaveBeenCalledWith({ claudeHookEvents: ALL });
    expect(hooks.startHooked()).toBe(true);
  });

  it('asks nothing with the choice off or not made, once the yes covers every event, or with the new ones there already', () => {
    installedBefore62();
    expect(choice(false).hooks.newEvents()).toEqual([]);
    expect(choice(null).hooks.newEvents()).toEqual([]);
    expect(choice(true, FWD, true, ALL).hooks.newEvents()).toEqual([]);
    expect(choice(true, FWD, true, ALL).hooks.status().newEntries).toBeNull();

    choice(null).hooks.turn(true); // Every one of ours there, SessionStart too (turned off and on).
    expect(choice(true).hooks.newEvents()).toEqual([]);
  });

  it('asks nothing when the user took every one of ours out by hand: those stay out (#7)', () => {
    installedBefore62();
    writeFileSync(file, JSON.stringify({ model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } }));
    expect(choice(true).hooks.newEvents()).toEqual([]);
  });

  it('asks nothing when the file cannot be read: nothing would be added to it', () => {
    writeFileSync(file, '{ "hooks": { "Stop": [ // a comment');
    expect(choice(true).hooks.newEvents()).toEqual([]);
  });

  it('a yes from #62 asks about PermissionRequest alone (#63), with its long timeout, and Approvals stay off until it is added', () => {
    installedBefore62();
    const { hooks } = choice(true);
    hooks.addNew(); // SessionStart and PermissionRequest went in; take PermissionRequest out again, as a #62 yes left it.
    const settings = JSON.parse(readFileSync(file, 'utf8'));
    delete settings.hooks.PermissionRequest;
    writeFileSync(file, JSON.stringify(settings));
    const since62 = ALL.filter((event) => event !== 'PermissionRequest');

    const asked = choice(true, FWD, true, since62).hooks;
    expect(asked.newEvents()).toEqual(['PermissionRequest']);
    expect(asked.status().newEntries).toEqual({ PermissionRequest: [{ hooks: [{ type: 'command', ...FWD, timeout: 600 }] }] });
    expect(JSON.parse(readFileSync(file, 'utf8')).hooks.PermissionRequest).toBeUndefined();

    asked.addNew();
    expect(JSON.parse(readFileSync(file, 'utf8')).hooks.PermissionRequest).toEqual([{ hooks: [{ type: 'command', ...FWD, timeout: 600 }] }]);
  });

  it('a yes covers every event: later versions ask only about what they add', () => {
    const { hooks, save } = choice(null);
    hooks.turn(true);
    expect(save).toHaveBeenCalledWith({ claudeHooks: true, claudeHookEvents: ALL });
  });

  it('says why, and saves nothing, when the new ones cannot be added', () => {
    const before = installedBefore62();
    const { hooks, save } = choice(true);
    rename.blocked = file;

    expect(hooks.addNew().problem).toMatch(/EPERM/);
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(save).not.toHaveBeenCalled();
    expect(hooks.newEvents()).toEqual(['SessionStart', 'PermissionRequest']);
  });
});

describe('closing the consent window unanswered (#137 ruling)', () => {
  const ALL = ['SessionStart', 'UserPromptSubmit', 'Stop', 'StopFailure', 'Notification', 'PermissionRequest', 'PostToolUse', 'SessionEnd'];
  /** Hooks on from a yes covering every event, then SessionStart taken out by hand: the Peek asks for the hooks again. */
  function onWithoutSessionStart() {
    choice(null).hooks.turn(true);
    const settings = JSON.parse(readFileSync(file, 'utf8'));
    delete settings.hooks.SessionStart;
    writeFileSync(file, JSON.stringify(settings));
    return readFileSync(file, 'utf8');
  }

  it('opened from the Peek, changes nothing: no hook taken out, no choice saved', () => {
    const before = onWithoutSessionStart();
    const { hooks, save } = choice(true, FWD, true, ALL);

    expect(hooks.closedUnanswered('peek')).toBeNull();

    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(save).not.toHaveBeenCalled();
  });

  it('on newer events, changes nothing either', () => {
    const before = onWithoutSessionStart();
    const { hooks, save } = choice(true);

    expect(hooks.closedUnanswered('new-events')).toBeNull();

    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(save).not.toHaveBeenCalled();
  });

  it('on the first-run question, never takes out hooks of ours already there: no answer, asked again next start', () => {
    const before = onWithoutSessionStart();
    const { hooks, save } = choice(null);

    expect(hooks.closedUnanswered('first-run')).toBeNull();

    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(save).not.toHaveBeenCalled();
  });

  it("on the first-run question with none of ours there, is Don't add: the no is saved, the file isn't written", () => {
    const before = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } });
    writeFileSync(file, before);
    const { hooks, save } = choice(null);

    expect(hooks.closedUnanswered('first-run')).toMatchObject({ on: false, problem: null });

    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(save).toHaveBeenCalledWith({ claudeHooks: false });
  });

  it('on the first-run question with a file it cannot read, is no answer', () => {
    writeFileSync(file, '{ not json');
    const { hooks, save } = choice(null);

    expect(hooks.closedUnanswered('first-run')).toBeNull();

    expect(readFileSync(file, 'utf8')).toBe('{ not json');
    expect(save).not.toHaveBeenCalled();
  });
});

describe('the Codex hooks choice (#149)', () => {
  /** Codex's hooks.json in a temp CODEX_HOME, never the real ~/.codex. */
  const codexFile = () => join(dir, 'codex-home', 'hooks.json');
  const theirs = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done', timeout: 10 }] }] } };
  const codexChoice = (saved: boolean | null, forwarder = FWD) => {
    const save = vi.fn(() => true);
    const onUpdated = vi.fn();
    return { save, onUpdated, hooks: createHookChoice({ file: codexFile(), installer: codexInstaller(forwarder), keys: CODEX_CHOICE, saved, save, log: vi.fn(), onUpdated }) };
  };
  const inFile = () => JSON.parse(readFileSync(codexFile(), 'utf8')) as { hooks: Record<string, unknown[]> };

  it('shows exactly what it would add and writes nothing before a yes, not even the folder', () => {
    const { hooks } = codexChoice(null);

    const status = hooks.status();

    expect(status).toMatchObject({ on: false, file: codexFile(), problem: null, newEntries: null });
    expect(Object.keys(status.entries)).toEqual(['SessionStart', 'UserPromptSubmit', 'PermissionRequest', 'Stop', 'SessionEnd', 'Interrupt']);
    expect(status.entries.Stop[0].hooks[0]).toMatchObject({ commandWindows: expect.stringContaining('"--provider" "codex"'), timeout: 5 });
    expect(existsSync(join(dir, 'codex-home'))).toBe(false);
  });

  it('on yes creates a missing hooks.json with our entries, and saves the choice under its own keys', () => {
    const { hooks, save } = codexChoice(null);

    expect(hooks.turn(true)).toMatchObject({ on: true, problem: null });

    expect(Object.keys(inFile().hooks)).toHaveLength(6);
    expect(save).toHaveBeenCalledWith({ codexHooks: true, codexHookEvents: ['SessionStart', 'UserPromptSubmit', 'PermissionRequest', 'Stop', 'SessionEnd', 'Interrupt'] });
  });

  it("keeps a copy of the file before the first write, and everyone else's hooks", () => {
    mkdirSync(join(dir, 'codex-home'));
    const before = JSON.stringify(theirs, null, 2);
    writeFileSync(codexFile(), before);
    const { hooks } = codexChoice(null);

    hooks.turn(true);

    expect(readFileSync(`${codexFile()}.terminal-sessions-backup`, 'utf8')).toBe(before);
    expect(inFile().hooks.Stop).toHaveLength(2);
    expect(inFile().hooks.Stop[0]).toEqual(theirs.hooks.Stop[0]);
  });

  it('leaves a malformed hooks.json exactly as it is, says why, and saves nothing', () => {
    mkdirSync(join(dir, 'codex-home'));
    writeFileSync(codexFile(), '{ "hooks": ');
    const { hooks, save } = codexChoice(null);

    expect(hooks.turn(true).problem).toMatch(/hooks\.json: it is not plain JSON/);

    expect(readFileSync(codexFile(), 'utf8')).toBe('{ "hooks": ');
    expect(readdirSync(join(dir, 'codex-home'))).toEqual(['hooks.json']);
    expect(save).not.toHaveBeenCalled();
  });

  it("turning it off takes out only ours, leaving the user's hooks as they were", () => {
    mkdirSync(join(dir, 'codex-home'));
    writeFileSync(codexFile(), JSON.stringify(theirs));
    const { hooks, save } = codexChoice(null);
    hooks.turn(true);

    expect(hooks.turn(false)).toMatchObject({ on: false, problem: null });

    expect(inFile()).toEqual(theirs);
    expect(save).toHaveBeenLastCalledWith({ codexHooks: false });
  });

  it('closing the first ask unanswered is no: saved, and nothing is written', () => {
    const { hooks, save } = codexChoice(null);

    expect(hooks.closedUnanswered('first-run')).toMatchObject({ on: false, problem: null });

    expect(existsSync(codexFile())).toBe(false);
    expect(save).toHaveBeenCalledWith({ codexHooks: false });
  });

  it('brings ours up to date at start where the app moved, and leaves them be where it did not', () => {
    codexChoice(null, MOVED).hooks.turn(true);

    codexChoice(true).hooks.refresh();
    const moved = readFileSync(codexFile(), 'utf8');
    codexChoice(true).hooks.refresh();

    expect(moved).toContain(FWD.command);
    expect(moved).not.toContain(MOVED.command);
    expect(readFileSync(codexFile(), 'utf8')).toBe(moved); // Unchanged, so Codex still trusts them.
  });

  it('says when a start rewrote ours, as Codex then needs them trusted again; not when it left them be', () => {
    codexChoice(null, MOVED).hooks.turn(true);

    const moved = codexChoice(true);
    moved.hooks.refresh();
    const again = codexChoice(true);
    again.hooks.refresh();

    expect(moved.onUpdated).toHaveBeenCalledOnce();
    expect(again.onUpdated).not.toHaveBeenCalled();
  });

  it("is a choice of its own: a yes to either Provider's hooks writes nothing of the other's, file or setting", () => {
    const saved: Record<string, unknown> = {};
    const save = (changes: object) => (Object.assign(saved, changes), true);
    const claude = createHookChoice({ file, installer: claudeInstaller(FWD), keys: CLAUDE_CHOICE, saved: null, save, log: vi.fn() });
    const codex = createHookChoice({ file: codexFile(), installer: codexInstaller(FWD), keys: CODEX_CHOICE, saved: null, save, log: vi.fn() });

    codex.decline();
    claude.turn(true);
    expect(existsSync(codexFile())).toBe(false);
    expect(saved).toMatchObject({ claudeHooks: true, codexHooks: false });

    const claudeFile = readFileSync(file, 'utf8');
    codex.turn(true);
    expect(readFileSync(file, 'utf8')).toBe(claudeFile);
    expect(saved).toMatchObject({ claudeHooks: true, codexHooks: true });
    expect(Object.keys(inFile().hooks)).toHaveLength(6);
  });
});
