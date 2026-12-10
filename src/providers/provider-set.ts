/**
 * The Provider set (#132, research 0004): every Provider the app reads, as one Provider, so main
 * reads the same with one or many. Lists merge, newest first; each session's thread and reply go to
 * the Provider that listed it, and a start to the first Provider that can start one.
 * Ids stay each Provider's own, with no prefix: every id format in sight is unique on its own
 * (research 0004, "an owner map, not a prefix"; here `listedBy`, as the Glossary keeps "owner" for the Host).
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
   * unless the Provider it belongs to guards a resume itself (research 0004), so another process
   * holding the session can't make the reply fork it.
   */
  held(id: string, released: readonly string[]): boolean;
  /** The key of the Provider session `id` belongs to (it listed it last, or is starting it), if any: whose hooks may speak for it (#149). */
  providerOf(id: string): string | undefined;
}

/** The set of `providers`, in order: where two list the same id, the first keeps it. Problems go to `log`. */
export function createProviderSet(providers: Provider[], { log = console.warn }: { log?: (message: string) => void } = {}): ProviderSet {
  /** The Provider each listed session belongs to, by id, from the newest list. */
  let listedBy = new Map<string, Provider>();
  /** The sessions being started, by id: owned before any list holds them. */
  const starting = new Map<string, Provider>();
  /** Ids already logged as listed twice, so each is said once, not on every list. */
  const loggedTwice = new Set<string>();
  /** The Provider session `id` belongs to: the one that listed it last, or is starting it. */
  const ownerOf = (id: string) => listedBy.get(id) ?? starting.get(id);
  /** Where a start goes: the first Provider that can start a session. */
  const starter = providers.find((provider) => provider.start);

  async function readAll(): Promise<SessionSummary[]> {
    const lists = await Promise.all(
      providers.map((provider) =>
        provider.list().catch((error: unknown) => {
          log(`The ${provider.key} sessions couldn’t be listed: ${String(error)}`);
          return [];
        }),
      ),
    );
    listedBy = new Map();
    const sessions = lists.flatMap((rows, i) =>
      rows.filter(({ id }) => {
        const first = listedBy.get(id);
        // One Provider's own repeat (Claude Code lists by file) is its own affair: kept, as it drew it.
        if (first === undefined || first === providers[i]) {
          listedBy.set(id, providers[i]);
          return true;
        }
        if (!loggedTwice.has(id)) log(`Session ${id} is listed by ${first.key} and ${providers[i].key}: only ${first.key}'s is shown`);
        loggedTwice.add(id);
        return false;
      }),
    );
    return sessions.sort((a, b) => b.lastActivity - a.lastActivity);
  }
  /** One list at a time, so lists answer in the order asked, as each Provider's do. */
  let listing: Promise<SessionSummary[]> = Promise.resolve([]);

  return {
    key: providers.map(({ key }) => key).join('+'),
    guardsResume: providers.every(({ guardsResume }) => guardsResume),
    providerOf: (id) => ownerOf(id)?.key,
    held: (id, released) => !ownerOf(id)?.guardsResume && !released.includes(id),
    list: () => (listing = listing.then(readAll, readAll)),
    thread: (id): Promise<Thread> => ownerOf(id)?.thread(id) ?? Promise.resolve({ items: [], earlier: false, problem: GONE }),
    watch(onChange) {
      const stops = providers.map((provider) => provider.watch(onChange));
      return () => stops.forEach((stop) => stop());
    },
    async send(id, text, onSteps, marker) {
      const provider = ownerOf(id);
      if (provider === undefined) return GONE;
      return provider.send ? provider.send(id, text, onSteps, marker) : NO_REPLIES;
    },
    async start(id, folder, text, onSteps, marker) {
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
