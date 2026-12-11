import type { Edge } from '../main/placement';
import type { OverlayView } from '../overlay/overlay';
import type { SessionSummary, Thread, ThreadItem } from '../providers/provider';
import type { Approval, ApprovalChoice } from './approval';
import type { Theme } from './themes';

/**
 * Calls the listener with the Theme the page's window was made in, at once, then with each Theme
 * the user picks after (#59): what every themed page's bridge offers as `onTheme`.
 */
export type OnTheme = (listener: (theme: Theme) => void) => void;

/** A rectangle in CSS pixels, relative to the page's window. */
export interface PageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** IPC channels between the main process and the overlay's pages. */
export const IPC = {
  /** main -> Indicator and Peek pages: the latest OverlayView to draw. */
  view: 'overlay:view',
  /** main -> Indicator page: which screen edge ('left' | 'right') to draw the Indicator against (#18). */
  edge: 'overlay:edge',
  /**
   * Indicator page -> main: where the Indicator's hit area is (a PageRect), whenever its layout
   * changes. The main process hit-tests the cursor against it (main/pointer-regions.ts).
   */
  indicatorRect: 'overlay:indicator-rect',
  /** Indicator page -> main: the user clicked the Done card, which opens its session in the Peek (#60). */
  cardClicked: 'overlay:card-clicked',
  /** main -> Peek page: the Session list, every SessionSummary from the Providers, newest first (#56). */
  sessions: 'peek:sessions',
  /** Peek page -> main (invoke): a session id from the list; answers that session's Thread (#58). */
  thread: 'peek:thread',
  /** Peek page -> main (invoke): a session id the Peek just opened, which reads its Done (#60). */
  read: 'peek:read',
  /** Peek page -> main: Esc on the Session list, which closes the Peek. In a thread the page takes Esc as Back (#58). */
  escape: 'peek:escape',
  /** Peek page -> main (invoke): opens the Claude desktop app (main/claude-app.ts); answers whether it could (#58). */
  openClaude: 'peek:open-claude',
  /** Peek page -> main: opens the hooks consent window, for a session only the hooks would let the Peek reply to. */
  openHooks: 'peek:open-hooks',
  /** Peek page -> main (invoke): a Reply to send to its session (#62); how it goes comes back as ReplyUpdates. */
  send: 'peek:send',
  /** main -> Peek page: a ReplyUpdate, each time a reply sent from the Peek moves on (#62). */
  reply: 'peek:reply',
  /** Peek page -> main: `true` while the page holds unsent text (the composer's, or the New session form, #64), `false` when not; it holds the Peek open (#62). */
  draft: 'peek:draft',
  /** Peek page -> main (invoke): the FolderChoice a new session would start in now, the last one used if it is still there (#64). */
  folder: 'peek:folder',
  /** Peek page -> main (invoke): opens the folder dialog; answers the FolderChoice after it (#64). */
  chooseFolder: 'peek:choose-folder',
  /**
   * Peek page -> main (invoke): a NewSession to start in the chosen folder (#64); answers a Started.
   * How its first turn goes comes back as ReplyUpdates for its id, as a reply's does.
   */
  start: 'peek:start',
  /** main -> Peek page: every Approval waiting for an answer from the Peek (#63), oldest first, each time that changes. */
  approvals: 'peek:approvals',
  /**
   * Peek page -> main (invoke): an ApprovalChoice the user clicked (#63); answers whether it was
   * taken (false: answered already, or answered elsewhere first).
   */
  answer: 'peek:answer',
  /** Settings page -> main (invoke): the HotkeyStatus to show when the page opens (#5). */
  hotkeyStatus: 'settings:hotkey-status',
  /** Settings page -> main (invoke): an accelerator string to use as the hotkey; answers a HotkeyStatus. */
  chooseHotkey: 'settings:choose-hotkey',
  /** Settings page -> main (invoke): `true` when the field starts recording a chord, `false` when it gives up. */
  recordingHotkey: 'settings:recording-hotkey',
  /** Consent or Settings page -> main (invoke): the HooksStatus to show (#7). */
  hooksStatus: 'hooks:status',
  /** Consent page -> main (invoke): `true` adds the hooks, `false` declines; answers a HooksStatus. */
  answerHooks: 'hooks:answer',
  /** Settings page -> main (invoke): `true` adds the hooks, `false` removes them; answers a HooksStatus. */
  setHooks: 'hooks:set',
  /** Consent page -> main (invoke): the ConsentQuestions the window asks now (#149). */
  consentQuestions: 'hooks:questions',
  /** main -> consent page: the window asks one more question; read ConsentQuestions again (#149). */
  consentAsked: 'hooks:asked',
  /** Settings page -> main (invoke): the Codex HooksStatus to show (#149). */
  codexHooksStatus: 'hooks:codex-status',
  /** Consent page -> main (invoke): `true` adds the Codex hooks, `false` declines; answers a HooksStatus (#149). */
  answerCodexHooks: 'hooks:answer-codex',
  /** Settings page -> main (invoke): `true` adds the Codex hooks, `false` removes them; answers a HooksStatus (#149). */
  setCodexHooks: 'hooks:set-codex',
  /** main -> each themed page (Indicator, Peek, Settings): the Theme to draw in, whenever the user picks another in Settings (#59). */
  theme: 'app:theme',
  /** Settings page -> main (invoke): a Theme id to use, save and send to every page. */
  chooseTheme: 'settings:choose-theme',
} as const;

