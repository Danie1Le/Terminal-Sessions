/**
 * The Overlay state machine: the single owner of what the overlay shows.
 *
 * Pure and deterministic (no Electron, no timers): the window shell feeds it events and renders
 * the view model it returns. All timing lives here, read from an injected Clock, so tests drive
 * time by hand (spec #1, "Overlay state machine").
 */

import type { SessionSummary } from '../providers/provider';

/** Source of the current time in milliseconds. Injected so tests can drive time by hand. */
export interface Clock {
  now(): number;
}

/**
 * How long the Indicator stays up on its own, so it can be noticed: at start-up, when Needs approval
 * brings it back, and after an edge change (spec #1: 3-5 s).
 */
export const AUTO_HIDE_MS = 4_000;

/** How long the Indicator stays up once the pointer has left it and the Peek (owner ruling: 1-2 s). */
export const LEAVE_HIDE_MS = 1_500;

/** How long the pointer must rest on the Indicator before the Peek opens, so a stray pass doesn't (#4). */
export const PEEK_OPEN_DELAY_MS = 300;

/**
 * How long the Peek waits after the pointer leaves before closing. The Indicator and the Peek are
 * separate windows, so moving from one to the other reports the leave before the enter; this
 * bridges that gap without feeling sticky.
 */
export const PEEK_CLOSE_GRACE_MS = 250;

/** How long the Done card stays up, with the Indicator beside it (spec #1: about 5 s). */
export const CARD_MS = 5_000;

/**
 * How long a Code session's Status lasts with no hook event for it, or with no write to its
 * transcript file. Closing its terminal fires no SessionEnd, so without this a waiting Approval would
 * stay blue until restart (#6 ruling). Done is the exception: the reply stays there to read, so a
 * Done lasts until its session is opened (#60).
 */
export const CODE_SESSION_EXPIRY_MS = 30 * 60_000;

/**
 * How many Code sessions are tracked at once. Past this, the one heard from least recently that
 * would expire anyway goes: anything but a Done the list holds, which lasts until it is read (#91
 * ruling, amended). Only when all are such Dones does the oldest of them go. So a local program
 * posting endless distinct ids can't grow the map without bound, nor shield its own made-up Dones
 * (one for a session the list doesn't hold can go first). A new arrival can be the one that goes.
 */
export const MAX_CODE_SESSIONS = 64;

/** Where a Code session stands right now (GLOSSARY: Status). */
export type Status = 'idle' | 'working' | 'done' | 'needs-approval';

/** A Code session's Status, as one of its Claude Code hooks reports it (spec #1, "Status model"; #65). */
export interface StatusEvent {
  /** The Code session's `session_id`, which also names its transcript file. */
  id: string;
  /** What the user calls it, shown on the Done card. */
  name: string;
  status: Status;
  /** The first sentences of a Done reply, or null when the hook carries none. */
  preview: string | null;
  /** Set by a SessionStart: a process just opened this session (#62). */
  opened?: boolean;
  /** The marker of the app's own reply whose hook sent this (#62), if it was one. */
  marker?: string;
}

/** Where a session's tracked Status came from: its hooks win over its file while they're heard. */
type StatusSource = 'hook' | 'transcript';

/**
 * What a Code session's transcript file says about its Status (#60): the fallback for sessions no
 * hook reports, such as ones started before the hooks were added, or with them off.
 */
export interface TranscriptStatus {
  id: string;
  /** What the user calls it, shown on the Done card. */
  name: string;
  /**
   * The newest turn has no reply ending it yet: the Agent is Working, or waits on an Approval,
   * which the file can't tell apart. Null when the file can't say (its newest line is over the
   * read cap): the session keeps the Status it had.
   */
  replying: boolean | null;
  /** The newest turn was stopped with no reply (SessionSummary.interrupted): it ends Idle, not Done. */
  interrupted: boolean;
  /** The first sentences of the newest reply, or null when there is none (SessionSummary.preview). */
  preview: string | null;
  /** When the session last did anything (its file's newest entry), in this overlay's clock time. */
  lastActivity: number;
}

/**
 * What `session`'s transcript file says for the overlay (#60), its times moved from the wall clock
 * (`wallNow`) to the overlay's monotonic one (`clockNow`), so how long ago it was stays the same:
 * that age decides when a mid-turn file stops reading as Working. The Done card names it by its
 * project (its folder's name), as it names a hook's Code session that sends no title.
 */
