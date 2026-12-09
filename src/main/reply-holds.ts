import type { OverlayEvent } from '../overlay/overlay';

/**
 * The hooks heard for each session a reply from the Peek runs for (#62), to tell, once the app's own
 * `claude` has exited, whether another process opened the session meanwhile and still holds it.
 * The reply's claude sends at most one SessionStart, and a SessionEnd only if it ended cleanly
 * (killed or crashed, it sends none); every other start and end is another process's.
 */
export function createReplyHolds() {
  /** Per running reply: the SessionStarts and SessionEnds heard since it started. */
  const runs = new Map<string, { starts: number; ends: number }>();

  return {
    /** A reply to `id` starts. */
    start(id: string) {
      runs.set(id, { starts: 0, ends: 0 });
    },
    /** Whether a reply to `id` runs now. */
    running: (id: string) => runs.has(id),
    /** Notes a hook event, if it opens or ends a session a reply runs for. */
    heard(event: OverlayEvent) {
      const run = 'id' in event ? runs.get(event.id) : undefined;
      if (!run) return;
      if (event.type === 'status' && event.opened) run.starts++;
      if (event.type === 'codeSessionEnded') run.ends++;
    },
    /**
     * The reply to `id` ended, `clean`ly (its claude finished the reply) or not: whether another
     * process still holds the session. Its own start, and its own end only if clean, are taken off.
     */
    end(id: string, clean: boolean): boolean {
      const run = runs.get(id) ?? { starts: 0, ends: 0 };
      runs.delete(id);
      const ownStart = Math.min(run.starts, 1);
      const ownEnd = clean ? Math.min(run.ends, ownStart) : 0;
      return run.starts - ownStart - (run.ends - ownEnd) > 0;
    },
  };
}
