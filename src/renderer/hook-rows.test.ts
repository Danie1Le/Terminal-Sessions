import { describe, expect, it } from 'vitest';
import { INSTALLED_HOOK_EVENTS } from '../main/hook-adapter';
import { CODEX_HOOK_EVENTS, codexInstaller } from '../main/codex-hooks';
import { hookEntries } from '../main/hook-installer';
import { hookRows, offUntilAdded } from './hook-rows';

const FWD = { command: 'C:\\Apps\\Terminal-Sessions.exe', args: ['--terminal-sessions-hook', 'C:\\data\\hook-channel'] };
const handler = (command: string, timeout: number) => ({ type: 'command' as const, command, args: [], timeout });

describe('hookRows (consent screen)', () => {
  it('gives every event the installer adds a Status and words, and names the program each runs', () => {
    const rows = hookRows(hookEntries(FWD));

    expect(rows.map((row) => row.event)).toEqual([...INSTALLED_HOOK_EVENTS]);
    expect(rows.every((row) => row.meaning !== '')).toBe(true);
    expect(rows.find((row) => row.event === 'Notification')).toEqual({
      event: 'Notification',
      label: 'Notification (permission_prompt)',
      status: 'needs-approval',
      meaning: 'Needs approval',
      handlers: ['runs C:\\Apps\\Terminal-Sessions.exe, at most 5 s'],
    });
  });

  it('gives every Codex event its own words (#149): its Approvals are answered in Codex, and a stopped turn is no Done', () => {
    const rows = hookRows(codexInstaller(FWD).entries, 'codex');

    expect(rows.map((row) => row.event)).toEqual([...CODEX_HOOK_EVENTS]);
    expect(rows.every((row) => row.meaning !== '')).toBe(true);
    expect(rows.find((row) => row.event === 'PermissionRequest')).toMatchObject({ status: 'needs-approval', meaning: 'Needs approval: answer it in Codex' });
    expect(rows.find((row) => row.event === 'Interrupt')).toMatchObject({ status: 'idle', handlers: ['runs C:\\Apps\\Terminal-Sessions.exe, at most 3 s'] });
  });

  it("shows each group's own handlers, not the first entry's", () => {
    const rows = hookRows({ Stop: [{ hooks: [handler('a', 5)] }, { hooks: [handler('b', 9), handler('c', 1)] }] });

    expect(rows.map((row) => row.handlers)).toEqual([['runs a, at most 5 s'], ['runs b, at most 9 s', 'runs c, at most 1 s']]);
  });

  it('shows an event it has no words for plainly, with an idle dot', () => {
    expect(hookRows({ toString: [{ hooks: [] }] })).toEqual([{ event: 'toString', label: 'toString', status: 'idle', meaning: '', handlers: [] }]);
  });

  it('draws nothing for no entries', () => {
    expect(hookRows({})).toEqual([]);
  });
});

describe('offUntilAdded (consent screen, new events)', () => {
  it('says what stays off until the new events are added', () => {
    expect(offUntilAdded(['SessionStart'])).toBe('replying to a Code session from the Peek stays off');
    expect(offUntilAdded(['PermissionRequest'])).toBe('answering an Approval from the Peek stays off');
    expect(offUntilAdded(['SessionStart', 'PermissionRequest'])).toBe('replying to a Code session and answering an Approval from the Peek stay off');
    expect(offUntilAdded(['Something'])).toBe('what they add stays off');
  });
});