export function transcriptStatus(session: Pick<SessionSummary, 'id' | 'project' | 'title' | 'replying' | 'interrupted' | 'preview' | 'lastActivity'>, wallNow: number, clockNow: number): TranscriptStatus {
  const { id, project, title, replying, interrupted, preview, lastActivity } = session;
  return { id, name: project ?? title, replying, interrupted, preview, lastActivity: clockNow - (wallNow - lastActivity) };
}

/**
 * Something that happened that the overlay may react to. `tick` means "time has passed": the shell
 * sends it at `nextWakeAt()` so timed changes (like auto-hide) take effect.
 */
export type OverlayEvent =
  | { type: 'hotZoneEntered' }
  | { type: 'hotZoneLeft' }
  | { type: 'indicatorEntered' }
  | { type: 'indicatorLeft' }
  | { type: 'peekEntered' }
  | { type: 'peekLeft' }
  | { type: 'peekFocused' }
  | { type: 'peekBlurred' }
  /**
   * Whether the Peek's composer holds unsent text. Nothing sends it since the embedded web
   * page's draft detector went (#61); the Thread's composer (#62) is meant to.
   */
  | { type: 'draftChanged'; empty: boolean }
  | { type: 'escPressed' }
  /** The user pressed the global hotkey (#5). */
  | { type: 'hotkeyPressed' }
  /** The user moved the Indicator to the other screen edge from the tray (#18). */
  | { type: 'edgeChanged' }
  /** A Code session's hook reported its Status (#6, #65). */
  | ({ type: 'status' } & StatusEvent)
  /** The Session list was read again: what each session's transcript file says (#60). */
  | { type: 'transcripts'; sessions: TranscriptStatus[] }
  /** The user opened a session in the Peek, which reads its Done (#60). */
  | { type: 'sessionRead'; id: string }
  /** The user clicked the Done card (#60). */
  | { type: 'cardClicked' }
  /**
   * A Code session ended (closed, cleared or switched away from): its Status no longer counts, and
   * no process holds it until a later hook event says one does (#62).
   */
  | { type: 'codeSessionEnded'; id: string; marker?: string }
  /**
   * Whether our SessionStart hook is in the Claude Code settings (#62). Without it a session opened
   * again in a terminal goes unheard until its first prompt, so no session counts as released.
   */
  | { type: 'sessionStartHook'; installed: boolean }
  /**
   * The app's own reply process for this session, or a new session's (#64), exited, however it
   * ended (#62): the Working it left goes, also from its file, and unless another process opened the
   * session meanwhile (`held`), none holds it.
   */
  | { type: 'replyEnded'; id: string; held: boolean }
  | { type: 'tick' };

/** Statuses from least to most important: the Indicator shows the most important one (spec #1). */
const PRIORITY: readonly Status[] = ['idle', 'working', 'done', 'needs-approval'];

/** The Done card: which Code session finished, and how its reply starts. */
export type Card = Pick<StatusEvent, 'name' | 'preview'>;

/** What the overlay shows right now. The window shell renders exactly this. */
export interface OverlayView {
  indicator: 'hidden' | 'visible';
  /** The most important Status across Code sessions; colors the Indicator. */
  status: Status;
  /** Each Code session's Status that isn't Idle, by id, for its row in the Session list (#60). */
  statuses: Record<string, Exclude<Status, 'idle'>>;
  /** Shown beside the Indicator for CARD_MS when a reply is Done. */
  card: Card | null;
  /** The Peek only takes keyboard focus once the user clicks into it (#4). */
  peek: 'closed' | 'open-unfocused' | 'open-focused';
  /** Fully opaque while hovered or typed in, slightly see-through otherwise (#4). */
  peekOpacity: 'idle' | 'active';
  /**
   * The Code session the open Peek was opened on from its Done card (#60), whose thread it shows; null
   * to stay where it was, and while closed.
   */
  peekSession: string | null;
  /**
   * The Code sessions no process holds (#62, research 0003): their newest hook event was a SessionEnd
   * that followed a SessionStart heard under the current hooks (or the app's own reply ended), and
   * their file shows no turn under way since. Only these may be sent a reply from the Peek:
   * resuming a session another process holds forks its transcript. Oldest released first.
   * Known limits, as the hooks can't tell: one id open in two processes is released when the first
   * exits; and a Claude Code started before our SessionStart hook was written keeps its old hook
   * set, so it can open a released session unheard.
   */
  released: string[];
  /**
   * Whether our SessionStart hook is in the Claude Code settings (sessionStartHook). Without it no
   * session is released, so the Peek asks for the hooks where a reply could otherwise go.
   */
  startHooked: boolean;
}

