import type { execFile } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { APP_BUSY, claudeAppTarget, MAYBE_SENT, PROBLEMS, replyInClaudeApp, typeIntoApp, typingIntoApp, typingProblem, type AppTyping } from './app-typing';
import { NOT_IN_APP, SHARED_TITLE } from './claude-app-sessions';

describe('typingProblem', () => {
  it('is null once the app took the reply', () => {
    expect(typingProblem('RESULT:ok\r\n')).toBeNull();
  });

  it('says why for each outcome that typed nothing or sent nothing', () => {
    expect(typingProblem('RESULT:no-app')).toMatch(/isn’t open/);
    expect(typingProblem('RESULT:many-sessions')).toBe(SHARED_TITLE);
    expect(typingProblem('RESULT:draft')).toMatch(/unsent text/);
    expect(typingProblem('RESULT:not-taken')).toMatch(/still in the app’s message box/);
  });

  it.each(['no-app', 'no-session', 'many-sessions', 'not-opened', 'no-box', 'draft', 'typing', 'left', 'timeout', 'focus-lost', 'not-taken', 'maybe-sent', 'stopped'])(
    'has its own note for %s',
    (outcome) => {
      expect(typingProblem(`STAGE:typing\nRESULT:${outcome}`)).toBe(PROBLEMS[outcome]);
      expect(PROBLEMS[outcome]).not.toBe('Couldn’t type into the Claude app');
    },
  );

  it('tells the user what another window may have got when the focus moved mid-reply', () => {
    expect(typingProblem('RESULT:focus-lost')).toMatch(/Part of it may have been typed into that window/);
  });

  it('says to check the app first for any failure after Enter, never a plain failure', () => {
    expect(typingProblem('STAGE:typing\nSTAGE:sent\nRESULT:maybe-sent')).toBe(MAYBE_SENT);
    expect(typingProblem('RESULT:not-taken')).toMatch(/Check the app before sending again/);
  });

  it('reads a run cut short (killed or crashed, no outcome) by the furthest stage it reached', () => {
    expect(typingProblem('STAGE:typing\nSTAGE:sent\n')).toBe(MAYBE_SENT);
    expect(typingProblem('STAGE:typing\n')).toMatch(/stopped partway/);
  });

  it('gives a plain failure for anything it does not know, or no outcome at all', () => {
    expect(typingProblem('RESULT:error')).toBe('Couldn’t type into the Claude app');
    expect(typingProblem('')).toBe('Couldn’t type into the Claude app');
  });
});

describe('claudeAppTarget', () => {
  it('is the Claude desktop app unless a test points elsewhere', () => {
    expect(claudeAppTarget({})).toEqual({ process: 'claude', window: 'Claude' });
    expect(claudeAppTarget({ TS_CLAUDE_APP_PROCESS: 'electron', TS_CLAUDE_APP_WINDOW: 'Fake Chat' })).toEqual({ process: 'electron', window: 'Fake Chat' });
  });
});

