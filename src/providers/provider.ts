/**
 * The Provider seam (spec #54, ADR 0002): one implementation per LLM tool whose sessions the Peek
 * shows. Claude Code is the first (claude-code.ts), Codex the second (codex.ts, #133); later ones
 * (Grok, Antigravity) implement the same interface and pass the same contract tests
 * (provider-contract.ts). The app holds them all as one Provider set (provider-set.ts, #132).
 */

/** One session as the Session list shows it. Plain data: it crosses IPC to the Peek page. */
export interface SessionSummary {
  /** The Provider's own id for the session (Claude Code: its session id). */
  id: string;
  /** The Provider's name, as the row shows it, e.g. "Claude Code". */
  provider: string;
  /** The Provider's short mark, as the row shows it, one or two letters, e.g. "CC": declared, not derived from the name. */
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
  /**
   * The newest turn was stopped before it ended with a reply (Codex's `turn_aborted`, #133), so it
   * isn't Done: the overlay lets it go idle with no Done card. Claude Code's rows don't tell it yet.
   */
  interrupted: boolean;
  /** The first sentences of the Agent's newest reply, one line of transcript text, or null before its first. */
  preview: string | null;
  /** A short note when the session's data couldn't be read, so the row says so instead of failing. */
  problem: string | null;
  /**
   * Whether the Provider can send this session a reply (Provider.send) once no process holds it.
   * Whether one does is the hooks' to say (OverlayView.released); the Peek needs both (#62).
   */
  canReply: boolean;
  /**
   * Whether the Peek may answer this session's Approvals (#63): only one run in a terminal. Not
   * canReply: a reply forks a session another process holds, an Approval answers the one waiting.
   */
  canAnswer: boolean;
  /**
   * Whether the Claude app can continue this session, so its thread may offer Open Claude (#58):
   * Claude Code's sessions only, never another Provider's (#133).
   */
  claudeApp: boolean;
  /**
   * Whether the Claude desktop app runs this session, so a reply from the Peek is typed into the
   * app's own message box (app-typing.ts, Windows only): the app holds the session, so `send`
   * would fork it. False everywhere the Peek can't type into the app.
   */
  appReply: boolean;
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

/** What the thread view says when the session has gone since the list was drawn. */
export const GONE = 'This session’s file is gone';

/** What a reply or a start hears each time a step of the answer arrives: every step so far. */
export type OnSteps = (items: ThreadItem[]) => void;

/**
 * Where the Peek gets one LLM tool's sessions from. Read-only: it never changes the tool's data
 * itself; a reply is the tool's own run (`send`).
 */
export interface Provider {
  /** The Provider's stable key, never shown, e.g. 'claude-code': what logs name it by. */
  readonly key: string;
  /**
   * True when the tool itself refuses to resume a session another process holds, so a reply needs
   * no Released from the hooks; false when a second writer would fork the session (Claude Code,
   * research 0003). Research 0004: Codex's writer lock.
   */
  readonly guardsResume: boolean;
  /** Every session on this computer, newest activity first. Never rejects: a bad session gets a `problem`. */
  list(): Promise<SessionSummary[]>;
  /**
   * The newest part of session `id`'s thread (one `list` returned). Never rejects: a session that
   * is gone or can't be read gets a `problem`. Bounded, however long the session is.
   */
  thread(id: string): Promise<Thread>;
  /** Calls `onChange` soon after it starts and whenever `list` may answer differently. Returns a stop function. */
  watch(onChange: () => void): () => void;
  /**
   * Sends `text` to session `id` (one `list` returned with `canReply`) as the user's next message,
   * through the tool itself on the user's own account (#62). `onSteps` gets every step of the
   * answer so far each time one arrives. Resolves when the tool is done: null when the reply went
   * through, else a short note why not. Never rejects. One send per session at a time: a second
   * while one runs is refused. Whether another process holds the session is the caller's to check.
   * The tool runs with `marker` (if any) in its environment, for its hooks to pass on. Absent when
   * the Provider can't reply at all: then no row of its is `canReply`.
   */
  send?(id: string, text: string, onSteps: OnSteps, marker?: string): Promise<string | null>;
  /**
   * Starts a new session in the local folder `folder` with `text` as its first message, through the
   * tool itself on the user's own account (#64): one turn, after which it takes replies as any other.
   * `id` is a fresh id in the tool's own form (Claude Code: a random UUID). From the start until the
   * run ends `list` holds the session as Working, before the tool has written anything; after, only
   * if the tool wrote it. Otherwise as `send`: `onSteps`, `marker`, never rejects, null once the
   * turn is done, else a short note why not. Absent when the Provider can't start a session.
   */
  start?(id: string, folder: string, text: string, onSteps: OnSteps, marker?: string): Promise<string | null>;
}
