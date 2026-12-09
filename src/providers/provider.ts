/**
 * The Provider seam (spec #54, ADR 0002): one implementation per LLM tool whose sessions the Peek
 * shows. Claude Code is the first (claude-code.ts); later Providers (Codex, Grok, Antigravity)
 * implement the same interface and pass the same contract tests. Later tickets add sending a reply,
 * answering an Approval, starting a session and per-session capabilities.
 */

/** One session as the Session list shows it. Plain data: it crosses IPC to the Peek page. */
export interface SessionSummary {
  /** The Provider's own id for the session (Claude Code: its session id). */
  id: string;
  /** The Provider's name, as the row shows it, e.g. "Claude Code". */
  provider: string;
  /** The Provider's short mark, as the row shows it, e.g. "CC" (Provider.mark). */
  mark: string;
  /** What the user calls it. Transcript text: always drawn as text, never markup. */
  title: string;
  /** The project folder's name, or null when the session doesn't say. */
  project: string | null;
  /** When anything last happened in the session, in ms since the epoch. */
  lastActivity: number;
  /**
   * Whether the session's newest turn has no reply ending it yet: the Agent is Working, or waits on
   * an Approval. The Status for sessions no hook reports (#60); the overlay decides how long it lasts.
   * Null when the file can't say: its newest line is bigger than the end the reader takes, so the
   * newest turn is out of sight. The overlay then keeps the Status it last had.
   */
  replying: boolean | null;
  /** The first sentences of the Agent's newest reply, one line of transcript text, or null before its first. */
  preview: string | null;
  /** A short note when the session's data couldn't be read, so the row says so instead of failing. */
  problem: string | null;
}

/** How many lines a file edit added and removed, as a diff counts them. */
export interface LineChange {
  added: number;
  removed: number;
}

/**
 * One step of a session's thread, as the thread view draws it (#58). Plain data: it crosses IPC to
 * the Peek page. Every string is transcript text: always drawn as text, never markup.
 */
export type ThreadItem =
  /** A message the user sent. */
  | { kind: 'you'; text: string }
  /** A reply from the Agent. */
  | { kind: 'agent'; text: string }
  /**
   * A tool the Agent used, as one line: the tool's name, what it acted on (a file, a command, a
   * pattern; '' when nothing says), and for an edit how many lines it added and removed.
   */
  | { kind: 'tool'; tool: string; target: string; change: LineChange | null };

/** A session's thread: its newest steps, oldest first. */
export interface Thread {
  items: ThreadItem[];
  /** True when older steps were left out to keep a long thread small; the Agent's own app has them all. */
  earlier: boolean;
  /** A short note when the session's data couldn't be read, so the view says so instead of failing. */
  problem: string | null;
}

/** Where the Peek gets one LLM tool's sessions from. Read-only: it never changes the tool's data. */
export interface Provider {
  /** What the user calls the tool, e.g. "Claude Code". */
  readonly name: string;
  /** Its short mark for each row, one or two letters, e.g. "CC": declared, not derived from the name. */
  readonly mark: string;
  /** Every session on this computer, newest activity first. Never rejects: a bad session gets a `problem`. */
  list(): Promise<SessionSummary[]>;
  /**
   * The newest part of session `id`'s thread (one `list` returned). Never rejects: a session that
   * is gone or can't be read gets a `problem`. Bounded, however long the session is.
   */
  thread(id: string): Promise<Thread>;
  /** Calls `onChange` soon after it starts and whenever `list` may answer differently. Returns a stop function. */
  watch(onChange: () => void): () => void;
}
