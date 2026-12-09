import type { SessionSummary, ThreadItem } from '../providers/provider';
import type { ReplyUpdate, Started } from '../shared/ipc';
import type { createReplyHolds } from './reply-holds';

/** What a start says when its claude ended and left no session to show. */
export const NOTHING_STARTED = 'Claude Code started no session';

/** The app's own claude for a session: told each step as it streams and the marker its hooks pass on, it resolves with null or why it failed. */
export type ClaudeRun = (onSteps: (items: ThreadItem[]) => void, marker: string) => Promise<string | null>;

export interface PeekRunsDeps {
  /** Which sessions a run of ours holds, and whether another process opened one meanwhile. */
  holds: ReturnType<typeof createReplyHolds>;
  /** Tells the page how a run goes. */
  update(update: ReplyUpdate): void;
  /** Reads the Session list again and draws it, answering with it (lists answer in the order asked). */
  relist(): Promise<SessionSummary[]>;
  /** A run's claude has exited: the overlay's replyEnded, with whether another process still holds the session. */
  ended(id: string, held: boolean): void;
}

/**
 * The runs of the app's own claude from the Peek (#62 replies, #64 starts): each with a fresh
 * marker for its hooks, the page told each step and how it ended, and the overlay told once its
 * claude has exited, but only for a run that ran: a start refused before claude ran (no claude, the
 * folder gone) leaves the overlay no trace (#64 ruling).
 */
export function createPeekRuns({ holds, update, relist, ended }: PeekRunsDeps) {
  /**
   * Runs `go` for session `id`. `start`: a new session's run, whose list is read again before its
   * end is told, so the page finds a start that kept nothing already gone; `ran` says whether its
   * claude ran at all.
   */
  async function run(id: string, go: ClaudeRun, start?: { ran: Promise<boolean> }): Promise<string | null> {
    const marker = holds.start(id);
    update({ id, state: 'working', items: [], problem: null });
    let steps: ThreadItem[] = [];
    const problem = await go((items) => update({ id, state: 'working', items: (steps = items), problem: null }), marker);
    const held = holds.end(id);
    if (start) await relist();
    update({ id, state: problem === null ? 'done' : 'failed', items: steps, problem });
    // Its claude has exited, however it ended (done, killed, crashed, timed out): the app owned it,
    // so its Working goes, and unless another process opened the session meanwhile nothing holds it.
    if (!start || (await start.ran)) ended(id, held);
    return problem;
  }

  return {
    /** A reply to session `id` (#62). */
    reply: (id: string, go: ClaudeRun) => run(id, go),
    /**
     * A new session `id` (#64): answers its id once the list holds it, else why there is none. The
     * Provider lists a start from the moment its claude runs and refuses before that, so a session
     * not in the first list read after it was asked for never ran (or ended at once, keeping
     * nothing): the overlay hears nothing of it.
     */
    async start(id: string, go: ClaudeRun): Promise<Started> {
      let listed: (shown: boolean) => void = () => {};
      const ran = new Promise<boolean>((resolve) => (listed = resolve));
      const end = run(id, go, { ran });
      const shown = (await relist()).some((session) => session.id === id);
      listed(shown);
      return shown ? { id, problem: null } : { id: null, problem: (await end) ?? NOTHING_STARTED };
    },
  };
}
