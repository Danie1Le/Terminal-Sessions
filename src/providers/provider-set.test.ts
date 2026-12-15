import { describe, expect, it, vi } from 'vitest';
import type { Provider, SessionSummary, Thread } from './provider';
import { createProviderSet } from './provider-set';

// The Provider set (#132, research 0004): several Providers as one, tested through the Provider
// interface with fake Providers standing in for Claude Code and a second one.

/** A row of Provider `key`'s, active at `lastActivity`. */
function row(key: string, id: string, lastActivity: number): SessionSummary {
  return { id, provider: key, mark: key.slice(0, 2).toUpperCase(), title: id, project: null, lastActivity, replying: false, interrupted: false, preview: null, problem: null, canReply: true, canAnswer: false, claudeApp: false, appReply: false };
}

/** A fake Provider `key` listing `rows`, whose thread names it, so a test sees which one answered. */
function fake(key: string, rows: SessionSummary[], extra: Partial<Provider> = {}): Provider {
  return {
    key,
    guardsResume: false,
    list: async () => rows,
    thread: async (id): Promise<Thread> => ({ items: [{ kind: 'agent', text: `${key} ${id}` }], earlier: false, problem: null }),
    watch: () => () => {},
    send: vi.fn(async () => `${key} sent`),
    ...extra,
  };
}

describe('Provider set: list', () => {
  it("merges the Providers' lists, newest first", async () => {
    const set = createProviderSet([fake('claude-code', [row('claude-code', 'a', 30), row('claude-code', 'c', 10)]), fake('codex', [row('codex', 'b', 20)])]);

    expect((await set.list()).map(({ id }) => id)).toEqual(['a', 'b', 'c']);
  });

  it("keeps the others' rows when one Provider fails, says which in the log, and lists its rows again once it answers", async () => {
    const log = vi.fn();
    let failing = true;
    const codex = fake('codex', [row('codex', 'b', 20)], {
      list: async () => {
        if (failing) throw new Error('disk gone');
        return [row('codex', 'b', 20)];
      },
    });
    const set = createProviderSet([fake('claude-code', [row('claude-code', 'a', 30)]), codex], { log });

    expect((await set.list()).map(({ id }) => id)).toEqual(['a']);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('codex'));
    // Its sessions are gone with its rows: nothing routes to them.
    expect((await set.thread('b')).problem).toBe('This session’s file is gone');

    failing = false;
    expect((await set.list()).map(({ id }) => id)).toEqual(['a', 'b']);
    expect((await set.thread('b')).items).toEqual([{ kind: 'agent', text: 'codex b' }]);
  });

  it('lists nothing with no Providers', async () => {
    expect(await createProviderSet([]).list()).toEqual([]);
  });
});

describe('Provider set: one Provider per session', () => {
  it('routes a thread to the Provider that listed the session', async () => {
    const set = createProviderSet([fake('claude-code', [row('claude-code', 'a', 30)]), fake('codex', [row('codex', 'b', 20)])]);
    await set.list();

    expect((await set.thread('a')).items).toEqual([{ kind: 'agent', text: 'claude-code a' }]);
    expect((await set.thread('b')).items).toEqual([{ kind: 'agent', text: 'codex b' }]);
  });

  it('keeps an id two Providers list for the first only, and logs it once', async () => {
    const log = vi.fn();
    const claudeCode = fake('claude-code', [row('claude-code', 'same', 10)]);
    const codex = fake('codex', [row('codex', 'same', 30), row('codex', 'b', 20)]);
    const set = createProviderSet([claudeCode, codex], { log });

    expect((await set.list()).map(({ id, provider }) => `${provider} ${id}`)).toEqual(['codex b', 'claude-code same']);
    await set.list();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/same.*claude-code.*codex|same.*codex.*claude-code/));
    expect((await set.thread('same')).items).toEqual([{ kind: 'agent', text: 'claude-code same' }]);

    await set.send('same', 'hi', () => {});
    expect(claudeCode.send).toHaveBeenCalledTimes(1);
    expect(codex.send).not.toHaveBeenCalled();
  });

  it('keeps both rows of an id one Provider lists twice, as that Provider drew them, and logs nothing', async () => {
    const log = vi.fn();
    // Claude Code lists by file: one session id in two project folders is two rows.
    const set = createProviderSet([fake('claude-code', [row('claude-code', 'same', 30), row('claude-code', 'same', 10)])], { log });

    expect((await set.list()).map(({ lastActivity }) => lastActivity)).toEqual([30, 10]);
    expect(log).not.toHaveBeenCalled();
  });

  it("gives an id no Provider listed the gone note: never another Provider's session", async () => {
    const claudeCode = fake('claude-code', [row('claude-code', 'a', 30)]);
    const set = createProviderSet([claudeCode]);

    // Before any list, nothing is owned.
    expect(await set.thread('a')).toEqual({ items: [], earlier: false, problem: 'This session’s file is gone' });
    await set.list();
    expect(await set.thread('nope')).toEqual({ items: [], earlier: false, problem: 'This session’s file is gone' });
    expect(await set.send('nope', 'hi', () => {})).toBe('This session’s file is gone');
    expect(claudeCode.send).not.toHaveBeenCalled();
  });

  it('names the Provider that listed a session by its key, for the hooks to check theirs against (#149)', async () => {
    const set = createProviderSet([fake('claude-code', [row('claude-code', 'a', 30)]), fake('codex', [row('codex', 'b', 20), row('codex', 'a', 10)])], { log: () => {} });
    expect(set.providerOf('a')).toBeUndefined(); // Before any list.

    await set.list();

    expect([set.providerOf('a'), set.providerOf('b'), set.providerOf('nope')]).toEqual(['claude-code', 'codex', undefined]);
  });

  it('forgets a session once its Provider stops listing it', async () => {
    let rows = [row('claude-code', 'a', 30)];
    const set = createProviderSet([fake('claude-code', [], { list: async () => rows })]);
    await set.list();
    rows = [];
    await set.list();

    expect((await set.thread('a')).problem).toBe('This session’s file is gone');
  });
});

