import { describe, expect, it } from 'vitest';
import type { Thread } from '../providers/provider';
import { changeText, composerShown, followsNewest, openFoot, sentShown, threadState } from './thread-state';

const thread = (items: Thread['items'], extra: Partial<Thread> = {}): Thread => ({ items, earlier: false, problem: null, ...extra });
const you = (text: string) => ({ kind: 'you' as const, text });
const agent = (text: string) => ({ kind: 'agent' as const, text });
const tool = { kind: 'tool' as const, tool: 'Read', target: 'a.ts', change: null };

describe('threadState', () => {
  it('says it is reading while the thread has not arrived yet', () => {
    expect(threadState(null)).toEqual({ steps: [], note: 'Reading this session…', earlier: false });
  });

  it("shows the session's problem instead of steps", () => {
    expect(threadState(thread([], { problem: 'Couldn’t read this session’s file' }))).toEqual({
      steps: [],
      note: 'Couldn’t read this session’s file',
      earlier: false,
    });
  });

  it('says so when a readable session has nothing to show yet', () => {
    expect(threadState(thread([]))).toEqual({ steps: [], note: 'Nothing in this session yet', earlier: false });
  });

  it('names the speaker once per run of messages: a tool step or the other speaker starts a new run', () => {
    const { steps, note } = threadState(thread([you('a'), agent('b'), agent('c'), tool, agent('d'), you('e'), you('f')]));

    expect(note).toBeNull();
    expect(steps.map((step) => step.named)).toEqual([true, true, false, false, true, true, false]);
    expect(steps[1]).toEqual({ kind: 'agent', text: 'b', named: true });
  });

  it('passes on that older steps were left out', () => {
    expect(threadState(thread([agent('a')], { earlier: true })).earlier).toBe(true);
  });
});

describe('changeText', () => {
  it('reads as lines added and removed, the way a diff counts them', () => {
    expect(changeText({ added: 2, removed: 2 })).toBe('+2 −2');
    expect(changeText({ added: 12, removed: 0 })).toBe('+12');
    expect(changeText({ added: 0, removed: 3 })).toBe('−3');
  });

  it('is empty for a tool that changed nothing, or no file at all', () => {
    expect(changeText({ added: 0, removed: 0 })).toBe('');
    expect(changeText(null)).toBe('');
  });
});

describe('followsNewest', () => {
  it('follows only within a few pixels of the bottom, so a reader who scrolled up is left alone', () => {
    expect(followsNewest(1000, 600, 400)).toBe(true); // At the bottom.
    expect(followsNewest(1000, 576, 400)).toBe(true); // Exactly 24 px up.
    expect(followsNewest(1000, 575, 400)).toBe(false); // 25 px up.
    expect(followsNewest(1000, 0, 400)).toBe(false);
  });

  it('follows a thread that fits without scrolling', () => {
    expect(followsNewest(300, 0, 300)).toBe(true);
  });
});

describe('composerShown (#62)', () => {
  const session = { id: 's', canReply: true, appReply: false };
  const working = { id: 's', state: 'working' as const, items: [], problem: null };

  it('shows the composer for a terminal-run session no process holds', () => {
    expect(composerShown(session, ['x', 's'], null)).toBe(true);
  });

  it('shows Open Claude instead for a session held, unheard of, or not run in a terminal', () => {
    expect(composerShown(session, [], null)).toBe(false);
    expect(composerShown(session, ['x'], null)).toBe(false);
    expect(composerShown({ id: 's', canReply: false, appReply: false }, ['s'], null)).toBe(false);
  });

  it('shows the composer for a session the Claude app runs, held as it always is: the reply is typed into the app', () => {
    expect(composerShown({ id: 's', canReply: false, appReply: true }, [], null)).toBe(true);
  });

  it('keeps the composer while its own reply runs, as that reply holds the session', () => {
    expect(composerShown(session, [], working)).toBe(true);
    expect(composerShown(session, [], { ...working, state: 'done' })).toBe(false);
  });

  it('keeps it after its reply failed, held or not, so the note says why and the reply is there to send again', () => {
    expect(composerShown(session, [], { ...working, state: 'failed', problem: 'No answer in time, so the reply was stopped' })).toBe(true);
    expect(composerShown({ id: 's', canReply: false, appReply: false }, [], { ...working, state: 'failed' })).toBe(true);
  });
});

describe('sentShown (#62)', () => {
  it('is true once the thread read from the file holds the reply sent, as its newest message from the user', () => {
    expect(sentShown(thread([you('old'), agent('a'), you('Run it'), agent('Running')]), 'Run it')).toBe(true);
  });

  it('is false before then: not there yet, an older message, or no thread', () => {
    expect(sentShown(thread([you('Run it'), agent('a'), you('later')]), 'Run it')).toBe(false);
    expect(sentShown(thread([agent('a')]), 'Run it')).toBe(false);
    expect(sentShown(null, 'Run it')).toBe(false);
  });

  it('matches a long reply by the start the thread keeps of it', () => {
    const long = 'x'.repeat(20_000);
    expect(sentShown(thread([you(`${'x'.repeat(9_999)}…`)]), long)).toBe(true);
  });
});

describe('openFoot (#137)', () => {
  const claudeCode = (canReply: boolean) => ({ claudeApp: true, canReply });

  it('asks for the hooks for a terminal-run session while the SessionStart hook is out', () => {
    expect(openFoot(claudeCode(true), false)).toBe('hooks');
  });

  it('says to reply in its terminal for a terminal-run session no process is known to have let go, once the hook is in', () => {
    // Held by a terminal now, or ended before the hooks were on: never the Claude app, which can't continue it.
    expect(openFoot(claudeCode(true), true)).toBe('terminal');
  });

  it('keeps Open Claude for a session the Peek can never reply to, hooks or not', () => {
    // A desktop-app session: only the Claude app can continue it.
    expect(openFoot(claudeCode(false), false)).toBe('claude');
    expect(openFoot(claudeCode(false), true)).toBe('claude');
  });

  it("never offers Open Claude for another Provider's session: it continues in that tool (#133)", () => {
    expect(openFoot({ claudeApp: false, canReply: false }, false)).toBe('elsewhere');
    expect(openFoot({ claudeApp: false, canReply: false }, true)).toBe('elsewhere');
  });
});
