import type { LineChange, SessionSummary, Thread, ThreadItem } from '../providers/provider';
import type { ReplyUpdate } from '../shared/ipc';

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

/** How near the bottom (px) a reader counts as at the newest step. */
const FOLLOW_PX = 24;

/**
 * Whether a scroll area is at its newest step, the only place an open thread follows live updates
 * (#58 ruling: text never moves under a reader who has scrolled up). A thread that fits is always there.
 */
export const followsNewest = (scrollHeight: number, scrollTop: number, clientHeight: number) => scrollHeight - scrollTop - clientHeight <= FOLLOW_PX;

/**
 * Whether the thread shows the composer rather than Open Claude (#62 ruling): for a session a
 * reply can go to now (canSendNow), and while its own reply from here runs, which holds the
 * session itself.
 */
export function composerShown(session: Pick<SessionSummary, 'id' | 'canReply' | 'appReply'>, released: readonly string[], reply: ReplyUpdate | null): boolean {
  return reply?.state === 'working' || reply?.state === 'failed' || canSendNow(session, released);
}

/**
 * Whether a reply can go to `session` now (#62): one the Claude app runs is typed into the app
 * (appReply), which holds it; any other only once no process holds it (`released`).
 */
export function canSendNow(session: Pick<SessionSummary, 'id' | 'canReply' | 'appReply'>, released: readonly string[]): boolean {
  return session.appReply || (session.canReply && released.includes(session.id));
}

/**
 * The foot the thread shows in place of the composer (#137): Open Claude only for a session the
 * Peek can never reply to (run in the desktop app), which only the Claude app continues. A session
 * run in a terminal is never sent there: the Claude app can't tell whether a terminal holds it.
 * With our SessionStart hook out no session is ever released (#62), so its foot asks for the hooks
 * (`hooks`); with it in, the session is held, or ended before the hooks were on, so it says
 * replying from here works once it closes in a terminal (`terminal`). Another Provider's session
 * (Codex, #133) continues in its own tool, with no link (`elsewhere`).
 */
export function openFoot(session: Pick<SessionSummary, 'claudeApp' | 'canReply'>, startHooked: boolean): 'claude' | 'hooks' | 'terminal' | 'elsewhere' {
  if (!session.claudeApp) return 'elsewhere';
  if (!session.canReply) return 'claude';
  return startHooked ? 'terminal' : 'hooks';
}

/**
 * Whether the thread read from the session's file already holds the reply `sent` from here, as its
 * newest message from the user (#62): from then on the file shows the answer, so the steps streamed
 * meanwhile go. A long reply is matched by the start the thread keeps of it.
 */
export function sentShown(thread: Thread | null, sent: string): boolean {
  const newest = thread?.items.findLast((item) => item.kind === 'you');
  if (newest?.kind !== 'you') return false;
  return newest.text === sent || (newest.text.endsWith('…') && sent.startsWith(newest.text.slice(0, -1)));
}