describe('Provider set: send', () => {
  it("passes its Provider's send everything and answers with its answer", async () => {
    const codex = fake('codex', [row('codex', 'b', 20)]);
    const set = createProviderSet([fake('claude-code', []), codex]);
    await set.list();
    const onSteps = () => {};

    expect(await set.send('b', 'hi', onSteps, 'marker')).toBe('codex sent');
    expect(codex.send).toHaveBeenCalledWith('b', 'hi', onSteps, 'marker');
  });

  it("says the session takes no replies from here when its Provider can't send", async () => {
    const set = createProviderSet([fake('codex', [row('codex', 'b', 20)], { send: undefined })]);
    await set.list();

    expect(await set.send('b', 'hi', () => {})).toBe('This session can’t take replies from here');
  });
});

describe('Provider set: start', () => {
  it('goes to the first Provider that can start one, past any that cannot', async () => {
    const start = vi.fn(async () => null);
    const later = vi.fn(async () => 'later started');
    const set = createProviderSet([fake('read-only', [], { send: undefined }), fake('second', [], { start }), fake('third', [], { start: later })]);
    const onSteps = () => {};

    expect(await set.start('new', 'C:\\work', 'hi', onSteps, 'marker')).toBeNull();
    expect(start).toHaveBeenCalledWith('new', 'C:\\work', 'hi', onSteps, 'marker');
    expect(later).not.toHaveBeenCalled();
  });

  it('routes the thread of a session it is starting to its Provider, before any list holds it', async () => {
    let finish: (problem: string | null) => void = () => {};
    const second = fake('second', [], { start: () => new Promise((resolve) => (finish = resolve)) });
    const set = createProviderSet([fake('first', []), second]);

    const started = set.start('new', 'C:\\work', 'hi', () => {});
    expect((await set.thread('new')).items).toEqual([{ kind: 'agent', text: 'second new' }]);

    finish(null);
    await started;
    // Its list holds it from now on, or nothing does.
    expect((await set.thread('new')).problem).toBe('This session’s file is gone');
  });

  it('says no session can be started when no Provider can start one', async () => {
    const set = createProviderSet([fake('read-only', [])]);

    expect(await set.start('new', 'C:\\work', 'hi', () => {})).toBe('No session can be started from here');
  });
});

describe('Provider set: watch', () => {
  it("tells on any Provider's change, and its stop stops every Provider's watch", () => {
    const tellers: (() => void)[] = [];
    const stops = [vi.fn(), vi.fn()];
    const watching = (stop: () => void) => (onChange: () => void) => {
      tellers.push(onChange);
      return stop;
    };
    const set = createProviderSet([fake('claude-code', [], { watch: watching(stops[0]) }), fake('codex', [], { watch: watching(stops[1]) })]);
    const onChange = vi.fn();

    const stop = set.watch(onChange);
    tellers[1]();
    tellers[0]();
    expect(onChange).toHaveBeenCalledTimes(2);

    stop();
    expect(stops[0]).toHaveBeenCalledTimes(1);
    expect(stops[1]).toHaveBeenCalledTimes(1);
  });
});

describe('Provider set: held (#62 Released check)', () => {
  it("holds a reply until the hooks say Released, unless the session's Provider guards a resume itself", async () => {
    const set = createProviderSet([fake('claude-code', [row('claude-code', 'a', 30)]), fake('codex', [row('codex', 'b', 20)], { guardsResume: true })]);
    await set.list();

    expect(set.held('a', [])).toBe(true);
    expect(set.held('a', ['a'])).toBe(false);
    expect(set.held('b', [])).toBe(false);
    // A session no Provider listed: only Released lets it through, as before the set.
    expect(set.held('nope', [])).toBe(true);
    expect(set.held('nope', ['nope'])).toBe(false);
  });
});

describe('Provider set: as a Provider', () => {
  it('has a key, and guards a resume only when every Provider in it does', () => {
    expect(createProviderSet([fake('claude-code', []), fake('codex', [])]).key).toBe('claude-code+codex');
    expect(createProviderSet([fake('claude-code', []), fake('codex', [], { guardsResume: true })]).guardsResume).toBe(false);
    expect(createProviderSet([fake('codex', [], { guardsResume: true })]).guardsResume).toBe(true);
  });
});
