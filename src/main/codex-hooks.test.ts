import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { codexCommand, codexHooksFile, codexInstaller } from './codex-hooks';
import type { ForwarderCommand } from './hook-forwarder';
import type { SettingsChange } from './hook-installer';

/** The forwarder as a packaged app on Windows runs it, with spaces in both paths (#149). */
const FWD = { command: 'C:\\Program Files\\Terminal Sessions\\Terminal-Sessions.exe', args: ['--terminal-sessions-hook', 'C:\\Users\\Jo Doe\\AppData\\Roaming\\terminal-sessions\\hook-channel'] };

describe('codexCommand', () => {
  it('quotes the forwarder for sh and for cmd.exe, tagged as Codex', () => {
    expect(codexCommand(FWD)).toEqual({
      command: "'C:\\Program Files\\Terminal Sessions\\Terminal-Sessions.exe' '--terminal-sessions-hook' 'C:\\Users\\Jo Doe\\AppData\\Roaming\\terminal-sessions\\hook-channel' '--provider' 'codex'",
      commandWindows: '"C:\\Program Files\\Terminal Sessions\\Terminal-Sessions.exe" "--terminal-sessions-hook" "C:\\Users\\Jo Doe\\AppData\\Roaming\\terminal-sessions\\hook-channel" "--provider" "codex"',
    });
  });

  it("keeps a single quote literal for sh: ends the quote, escapes it, opens another", () => {
    expect(codexCommand({ command: "/Users/o'neil/app", args: [] })?.command).toBe("'/Users/o'\\''neil/app' '--provider' 'codex'");
  });

  it('is null for a path cmd.exe would change: a percent sign (variables), a double quote, or a ! (delayed expansion)', () => {
    expect(codexCommand({ command: 'C:\\100%\\app.exe', args: [] })).toBeNull();
    expect(codexCommand({ command: '/odd/"name"/app', args: [] })).toBeNull();
    expect(codexCommand({ command: 'C:\\Hi!\\app.exe', args: [] })).toBeNull();
  });
});

describe('codexCommand through the real shells', () => {
  /** A stand-in for the app in a folder whose name holds spaces, a quote and an ampersand: it prints the arguments it got. */
  let dir: string;
  let forwarder: ForwarderCommand;
  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "ts codex Jo's & Co ")));
    writeFileSync(join(dir, 'print args.js'), 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
    // Node's own path holds a space on Windows (C:\Program Files\nodejs).
    forwarder = { command: process.execPath, args: [join(dir, 'print args.js'), '--terminal-sessions-hook', join(dir, 'hook channel')] };
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const expected = () => ['--terminal-sessions-hook', join(dir, 'hook channel'), '--provider', 'codex'];

  it.runIf(process.platform === 'win32')('runs commandWindows as Codex does on Windows: cmd.exe /C "<line>"', () => {
    const { commandWindows } = codexCommand(forwarder)!;
    // Codex passes the line as one raw argument wrapped in quotes (command_runner.rs).
    const run = spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/C', `"${commandWindows}"`], { windowsVerbatimArguments: true, encoding: 'utf8' });

    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual(expected());
  });

  it('runs command as Codex does elsewhere: sh -lc "<line>" (Git Bash on Windows)', (context) => {
    const sh = [process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\sh.exe' : '/bin/sh'].find((path) => existsSync(path));
    if (!sh) return context.skip('no sh here');
    const run = spawnSync(sh, ['-lc', codexCommand(forwarder)!.command], { encoding: 'utf8' });

    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout.trim().split('\n').at(-1)!)).toEqual(expected());
  });
});

describe('codexHooksFile', () => {
  it('is hooks.json in CODEX_HOME, else in ~/.codex', () => {
    expect(codexHooksFile({ CODEX_HOME: '/tmp/codex' }, '/home/me')).toBe(join('/tmp/codex', 'hooks.json'));
    expect(codexHooksFile({}, '/home/me')).toBe(join('/home/me', '.codex', 'hooks.json'));
  });
});

/** Our handler as install adds it, running `fwd`. */
const ours = (timeout = 5, fwd = FWD) => ({ type: 'command', ...codexCommand(fwd), timeout });
/** What install adds to an empty file (research 0004; #149: SessionEnd and Interrupt get Codex's 3 s ceiling). */
const ENTRIES = {
  SessionStart: [{ hooks: [ours()] }],
  UserPromptSubmit: [{ hooks: [ours()] }],
  PermissionRequest: [{ hooks: [ours()] }],
  Stop: [{ hooks: [ours()] }],
  SessionEnd: [{ hooks: [ours(3)] }],
  Interrupt: [{ hooks: [ours(3)] }],
};
/** Someone else's hooks, as a user or another tool keeps them in hooks.json. */
const THEIRS = { description: 'My hooks', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'notify-send done', timeout: 10 }] }], PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: './guard.sh' }] }] } };
/** The app after it moved: reinstalled elsewhere, or run from another checkout. */
const MOVED = { command: '/Applications/Terminal-Sessions.app/Contents/MacOS/Terminal-Sessions', args: ['--terminal-sessions-hook', '/Users/me/Library/Application Support/terminal-sessions/hook-channel'] };

const installer = codexInstaller(FWD);
const json = (change: SettingsChange) => {
  if (change.kind !== 'changed') throw new Error(`expected a change, got ${JSON.stringify(change)}`);
  return JSON.parse(change.text) as { description?: string; hooks: Record<string, unknown[]> };
};

