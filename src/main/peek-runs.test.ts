import { describe, expect, it, vi } from 'vitest';
import type { SessionSummary } from '../providers/provider';
import type { ReplyUpdate } from '../shared/ipc';
import { createPeekRuns, NOTHING_STARTED } from './peek-runs';
import { createReplyHolds } from './reply-holds';

const ID = '6a4f0c2e-1b3d-4e5f-8a9b-0c1d2e3f4a5b';
const row = { id: ID } as SessionSummary;

/** The runs over a list that answers `lists` in turn (the last one again after), recording the page's updates and the overlay's ends. */
function runsOver(...lists: SessionSummary[][]) {
  const updates: ReplyUpdate[] = [];
  const ended = vi.fn();
  let read = 0;
  const runs = createPeekRuns({
    holds: createReplyHolds(),
    update: (update) => updates.push(update),
    relist: async () => lists[Math.min(read++, lists.length - 1)],
    ended,
  });
  return { runs, updates, ended };
}

describe('Runs from the Peek (#62, #64)', () => {
  it('a reply streams, ends, and tells the overlay its claude exited', async () => {
    const { runs, updates, ended } = runsOver([row]);

    const problem = await runs.reply(ID, async (onSteps, marker) => {
      expect(marker).toMatch(/^[0-9a-f]{16}$/);
      onSteps([{ kind: 'text', role: 'assistant', text: 'Hi' } as never]);
      return null;
    });

    expect(problem).toBeNull();
    expect(updates.map(({ state }) => state)).toEqual(['working', 'working', 'done']);
    expect(ended).toHaveBeenCalledWith(ID, false);
  });

  it('a start that ran answers its id, and the overlay hears its end even when it failed', async () => {
    const { runs, updates, ended } = runsOver([row], []);
    let finish: (problem: string | null) => void = () => {};

    const started = await runs.start(ID, () => new Promise((resolve) => (finish = resolve)));
    expect(started).toEqual({ id: ID, problem: null });
    finish('Claude Code isn’t signed in. Run claude in a terminal to sign in.');
    await vi.waitFor(() => expect(ended).toHaveBeenCalledWith(ID, false));
    expect(updates.at(-1)).toMatchObject({ state: 'failed', problem: 'Claude Code isn’t signed in. Run claude in a terminal to sign in.' });
  });

  it('a start refused before its claude ran answers why, and leaves the overlay no replyEnded (#64 ruling)', async () => {
    const { runs, ended } = runsOver([]);

    expect(await runs.start(ID, async () => 'Claude Code isn’t installed here: no claude program found')).toEqual({
      id: null,
      problem: 'Claude Code isn’t installed here: no claude program found',
    });
    await Promise.resolve();
    expect(ended).not.toHaveBeenCalled();
  });

  it('a start that ended with no problem yet no session says so', async () => {
    const { runs } = runsOver([]);

    expect(await runs.start(ID, async () => null)).toEqual({ id: null, problem: NOTHING_STARTED });
  });
});
