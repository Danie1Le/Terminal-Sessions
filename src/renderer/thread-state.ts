import type { LineChange, Thread, ThreadItem } from '../providers/provider';

/** A thread step as the view draws it; `named` when its speaker's name goes above it. */
export type Step = ThreadItem & { named: boolean };

/**
 * What the thread view draws for `thread` (#58): its steps, the note shown instead of them (still
 * reading, the session's problem, or nothing in it yet), and whether to say older steps were left
 * out. Null is a thread still being read. A speaker is named once per run of their messages, as in
 * a chat; a tool step ends the run.
 */
export function threadState(thread: Thread | null): { steps: Step[]; note: string | null; earlier: boolean } {
  if (thread === null) return { steps: [], note: 'Reading this session…', earlier: false };
  if (thread.problem !== null) return { steps: [], note: thread.problem, earlier: false };
  if (thread.items.length === 0) return { steps: [], note: 'Nothing in this session yet', earlier: false };
  const steps = thread.items.map((item, i) => ({ ...item, named: item.kind !== 'tool' && thread.items[i - 1]?.kind !== item.kind }));
  return { steps, note: null, earlier: thread.earlier };
}

/** A file edit's size as a diff counts it, "+2 −2"; empty when nothing changed or no file was edited. */
export function changeText(change: LineChange | null): string {
  if (change === null) return '';
  return [change.added > 0 && `+${change.added}`, change.removed > 0 && `−${change.removed}`].filter(Boolean).join(' ');
}