describe('typeIntoApp', () => {
  it('hands the reply over on stdin, never on the command line, and reads the outcome', async () => {
    let args: string[] = [];
    let stdin = '';
    const run = ((_file: string, given: string[], _options: object, done: (error: Error | null, stdout: string) => void) => {
      args = given;
      setTimeout(() => done(null, 'RESULT:ok\n'));
      return { stdin: { end: (data: string) => (stdin = data) } };
    }) as unknown as typeof execFile;
    const typing = { process: 'claude', window: 'Claude', session: 'Fix it', text: 'secret-ish reply text' };
    expect(await typeIntoApp(typing, run)).toBeNull();
    expect(args.join(' ')).not.toContain('secret-ish');
    expect(JSON.parse(Buffer.from(stdin.trim(), 'base64').toString('utf8'))).toEqual(typing);
  });

  it('fails plainly when PowerShell does not run', async () => {
    const run = ((_file: string, _args: string[], _options: object, done: (error: Error | null, stdout: string) => void) => {
      setTimeout(() => done(new Error('spawn powershell.exe ENOENT'), ''));
      return { stdin: { end() {} } };
    }) as unknown as typeof execFile;
    expect(await typeIntoApp({ process: 'claude', window: 'Claude', session: 'x', text: 'y' }, run)).toBe('Couldn’t type into the Claude app');
  });

  it('runs Windows PowerShell from System32 by full path, never by name', async () => {
    let file = '';
    const run = ((given: string, _args: string[], _options: object, done: (error: Error | null, stdout: string) => void) => {
      file = given;
      setTimeout(() => done(null, 'RESULT:ok'));
      return { stdin: { end() {} } };
    }) as unknown as typeof execFile;
    await typeIntoApp({ process: 'claude', window: 'Claude', session: 'x', text: 'y' }, run);
    expect(file).toMatch(/[\\/]System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/);
  });

  it("reads the outcome even when PowerShell reports an error, and is cautious when it was killed after Enter", async () => {
    const runWith = (stdout: string) =>
      ((_file: string, _args: string[], _options: object, done: (error: Error | null, stdout: string) => void) => {
        setTimeout(() => done(new Error('Command failed'), stdout));
        return { stdin: { end() {} } };
      }) as unknown as typeof execFile;
    const typing = { process: 'claude', window: 'Claude', session: 'x', text: 'y' };
    expect(await typeIntoApp(typing, runWith('STAGE:typing\nRESULT:draft\n'))).toBe(PROBLEMS.draft);
    expect(await typeIntoApp(typing, runWith('STAGE:typing\nSTAGE:sent\n'))).toBe(MAYBE_SENT);
  });
});

describe('replyInClaudeApp', () => {
  function appData(records: object[]): string {
    const data = mkdtempSync(path.join(tmpdir(), 'ts-app-typing-'));
    const folder = path.join(data, 'claude-code-sessions', 'account', 'org');
    mkdirSync(folder, { recursive: true });
    records.forEach((record, i) => writeFileSync(path.join(folder, `local_${i}.json`), JSON.stringify(record)));
    return data;
  }

  it("types into the app's session named in its records, at the app the environment names", async () => {
    const data = appData([{ title: 'Fix it', cliSessionId: 'cli-a' }]);
    const type = vi.fn(async (_typing: AppTyping) => null);
    expect(await replyInClaudeApp('cli-a', 'hello', { TS_CLAUDE_APP_DATA: data, TS_CLAUDE_APP_PROCESS: 'electron', TS_CLAUDE_APP_WINDOW: 'Fake' }, type)).toBeNull();
    expect(type).toHaveBeenCalledWith({ process: 'electron', window: 'Fake', session: 'Fix it', text: 'hello' });
    rmSync(data, { recursive: true, force: true });
  });

  it('starts no PowerShell when the records refuse', async () => {
    const data = appData([]);
    const type = vi.fn(async (_typing: AppTyping) => null);
    expect(await replyInClaudeApp('cli-a', 'hello', { TS_CLAUDE_APP_DATA: data }, type)).toBe(NOT_IN_APP);
    expect(type).not.toHaveBeenCalled();
    rmSync(data, { recursive: true, force: true });
  });

  it('types one reply at a time across all sessions: another meanwhile is refused, and the next after it runs', async () => {
    const data = appData([
      { title: 'A', cliSessionId: 'cli-a' },
      { title: 'B', cliSessionId: 'cli-b' },
    ]);
    const env = { TS_CLAUDE_APP_DATA: data };
    let finish: (problem: string | null) => void = () => {};
    const slow = vi.fn((_typing: AppTyping) => new Promise<string | null>((resolve) => (finish = resolve)));
    const first = replyInClaudeApp('cli-a', 'one', env, slow);
    expect(typingIntoApp()).toBe(true);
    const type = vi.fn(async (_typing: AppTyping) => null);
    expect(await replyInClaudeApp('cli-b', 'two', env, type)).toBe(APP_BUSY);
    expect(await replyInClaudeApp('cli-a', 'again', env, type)).toBe(APP_BUSY);
    await vi.waitFor(() => expect(slow).toHaveBeenCalled());
    finish(null);
    expect(await first).toBeNull();
    expect(typingIntoApp()).toBe(false);
    expect(await replyInClaudeApp('cli-b', 'two', env, type)).toBeNull();
    expect(type).toHaveBeenCalledTimes(1);
    rmSync(data, { recursive: true, force: true });
  });
});
