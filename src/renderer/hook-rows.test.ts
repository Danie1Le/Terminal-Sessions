import { describe, expect, it } from 'vitest';
import { INSTALLED_HOOK_EVENTS } from '../main/hook-adapter';
import { hookEntries } from '../main/hook-installer';
import { hookRows } from './hook-rows';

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
