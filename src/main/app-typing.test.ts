import type { execFile } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { claudeAppTarget, typeIntoApp, typingProblem } from './app-typing';

describe('typingProblem', () => {
  it('is null once the app took the reply', () => {
    expect(typingProblem('RESULT:ok\r\n')).toBeNull();
  });

  it('says why for each outcome that typed nothing or sent nothing', () => {
    expect(typingProblem('RESULT:no-app')).toMatch(/isn’t open/);
    expect(typingProblem('RESULT:many-chats')).toMatch(/More than one/);
    expect(typingProblem('RESULT:draft')).toMatch(/unsent text/);
    expect(typingProblem('RESULT:not-taken')).toMatch(/still in the app’s message box/);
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
    const typing = { process: 'claude', window: 'Claude', chat: 'Fix it', text: 'secret-ish reply text' };
    expect(await typeIntoApp(typing, run)).toBeNull();
    expect(args.join(' ')).not.toContain('secret-ish');
    expect(JSON.parse(Buffer.from(stdin.trim(), 'base64').toString('utf8'))).toEqual(typing);
  });

  it('fails plainly when PowerShell does not run', async () => {
    const run = ((_file: string, _args: string[], _options: object, done: (error: Error | null, stdout: string) => void) => {
      setTimeout(() => done(new Error('spawn powershell.exe ENOENT'), ''));
      return { stdin: { end() {} } };
    }) as unknown as typeof execFile;
    expect(await typeIntoApp({ process: 'claude', window: 'Claude', chat: 'x', text: 'y' }, run)).toBe('Couldn’t type into the Claude app');
  });
});