describe('codexInstaller', () => {
  it('lists the entries it adds: the six Status events, each running the forwarder tagged as Codex', () => {
    expect(installer.entries).toEqual(ENTRIES);
  });

  it('adds them to a missing file', () => {
    expect(json(installer.add(null))).toEqual({ hooks: ENTRIES });
  });

  it("adds them beside other hooks, keeping everyone else's entries and the description", () => {
    const added = json(installer.add(JSON.stringify(THEIRS, null, 2)));

    expect(added.description).toBe('My hooks');
    expect(added.hooks.Stop).toEqual([...THEIRS.hooks.Stop, ...ENTRIES.Stop]);
    expect(added.hooks.PreToolUse).toEqual(THEIRS.hooks.PreToolUse);
    expect(added.hooks.Interrupt).toEqual(ENTRIES.Interrupt);
  });

  it('adds nothing twice', () => {
    const once = json(installer.add(null));
    expect(installer.add(JSON.stringify(once))).toEqual({ kind: 'unchanged' });
  });

  it.each([
    ['not JSON', '{ "hooks": { // mine\n} }'],
    ['not an object', '[]'],
    ['hooks not an object', '{"hooks": []}'],
    ['an event not a list', '{"hooks": {"Stop": {}}}'],
  ])('leaves a file that is %s exactly as it is, and says so', (_, text) => {
    expect(installer.add(text)).toMatchObject({ kind: 'unreadable' });
    expect(installer.remove(text).kind).not.toBe('changed');
  });

  it('says why when the app is somewhere cmd.exe would misread, and adds nothing', () => {
    expect(codexInstaller({ command: 'C:\\100%\\app.exe', args: [] }).add(null)).toEqual({ kind: 'unreadable', reason: expect.stringMatching(/%.*!/) });
    expect(codexInstaller({ command: 'C:\\Hi!\\app.exe', args: [] }).add(null)).toMatchObject({ kind: 'unreadable' });
  });

  it('there, brings nothing up to date, and says so only while ours from elsewhere are in the file', () => {
    const stuck = codexInstaller({ command: 'C:\\100%\\app.exe', args: [] });
    expect(stuck.update(null)).toEqual({ kind: 'unchanged' });
    expect(stuck.update(JSON.stringify(THEIRS))).toEqual({ kind: 'unchanged' });
    expect(stuck.update(JSON.stringify(json(codexInstaller(MOVED).add(null))))).toMatchObject({ kind: 'unreadable' });
  });

  it("never counts a user's hook that only mentions the forwarder as ours: not to take out, nor as there", () => {
    const lookAlikes = [
      { type: 'command', command: 'pkill -f -- --terminal-sessions-hook' },
      { type: 'command', command: 'echo x', commandWindows: 'mylog.cmd "C:\\app.exe" "--terminal-sessions-hook" "C:\\ch" "--provider" "codex"' },
      { type: 'command', command: "'/app' '--terminal-sessions-hook' '/ch'" }, // Not tagged as Codex.
      { type: 'command', command: "'/app' '--terminal-sessions-hook' '/ch' '--provider' 'codex' && say hi" },
    ];
    const mine = JSON.stringify({ hooks: { Stop: [{ hooks: lookAlikes }] } });

    expect(installer.has(mine, 'Stop')).toBe(false);
    expect(installer.remove(mine)).toEqual({ kind: 'unchanged' });
    expect(json(installer.remove(JSON.stringify(json(installer.add(mine))))).hooks.Stop).toEqual([{ hooks: lookAlikes }]);
  });

  it('takes out exactly ours, leaving the file as it was before', () => {
    const before = JSON.stringify(THEIRS, null, 2);
    const added = json(installer.add(before));

    expect(json(installer.remove(JSON.stringify(added, null, 2)))).toEqual(THEIRS);
    expect(installer.remove(before)).toEqual({ kind: 'unchanged' });
    expect(installer.remove(null)).toEqual({ kind: 'unchanged' });
  });

  it('takes out ours wherever the app was when they were added, and says the file holds them until then', () => {
    const added = JSON.stringify(json(codexInstaller(MOVED).add(null)));

    expect(installer.has(added, 'Stop')).toBe(true);
    expect(json(installer.remove(added))).toEqual({});
    expect(installer.has(JSON.stringify(THEIRS), 'Stop')).toBe(false);
  });

  it('brings ours up to date in place where the app moved, keeping a tuned timeout; not back where taken out', () => {
    const old = json(codexInstaller(MOVED).add(null));
    old.hooks.Stop = [{ hooks: [{ ...ours(5, MOVED), timeout: 30, statusMessage: 'Telling Terminal-Sessions' }] }];
    delete old.hooks.Interrupt;

    const updated = json(installer.update(JSON.stringify(old)));

    expect(updated.hooks.Stop).toEqual([{ hooks: [{ ...ours(), timeout: 30, statusMessage: 'Telling Terminal-Sessions' }] }]);
    expect(updated.hooks.SessionStart).toEqual(ENTRIES.SessionStart);
    expect(updated.hooks).not.toHaveProperty('Interrupt');
    // Unchanged where it already runs the app where it is, so Codex keeps trusting it (its hash stays).
    expect(installer.update(JSON.stringify(updated))).toEqual({ kind: 'unchanged' });
  });
});
