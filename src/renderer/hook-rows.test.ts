import { describe, expect, it } from 'vitest';
import { HTTP_HOOK_EVENTS } from '../main/hook-adapter';
import { hookEntries } from '../main/hook-installer';
import { hookRows } from './hook-rows';

describe('hookRows (consent screen)', () => {
  it('gives every event the installer adds a Status and words', () => {
    const rows = hookRows(hookEntries(47615));

    expect(rows.map((row) => row.event)).toEqual([...HTTP_HOOK_EVENTS]);
    expect(rows.every((row) => row.meaning !== '')).toBe(true);
    expect(rows.find((row) => row.event === 'Notification')).toEqual({
      event: 'Notification',
      label: 'Notification (permission_prompt)',
      status: 'needs-approval',
      meaning: 'Needs approval',
      handlers: ['http://127.0.0.1:47615/hooks, at most 5 s, with header X-Claude-Bridge-Session'],
    });
  });

  it('names every header a handler sends', () => {
    const rows = hookRows({ Stop: [{ hooks: [{ type: 'http', url: 'http://127.0.0.1:1/hooks', timeout: 5, headers: { A: '1', B: '2' } }] }] });

    expect(rows[0].handlers).toEqual(['http://127.0.0.1:1/hooks, at most 5 s, with headers A, B']);
  });

  it("shows each group's own handlers, not the first entry's", () => {
    const rows = hookRows({
      Stop: [
        { hooks: [{ type: 'http', url: 'http://127.0.0.1:1/hooks', timeout: 5 }] },
        {
          hooks: [
            { type: 'http', url: 'http://127.0.0.1:2/hooks', timeout: 9 },
            { type: 'http', url: 'http://127.0.0.1:3/hooks', timeout: 1 },
          ],
        },
      ],
    });

    expect(rows.map((row) => row.handlers)).toEqual([
      ['http://127.0.0.1:1/hooks, at most 5 s'],
      ['http://127.0.0.1:2/hooks, at most 9 s', 'http://127.0.0.1:3/hooks, at most 1 s'],
    ]);
  });

  it('shows an event it has no words for plainly, with an idle dot', () => {
    expect(hookRows({ toString: [{ hooks: [] }] })).toEqual([{ event: 'toString', label: 'toString', status: 'idle', meaning: '', handlers: [] }]);
  });

  it('draws nothing for no entries', () => {
    expect(hookRows({})).toEqual([]);
  });
});