/** The longest reply the Peek sends (#62): a long brief fits; a pasted log stays reasonable. */
export const MAX_REPLY_CHARS = 100_000;

/** A reply the user typed in the Peek's composer, for session `id` (#62). */
export interface Reply {
  id: string;
  /** Sent exactly as typed, on the `claude` CLI's stdin: never an argument, never through a shell. */
  text: string;
}

/**
 * How a reply sent from the Peek is going (#62): Working while `claude` answers, with the steps it
 * has streamed so far; then Done, or Failed with a short note why. Done and Failed are the last.
 */
export interface ReplyUpdate {
  id: string;
  state: 'working' | 'done' | 'failed';
  /** The answer's steps so far: transcript text, drawn as text only. */
  items: ThreadItem[];
  problem: string | null;
}

/** The folder a new session from the Peek starts in (#64), as main last chose it. */
export interface FolderChoice {
  /** A plain local folder that is there now, or null before one is chosen. */
  folder: string | null;
  /** Why the folder just picked can't be used (the one before stays), or null. */
  problem: string | null;
}

/** A new session to start from the Peek (#64): its first message, sent as a Reply is. The folder is main's own (FolderChoice). */
export interface NewSession {
  text: string;
}

/** How a start from the Peek went (#64): the new session's id once it runs and is listed, else a short note why not. */
export interface Started {
  id: string | null;
  problem: string | null;
}

/** The global hotkey as the Settings window shows it (#5). */
export interface HotkeyStatus {
  /** The chord in use, as the keyboard labels it (e.g. "Ctrl+Shift+Space"), or null when there is none. */
  hotkey: string | null;
  /** Why the last chord tried couldn't be used, or null. */
  problem: string | null;
}

/**
 * Hook entries by event, in the shape of the `hooks` object of a Provider's hooks file: Claude Code's
 * settings (#7), exec-form command hooks that run the forwarder (#65), or Codex's hooks.json (#149),
 * whose command lines a shell runs: `command` through `sh`, `commandWindows` through cmd.exe.
 */
export type HookEntries = Record<string, { matcher?: string; hooks: { type: 'command'; command: string; args?: string[]; commandWindows?: string; timeout: number }[] }[]>;

/** Terminal-Sessions' hooks in the user's Claude Code settings, as the consent screen and Settings show them (#7). */
export interface HooksStatus {
  /**
   * Whether our entries are in the Claude Code settings file, read when asked. If the file can't
   * be read, the saved choice instead (null until the consent screen is answered).
   */
  on: boolean | null;
  /** The Claude Code settings file the hooks go in. */
  file: string;
  /** Exactly what is added to that file's `hooks` object. */
  entries: HookEntries;
  /**
   * With hooks on, the entries of events this version adds that the user's yes did not cover and
   * the file lacks (#62), which the consent screen asks about on their own; null when there are none.
   */
  newEntries: HookEntries | null;
  /** Why the last change couldn't be made (the file was left as it was), or null. */
  problem: string | null;
}

/** What the consent window asks now, one Provider's hooks each (#149): null for a question it doesn't ask. */
export interface ConsentQuestions {
  claude: HooksStatus | null;
  codex: HooksStatus | null;
  /**
   * Codex hooks in its hooks.json that the window shows until closed, saying to trust them in Codex:
   * added by a yes in it, or updated at start for where the app is now, which Codex runs only once
   * trusted again; null when it shows neither.
   */
  codexTrust: { status: HooksStatus; why: CodexTrustWhy } | null;
}

/** Why the consent window says to trust the Codex hooks: just added, or rewritten at start (#149). */
export type CodexTrustWhy = 'added' | 'updated';

