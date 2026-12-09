import { describe, expect, it } from 'vitest';
import type { Thread } from '../providers/provider';
import { changeText, followsNewest, threadState } from './thread-state';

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