/** A running Overlay state machine. */
export interface Overlay {
  dispatch(event: OverlayEvent): void;
  view(): OverlayView;
  /** When the view may next change on its own (clock time), or null if only an event can change it. */
  nextWakeAt(): number | null;
}

/** Starts the overlay: the Indicator shows now and hides after AUTO_HIDE_MS. */
export function createOverlay(clock: Clock): Overlay {
  let pointerInHotZone = false;
  let hideAt: number | null = clock.now() + AUTO_HIDE_MS;
  let pointerOnIndicator = false;
  let pointerInPeek = false;
  let peekOpen = false;
  let peekFocused = false;
  // Whether an unsent draft holds the Peek open. Outlives a closed Peek (hiding it keeps the
  // composer, and the draft), but Esc releases it until the draft next changes (#4: "until send or Esc").
  let draftHolds = false;
  // Whether the hotkey summoned the open Peek: it holds the Peek, which the pointer may never have
  // touched, until the user clicks away, presses it again or Esc (#5). Also true while the OS has
  // yet to give the Peek focus, so a second press still closes it if focus never comes.
  let summoned = false;
  let openAt: number | null = null;
  let closeAt: number | null = null;
  /**
   * Each Code session's latest Status by id, oldest heard of first: who reported it, and when it
   * expires (null for Done). Then the most important of them.
   */
  const statuses = new Map<string, { status: Status; from: StatusSource; expiresAt: number | null }>();
  /** The sessions the latest list held (#60), null before the first. */
  let listed: Set<string> | null = null;
  let topStatus: Status = 'idle';
  /** The Done card on screen, and when it goes. */
  let card: { shown: Card; until: number; id: string } | null = null;
  /** The session the open Peek was opened on (OverlayView.peekSession). */
  let peekSession: string | null = null;
  /** The sessions whose newest hook event was SessionEnd, oldest first, at most MAX_CODE_SESSIONS (OverlayView.released). */
  const released = new Set<string>();
  /** Whether a session going held again would be heard (the SessionStart hook is installed). */
  let startHooked = false;
  /** The sessions whose SessionStart was heard under the current hooks and no SessionEnd since: only their end releases them. */
  const opened = new Set<string>();
  /**
   * When the app's own run for each session last ended (replyEnded), at most MAX_CODE_SESSIONS: a
   * turn its file shows unanswered from before then is one that run left (a crash, a kill), over now.
   */
  const runEnded = new Map<string, number>();

  function release(id: string) {
    released.delete(id); // Re-insert: the oldest released goes first.
    released.add(id);
    if (released.size > MAX_CODE_SESSIONS) released.delete(released.values().next().value!);
  }

  /** Drops the Status a session's hooks left, unless it is an unread Done (#60). */
  function forgetStatus(id: string) {
    if (statuses.get(id)?.status !== 'done') statuses.delete(id);
  }

  function rankStatuses() {
    let top = 0; // A loop, not Math.max(...spread), which throws on a huge map.
    for (const { status } of statuses.values()) top = Math.max(top, PRIORITY.indexOf(status));
    topStatus = PRIORITY[top];
  }

  /**
   * Records Code session `id`'s Status, last true at `heardAt`, as the newest heard of. Past
   * MAX_CODE_SESSIONS, the one heard from least recently goes, passing over Dones the list holds
   * unless every entry is one.
   */
  function track(id: string, status: Status, from: StatusSource, heardAt: number) {
    statuses.delete(id); // Re-insert so the map stays ordered by last event, oldest first.
    statuses.set(id, { status, from, expiresAt: doneLasts(id, status) ? null : heardAt + CODE_SESSION_EXPIRY_MS });
    if (statuses.size <= MAX_CODE_SESSIONS) return;
    // The oldest entry that would expire anyway; the oldest of all only when every one is a lasting Done.
    const expiring = [...statuses].find(([, known]) => known.expiresAt !== null)?.[0];
    statuses.delete(expiring ?? statuses.keys().next().value!);
  }

  /**
   * Done brings the Indicator back with a card; Needs approval brings it back for the usual time.
   * Working never shows it on its own (spec #1): it only colors the dots when they are shown.
   */
  function announce(id: string, status: Status, shown: Card, now: number) {
    if (status === 'done' && !peekOpen) {
      // An open Peek is where the user reads replies already; a card would sit over it.
      card = { shown, until: now + CARD_MS, id };
    } else if (status === 'needs-approval' && !pointerInHotZone) {
      hideAt = Math.max(hideAt ?? 0, now + AUTO_HIDE_MS);
    }
  }

  /**
   * A transcript file speaks for its session only while no hook does: hooks know more (Needs
   * approval) and sooner. A mid-turn file is Working until CODE_SESSION_EXPIRY_MS after its newest
   * entry. A turn that ends after the app saw it Working is Done, unless the user interrupted it
   * (no reply, so Idle with no card); one that ended before is old news.
   */
  function onTranscripts(sessions: TranscriptStatus[], now: number) {
    for (const { id, name, replying, interrupted, preview, lastActivity } of sessions) {
      const left = (runEnded.get(id) ?? -Infinity) >= lastActivity; // The turn an ended run of ours left.
      if (replying && !left) released.delete(id); // Something no hook reports is running a turn in it.
      const known = statuses.get(id);
      if (known?.from === 'hook' || replying === null) continue;
      if (replying) {
        if (!left && lastActivity + CODE_SESSION_EXPIRY_MS > now) track(id, 'working', 'transcript', lastActivity);
      } else if (known?.status === 'working' && interrupted) {
        track(id, 'idle', 'transcript', now);
      } else if (known?.status === 'working') {
        track(id, 'done', 'transcript', now);
        announce(id, 'done', { name, preview }, now);
      }
    }
    listed = new Set(sessions.map(({ id }) => id));
    for (const [id, known] of statuses) {
      if (known.status === 'done') known.expiresAt = doneLasts(id, 'done') ? null : (known.expiresAt ?? now + CODE_SESSION_EXPIRY_MS);
    }
  }

  /**
   * A Done lasts until its session is opened, so only while the list holds that session (before the
   * first list, any may be in it); one it doesn't (another config folder, a file gone) is forgotten
   * like a silent session.
   */
  function doneLasts(id: string, status: Status) {
    return status === 'done' && (listed === null || listed.has(id));
  }

  /**
   * Opening a session reads its Done (#60). It stays tracked, as Idle, for the usual time, so a file
   * still catching up with the hooks that reported it can't bring the Done back.
   */
  function onRead(id: string, now: number) {
    const known = statuses.get(id);
    if (known?.status !== 'done') return;
    known.status = 'idle';
    known.expiresAt = now + CODE_SESSION_EXPIRY_MS;
  }

  /**
   * Starts the close countdown once nothing holds the open Peek: no pointer on it or the
   * Indicator, no unsent draft (a draft holds it until sent or Esc), and no hotkey summon (#5).
   */
  function holdOrRelease() {
    if (!peekOpen) return; // A closed Peek has nothing to hold.
    const held = pointerOnIndicator || pointerInPeek || draftHolds || summoned;
    if (held) closeAt = null;
    else closeAt ??= clock.now() + PEEK_CLOSE_GRACE_MS;
  }

  function openPeek() {
    openAt = null;
    // Opening elsewhere would throw away an unsent draft (#4), so a held Peek reopens where it was.
    if (!peekOpen && !draftHolds) peekSession = card?.id ?? null;
    peekOpen = true;
    card = null; // The user went for it; the Peek now covers where it was.
  }

  function closePeek() {
    peekOpen = false;
    pointerInPeek = false;
    peekFocused = false;
    summoned = false;
    closeAt = null;
    peekSession = null;
    // The Indicator stayed up for the open Peek; the pointer has gone, so it hides soon after.
    if (!pointerInHotZone) hideAt = clock.now() + LEAVE_HIDE_MS;
  }

  return {
    dispatch(event) {
      const now = clock.now();
      switch (event.type) {
        case 'hotZoneEntered':
          pointerInHotZone = true;
          hideAt = null;
          break;
        case 'hotZoneLeft':
          if (!pointerInHotZone) break;
          pointerInHotZone = false;
          hideAt = now + LEAVE_HIDE_MS;
          break;
        case 'indicatorEntered':
          pointerOnIndicator = true;
          if (peekOpen) holdOrRelease();
          else openAt = now + PEEK_OPEN_DELAY_MS;
          break;
        case 'indicatorLeft':
          pointerOnIndicator = false;
          openAt = null;
          holdOrRelease();
          break;
        case 'peekEntered':
        case 'peekLeft':
          if (!peekOpen) break;
          pointerInPeek = event.type === 'peekEntered';
          holdOrRelease();
          break;
        case 'peekFocused':
        case 'peekBlurred':
          peekFocused = peekOpen && event.type === 'peekFocused';
          if (peekFocused) break;
          summoned = false; // Clicking away ends a hotkey's hold; the usual rules decide from here.
          holdOrRelease();
          break;
        case 'draftChanged':
          draftHolds = !event.empty;
          holdOrRelease();
          break;
        case 'escPressed':
          if (!peekOpen) break;
          draftHolds = false;
          closePeek();
          break;
        case 'hotkeyPressed':
          // A toggle for the keyboard: it closes a Peek the user is typing in or summoned; a
          // hover-opened one is summoned instead, since the user reached for the keys to reply (#5).
          // The shell focuses the window, which reports peekFocused as a click into it does.
          if (peekOpen && (peekFocused || summoned)) {
            closePeek();
            break;
          }
          openPeek();
          summoned = true;
          holdOrRelease();
          break;
        case 'edgeChanged':
          // The Peek can't follow mid-slide, so it closes; a draft still holds it when it next opens.
          if (peekOpen) closePeek();
          openAt = null; // The dots moved out from under the pointer.
          // Show where the Indicator went, then hide on the usual schedule.
          if (!pointerInHotZone) hideAt = now + AUTO_HIDE_MS;
          break;
        case 'status':
          released.delete(event.id); // Any hook event but SessionEnd comes from a process holding it.
          if (event.opened && startHooked) {
            opened.delete(event.id);
            opened.add(event.id);
            if (opened.size > MAX_CODE_SESSIONS) opened.delete(opened.values().next().value!);
          }
          track(event.id, event.status, 'hook', now);
          announce(event.id, event.status, { name: event.name, preview: event.preview }, now);
          break;
        case 'transcripts':
          onTranscripts(event.sessions, now);
          break;
        case 'sessionRead':
          onRead(event.id, now);
          break;
        case 'cardClicked':
          // The Peek opens at once on the card's session: a click is no stray pass.
          if (!card || peekOpen) break;
          openPeek();
          holdOrRelease();
          break;
        case 'codeSessionEnded':
          // A card already up for it stays its ~5 s: the reply it announces is still there to read.
          // A Done lasts until it is opened (#60), so /clear or exit doesn't drop an unread one.
          forgetStatus(event.id);
          // Only an end whose start was heard: else whatever opened it, unheard, may still hold it.
          if (opened.delete(event.id)) release(event.id);
          break;
        case 'replyEnded':
          // The app's own child: it has exited, whatever hooks it did or didn't send.
          forgetStatus(event.id);
          runEnded.delete(event.id);
          runEnded.set(event.id, now);
          if (runEnded.size > MAX_CODE_SESSIONS) runEnded.delete(runEnded.keys().next().value!);
          // Held: the other process's start still stands, so its own end releases the session.
          if (event.held) break;
          opened.delete(event.id);
          release(event.id);
          break;
        case 'sessionStartHook':
          // What was heard under other hooks can't be trusted: a session may have been opened unheard.
          if (event.installed !== startHooked) {
            released.clear();
            opened.clear();
          }
          startHooked = event.installed;
          break;
        case 'tick':
          for (const [id, { expiresAt }] of statuses) if (expiresAt !== null && now >= expiresAt) statuses.delete(id);
          if (hideAt !== null && now >= hideAt) hideAt = null;
          if (card && now >= card.until) card = null;
          if (openAt !== null && now >= openAt) openPeek();
          if (closeAt !== null && now >= closeAt) closePeek();
          break;
      }
      rankStatuses();
    },
    view: () => ({
      indicator: pointerInHotZone || hideAt !== null || peekOpen || card !== null ? 'visible' : 'hidden',
      status: topStatus,
      statuses: Object.fromEntries([...statuses].flatMap(([id, { status }]) => (status === 'idle' ? [] : [[id, status] as const]))),
      card: card?.shown ?? null,
      peek: !peekOpen ? 'closed' : peekFocused ? 'open-focused' : 'open-unfocused',
      // All false while closed: they are only set while open, and cleared on close.
      peekOpacity: pointerInPeek || peekFocused || summoned ? 'active' : 'idle',
      peekSession,
      released: startHooked ? [...released] : [],
      startHooked,
    }),
    nextWakeAt: () => {
      let next = earliest(hideAt, openAt, closeAt, card?.until ?? null);
      for (const { expiresAt } of statuses.values()) next = earliest(next, expiresAt);
      return next;
    },
  };
}

/** The soonest of the pending wake-up times, or null if none is pending. */
function earliest(...times: (number | null)[]): number | null {
  const pending = times.filter((t) => t !== null);
  return pending.length ? Math.min(...pending) : null;
}