/** What the consent window's preload exposes to its page as `window.consent`. */
export interface ConsentApi {
  questions(): Promise<ConsentQuestions>;
  /** Told when the open window is asked one more question (#149): read `questions` again. */
  onAsked(listener: () => void): void;
  /**
   * Yes adds the Claude Code hooks; no takes out any of ours (writing nothing if there are none).
   * The window closes once every question it asks is answered and saved; if the file can't be
   * changed or the choice can't be saved, it stays open with `problem` saying why.
   */
  answer(yes: boolean): Promise<HooksStatus>;
  /**
   * The same for the Codex hooks (#149). After a yes the window stays open, saying where to trust
   * them in Codex, until the user closes it.
   */
  answerCodex(yes: boolean): Promise<HooksStatus>;
}

/** What the Settings window's preload exposes to its page as `window.settings`. */
export interface SettingsApi {
  /** Whether Terminal-Sessions' hooks are in the Claude Code settings file now, and any problem to show. */
  hooksStatus(): Promise<HooksStatus>;
  /** Adds (true) or removes (false) exactly Terminal-Sessions' hooks. */
  setHooks(on: boolean): Promise<HooksStatus>;
  /** The Codex hooks in its hooks.json, as hooksStatus does Claude Code's (#149). */
  codexHooksStatus(): Promise<HooksStatus>;
  /** Adds (true) or removes (false) exactly Terminal-Sessions' Codex hooks (#149). */
  setCodexHooks(on: boolean): Promise<HooksStatus>;
  hotkeyStatus(): Promise<HotkeyStatus>;
  /** Tries `accelerator` (Electron accelerator syntax) as the hotkey; it is saved only if it works. */
  chooseHotkey(accelerator: string): Promise<HotkeyStatus>;
  /**
   * The field is recording (the hotkey lets go of its chord meanwhile) or gave up without a choice;
   * either way, the hotkey's status after the change.
   */
  setRecording(recording: boolean): Promise<HotkeyStatus>;
  onTheme: OnTheme;
  /** Uses `theme` everywhere at once and saves it; rejects anything that isn't a Theme id. */
  chooseTheme(theme: Theme): Promise<void>;
}

/** What the Indicator window's preload exposes to its page as `window.indicator`. */
export interface IndicatorApi {
  onView(listener: (view: OverlayView) => void): void;
  onEdge(listener: (edge: Edge) => void): void;
  setIndicatorRect(rect: PageRect): void;
  /** The user clicked the Done card. */
  cardClicked(): void;
  /** The Done card draws in the Theme (#59). */
  onTheme: OnTheme;
}

/** What the Peek window's preload exposes to its page as `window.peek`. */
export interface PeekApi {
  onSessions(listener: (sessions: SessionSummary[]) => void): void;
  /** Each OverlayView: every session's Status, and the session the Peek was opened on (#60). */
  onView(listener: (view: OverlayView) => void): void;
  /** The Peek shows session `id`'s thread: its Done counts as read (#60). */
  read(id: string): Promise<void>;
  /** The newest part of session `id`'s thread; never rejects for a session that is gone (Thread.problem). */
  thread(id: string): Promise<Thread>;
  /** Esc on the Session list: closes the Peek. */
  escape(): void;
  /** Opens the Claude desktop app; false when it couldn't be opened. */
  openClaude(): Promise<boolean>;
  /** Opens the hooks consent window: replying from the Peek needs our hooks (#62). */
  openHooks(): void;
  /** Sends a reply to its session (#62); onReply hears how it goes. Rejects only for input main refuses. */
  send(reply: Reply): Promise<void>;
  onReply(listener: (update: ReplyUpdate) => void): void;
  /** Whether the page holds unsent text (a composer's or the New session form's), which holds the Peek open (#62, #64). */
  draft(held: boolean): void;
  /** The folder a new session would start in now (#64). */
  folder(): Promise<FolderChoice>;
  /** Lets the user pick the folder in the system's dialog; the folder after (#64). */
  chooseFolder(): Promise<FolderChoice>;
  /** Starts a new session in that folder (#64); onReply hears how its first turn goes. */
  start(session: NewSession): Promise<Started>;
  /** Each list of Approvals waiting for an answer from the Peek (#63). */
  onApprovals(listener: (approvals: Approval[]) => void): void;
  /** Sends the user's answer to an Approval, from a click only (#63); false if it waits no more. */
  answer(choice: ApprovalChoice): Promise<boolean>;
  onTheme: OnTheme;
}
