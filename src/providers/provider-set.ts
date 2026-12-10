/**
 * The Provider set (#132, research 0004): every Provider the app reads, as one Provider, so main
 * reads the same with one or many. Lists merge, newest first; each session's thread and reply go to
 * the Provider that listed it (its owner), and a start to the first Provider that can start one.
 * Ids stay each Provider's own, with no prefix: every id format in sight is unique on its own
 * (research 0004, "an owner map, not a prefix").
 */
import { GONE, type OnSteps, type Provider, type SessionSummary, type Thread } from './provider';

/** What a reply says when its session's Provider can't send one at all. */
const NO_REPLIES = 'This session can’t take replies from here';
/** What a start says when no Provider in the set can start a session. */
const NO_STARTS = 'No session can be started from here';

/** Several Providers as one. */
export interface ProviderSet extends Provider {
  send(id: string, text: string, onSteps: OnSteps, marker?: string): Promise<string | null>;
  start(id: string, folder: string, text: string, onSteps: OnSteps, marker?: string): Promise<string | null>;
  /**
   * Whether a reply to session `id` must wait (#62): until the hooks say Released (`released`),
   * unless the Provider that owns it guards a resume itself (research 0004), so another process
   * holding the session can't make the reply fork it.
   */
  held(id: string, released: readonly string[]): boolean;
}

/** The set of `providers`, in order: where two list the same id, the first keeps it. Problems go to `log`. */
export function createProviderSet(providers: Provider[], { log = console.warn }: { log?: (message: string) => void } = {}): ProviderSet {
  /** Each listed session's owner, by id, from the newest list. */
  let owners = new Map<string, Provider>();
  /** The sessions being started, by id: owned before any list holds them. */
  const starting = new Map<string, Provider>();
  /** Ids already logged as listed twice, so each is said once, not on every list. */
  const loggedTwice = new Set<string>();
  /** The Provider session `id` belongs to: the one that listed it last, or is starting it. */
  const ownerOf = (id: string) => owners.get(id) ?? starting.get(id);

  async function readAll(): Promise<SessionSummary[]> {
    const lists = await Promise.all(
      providers.map((provider) =>
        provider.list().catch((error: unknown) => {
          log(`The ${provider.key} sessions couldn’t be listed: ${String(error)}`);
          return [];
        }),
      ),
    );
    const listed = new Map<string, Provider>();
    const sessions: SessionSummary[] = [];
    lists.forEach((rows, i) => {
      for (const session of rows) {
        const owner = listed.get(session.id);
        if (owner === undefined) {
          listed.set(session.id, providers[i]);
          sessions.push(session);
        } else if (!loggedTwice.has(session.id)) {
          loggedTwice.add(session.id);
          log(`Session ${session.id} is listed by ${owner.key} and ${providers[i].key}: only ${owner.key}'s is shown`);
        }
      }
    });
    owners = listed;
    return sessions.sort((a, b) => b.lastActivity - a.lastActivity);
  }
  /** One list at a time, so lists answer in the order asked, as each Provider's do. */
  let listing: Promise<SessionSummary[]> = Promise.resolve([]);

  return {
    key: providers.map(({ key }) => key).join('+'),
    guardsResume: providers.every(({ guardsResume }) => guardsResume),
    held: (id, released) => !ownerOf(id)?.guardsResume && !released.includes(id),
    list: () => (listing = listing.then(readAll, readAll)),
    thread: (id): Promise<Thread> => ownerOf(id)?.thread(id) ?? Promise.resolve({ items: [], earlier: false, problem: GONE }),
    watch(onChange) {
      const stops = providers.map((provider) => provider.watch(onChange));
      return () => stops.forEach((stop) => stop());
    },
    async send(id, text, onSteps, marker) {
      const owner = ownerOf(id);
      if (owner === undefined) return GONE;
      return owner.send ? owner.send(id, text, onSteps, marker) : NO_REPLIES;
    },
    async start(id, folder, text, onSteps, marker) {
      const starter = providers.find((provider) => provider.start);
      if (!starter?.start) return NO_STARTS;
      starting.set(id, starter);
      try {
        return await starter.start(id, folder, text, onSteps, marker);
      } finally {
        starting.delete(id);
      }
    },
  };
}
