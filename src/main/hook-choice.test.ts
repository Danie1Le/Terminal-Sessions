import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHookChoice, removeHooksAndForget } from './hook-choice';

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
  dir = mkdtempSync(join(tmpdir(), 'ts-choice-'));
  file = join(dir, 'settings.json');
});
afterEach(() => {
  rename.blocked = '';
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const choice = (saved: boolean | null, port = 47615, saves = true) => {
  const save = vi.fn(() => saves);
  return { save, hooks: createHookChoice({ file, port, saved, save }) };
};
const ourUrls = () => JSON.stringify(JSON.parse(readFileSync(file, 'utf8'))).match(/http:\/\/127\.0\.0\.1:\d+\/hooks/g) ?? [];

describe('createHookChoice', () => {
  it('shows the file and the exact entries before anything is written', () => {
    const { hooks } = choice(null);

    const status = hooks.status();

    expect(status).toMatchObject({ on: false, file, problem: null });
    expect(status.entries.Notification).toEqual([
      { matcher: 'permission_prompt', hooks: [{ type: 'http', url: 'http://127.0.0.1:47615/hooks', timeout: 5, headers: { 'X-Claude-Bridge-Session': '$CLAUDE_CODE_BRIDGE_SESSION_ID' }, allowedEnvVars: ['CLAUDE_CODE_BRIDGE_SESSION_ID'] }] },
    ]);
    expect(existsSync(file)).toBe(false);
  });

  it('adds the hooks on yes, and saves the choice', () => {
    const { hooks, save } = choice(null);

    expect(hooks.turn(true)).toMatchObject({ on: true, problem: null });

    expect(ourUrls()).toHaveLength(6);
    expect(save).toHaveBeenCalledWith({ claudeHooks: true });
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

  it('declining takes out ours already there (added by hand), then saves the choice', () => {
    writeFileSync(file, JSON.stringify({ model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'http', url: 'http://127.0.0.1:47615/hooks' }] }] } }));
    const { hooks, save } = choice(null);

    expect(hooks.decline()).toMatchObject({ on: false, problem: null });

    expect(ourUrls()).toEqual([]);
    expect(save).toHaveBeenCalledWith({ claudeHooks: false });
  });

  it('declining after a yes whose choice could not be saved takes the added entries out again', () => {
    writeFileSync(file, '{"model":"opus"}');
    const save = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    const hooks = createHookChoice({ file, port: 47615, saved: null, save });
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
    const { hooks } = choice(null, 47615, false);

    expect(hooks.turn(next).problem).toMatch(/Couldn't save this choice/);
  });

  it('says so when a no cannot be saved', () => {
    expect(choice(null, 47615, false).hooks.decline().problem).toMatch(/Couldn't save this choice/);
  });

  it('on start, moves hooks that are on to the current port', () => {
    choice(null, 47615).hooks.turn(true);

    expect(choice(true, 50000).hooks.refresh()).toMatchObject({ on: true, problem: null });

    expect(new Set(ourUrls())).toEqual(new Set(['http://127.0.0.1:50000/hooks']));
  });

  it('on start, upgrades hooks that are on from the #7 shape to carry the Remote Control id (#8)', () => {
    const old = { hooks: { Stop: [{ hooks: [{ type: 'http', url: 'http://127.0.0.1:47615/hooks', timeout: 5 }] }] } };
    writeFileSync(file, JSON.stringify(old));

    expect(choice(true).hooks.refresh()).toMatchObject({ on: true, problem: null });

    expect(JSON.parse(readFileSync(file, 'utf8')).hooks.Stop[0].hooks[0]).toMatchObject({
      headers: { 'X-Claude-Bridge-Session': '$CLAUDE_CODE_BRIDGE_SESSION_ID' },
      allowedEnvVars: ['CLAUDE_CODE_BRIDGE_SESSION_ID'],
    });
  });

  it('on start, moves the port and upgrades the #7 shape together', () => {
    writeFileSync(file, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'http', url: 'http://127.0.0.1:47615/hooks', timeout: 5 }] }] } }));

    expect(choice(true, 50000).hooks.refresh()).toMatchObject({ on: true, problem: null });

    expect(JSON.parse(readFileSync(file, 'utf8')).hooks.Stop[0].hooks[0]).toEqual({
      type: 'http',
      url: 'http://127.0.0.1:50000/hooks',
      timeout: 5,
      headers: { 'X-Claude-Bridge-Session': '$CLAUDE_CODE_BRIDGE_SESSION_ID' },
      allowedEnvVars: ['CLAUDE_CODE_BRIDGE_SESSION_ID'],
    });
    const settled = readFileSync(file, 'utf8');
    choice(true, 50000).hooks.refresh();
    expect(readFileSync(file, 'utf8')).toBe(settled);
  });

  it('on start, leaves #7-shape hooks alone while the choice is off or unasked', () => {
    const old = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'http', url: 'http://127.0.0.1:47615/hooks', timeout: 5 }] }] } });
    writeFileSync(file, old);

    choice(false).hooks.refresh();
    choice(null).hooks.refresh();

    expect(readFileSync(file, 'utf8')).toBe(old);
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

    expect(ourUrls()).toHaveLength(6);
    expect(save).toHaveBeenCalledWith({ claudeHooks: true });
  });

  it('shows on when our entries are in the file, whatever the saved choice', () => {
    writeFileSync(file, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'http', url: 'http://127.0.0.1:47615/hooks' }] }] } }));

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

  it('drops a failed start-up move once the file, fixed by hand, holds ours at the current port, writing nothing', () => {
    choice(null, 47615).hooks.turn(true);
    const atOldPort = readFileSync(file, 'utf8');
    writeFileSync(file, `// mine\n${atOldPort}`);
    const { hooks } = choice(true, 50000);
    expect(hooks.refresh().problem).toMatch(/not plain JSON/);

    writeFileSync(file, atOldPort); // Comment gone, but still at the old port.
    expect(hooks.status().problem).toMatch(/not plain JSON/);
    expect(readFileSync(file, 'utf8')).toBe(atOldPort);

    const atNewPort = atOldPort.replaceAll(':47615/', ':50000/');
    writeFileSync(file, atNewPort);
    expect(hooks.status()).toMatchObject({ on: true, problem: null });
    expect(readFileSync(file, 'utf8')).toBe(atNewPort);
  });

  it('keeps showing why a start-up move failed, until a change goes through', () => {
    choice(null, 47615).hooks.turn(true);
    const withComment = `// mine\n${readFileSync(file, 'utf8')}`;
    writeFileSync(file, withComment);
    const { hooks } = choice(true, 50000);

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
  const ours = JSON.stringify({ model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'http', url: 'http://127.0.0.1:47615/hooks' }] }] } });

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
});
