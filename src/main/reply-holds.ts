import { randomBytes } from 'node:crypto';
import type { OverlayEvent } from '../overlay/overlay';

/**
 * The hooks heard for each session a reply from the Peek runs for (#62), to tell, once the app's own
 * `claude` has exited, whether another process opened the session meanwhile and still holds it.
 * Each send's claude runs with a fresh marker its hooks pass on (REPLY_MARKER_ENV), so its own
 * hooks are told from another process's by that, not by their order: every unmarked SessionStart
 * is another process opening the session, and keeps it held until that process's SessionEnd.
 */
export function createReplyHolds() {
  /** Per running reply: its send's marker, and how many other processes opened its session and haven't ended. */
  const runs = new Map<string, { marker: string; others: number }>();

  return {
    /** A reply to `id` starts: the marker to run its claude with. */
    start(id: string): string {
      const marker = randomBytes(8).toString('hex');
      runs.set(id, { marker, others: 0 });
      return marker;
    },
    /** Whether a reply to `id` runs now. */
    running: (id: string) => runs.has(id),
    /**
     * Notes a hook event, if it opens or ends a session a reply runs for: whether to pass it on.
     * Not one marked by any reply but a running one: a finished reply's hook, too late to count.
     */
    heard(event: OverlayEvent): boolean {
      const run = 'id' in event ? runs.get(event.id) : undefined;
      if ('marker' in event && event.marker !== undefined) return run?.marker === event.marker;
      if (!run) return true;
      if (event.type === 'status' && event.opened) run.others++;
      // An end whose start came before the reply can't be: the reply runs only on a released session.
      if (event.type === 'codeSessionEnded') run.others = Math.max(0, run.others - 1);
      return true;
    },
    /** The reply to `id` ended: whether another process still holds the session. */
    end(id: string): boolean {
      const run = runs.get(id);
      runs.delete(id);
      return (run?.others ?? 0) > 0;
    },
  };
}
