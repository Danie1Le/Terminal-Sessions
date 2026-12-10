/**
 * The Provider contract tests (spec #54 Testing Decisions, #132): what every Provider promises
 * through the Provider interface, whatever tool it reads. Each Provider's own test file calls
 * `providerContract` with a way to make one over fixture data (never the user's own); its own
 * tests then cover what only it does. Codex (#133) passes these as Claude Code does.
 */
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { isSessionId } from '../shared/session-id';
import type { Provider } from './provider';

/**
 * A Provider under test, over fixture data that lists at least one session. Its tool must be a
 * stand-in or none: a send or start the contract expects refused must never reach the real one.
 */
export interface ContractSubject {
  provider: Provider;
  /** Changes the fixture data the way the tool would (a new session, say), so `list` answers differently. */
  change(): void | Promise<void>;
  /**
   * How often its watch looks for changes, in ms, if it polls (Claude Code: 1 s, the default): a
   * watch's stop is checked for longer than that, so a stop that does nothing can't pass.
   */
  pollMs?: number;
}

/** How long a watch may take to tell: Providers poll, and a loaded CI machine is slow. */
const TELL_MS = 15_000;

/** Defines the contract tests for the Provider `make` gives (a fresh one per test) in the current describe. */
export function providerContract(make: () => ContractSubject | Promise<ContractSubject>): void {
  it('has a stable key that names it in logs, and says whether its tool guards a resume', async () => {
    const { provider } = await make();

    expect(provider.key).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*(\+[a-z0-9]+(-[a-z0-9]+)*)*$/);
    expect(typeof provider.guardsResume).toBe('boolean');
  });

  it('lists its sessions newest first, each once, under one name and short mark, with ids a page may send back', async () => {
    const sessions = await (await make()).provider.list();

    expect(sessions.length).toBeGreaterThan(0);
    const activity = sessions.map(({ lastActivity }) => lastActivity);
    expect(activity).toEqual([...activity].sort((a, b) => b - a));
    expect(activity.every(Number.isFinite)).toBe(true);
    expect(new Set(sessions.map(({ id }) => id)).size).toBe(sessions.length);
    for (const session of sessions) {
      expect(isSessionId(session.id), session.id).toBe(true);
      expect(session.provider).not.toBe('');
      expect(session.mark).toMatch(/^\S{1,2}$/);
      expect(typeof session.claudeApp).toBe('boolean');
      expect(typeof session.interrupted).toBe('boolean');
    }
  });

  it('offers no reply on any row when it has no send', async () => {
    const { provider } = await make();
    const sessions = await provider.list();

    if (!provider.send) expect(sessions.filter(({ canReply }) => canReply)).toEqual([]);
  });

  it("answers each listed session's thread, and a note for an id it never listed, without failing", async () => {
    const { provider } = await make();

    for (const { id } of await provider.list()) {
      const thread = await provider.thread(id);
      expect(Array.isArray(thread.items)).toBe(true);
      expect(typeof thread.earlier).toBe('boolean');
    }
    expect(await provider.thread('never-listed-0')).toMatchObject({ items: [], problem: expect.any(String) });
  });

  it('refuses, with a note and before running anything, an empty reply or start, and a reply to an id it never listed', async () => {
    const { provider } = await make();
    await provider.list();
    const note = expect.stringMatching(/\S/);

    if (provider.send) {
      expect(await provider.send('never-listed-0', 'hi', () => {})).toEqual(note);
      for (const { id } of await provider.list()) expect(await provider.send(id, ' \n', () => {})).toEqual(note);
    }
    if (provider.start) expect(await provider.start('never-listed-0', tmpdir(), '  ', () => {})).toEqual(note);
  });

  it(
    'tells soon after a watch starts and when the data changes, else stays quiet, and never tells after its stop',
    async () => {
      const { provider, change, pollMs = 1_000 } = await make();
      const pause = () => new Promise((resolve) => setTimeout(resolve, pollMs * 1.5));
      let calls = 0;
      const stop = provider.watch(() => calls++);
      await expect.poll(() => calls, { timeout: TELL_MS }).toBeGreaterThan(0);
      // A set tells once for each Provider in it (#133): all have told by the next look.
      await pause();
      const told = calls;
      await pause();
      expect(calls).toBe(told);

      await change();
      await expect.poll(() => calls, { timeout: TELL_MS }).toBeGreaterThan(told);

      stop();
      const stopped = calls;
      await change();
      await pause();
      expect(calls).toBe(stopped);
    },
    4 * TELL_MS,
  );
}
