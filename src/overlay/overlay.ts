/**
 * The Overlay state machine: the single owner of what the overlay shows.
 *
 * Pure and deterministic (no Electron, no timers): the window shell feeds it events and renders
 * the view model it returns. All timing lives here, read from an injected Clock, so tests drive
 * time by hand (spec #1, "Overlay state machine").
 */

import { CODE_SESSIONS_PAGE } from '../main/claude-policy';

/** Source of the current time in milliseconds. Injected so tests can drive time by hand. */
export interface Clock {
  now(): number;
}

/** How long the Indicator stays up before hiding itself when nothing is new (spec #1: 3-5 s). */
export const AUTO_HIDE_MS = 4_000;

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
 * How long a Code session's Status lasts with no hook event for it. Closing its terminal fires no
 * SessionEnd, so without this a waiting Approval would stay blue until restart (#6 ruling).
 */
export const CODE_SESSION_EXPIRY_MS = 30 * 60_000;

/**
 * How many Code sessions are tracked at once. A new one past this evicts the one heard from least
 * recently, so a local program posting endless distinct ids can't grow the map without bound.
 */
export const MAX_CODE_SESSIONS = 64;

/** Where a Chat or Code session stands right now (GLOSSARY: Status). */
export type Status = 'idle' | 'working' | 'done' | 'needs-approval';

/** A Chat or Code session reporting its Status (spec #1, "Status model"). */
export interface StatusEvent {
  /** Stable id of the Chat or Code session, e.g. a Claude Code `session_id`. */
  id: string;
  /** What the user calls it, shown on the Done card. */
  name: string;
  status: Status;
  /** The first line of a Done reply, when it is cheaply available. */
  firstLine?: string;
  /** Claude Code hooks (this computer's Code sessions) or the embedded claude.ai page. */
  source: 'hook' | 'page';
  /** The claude.ai page that shows it, where the Peek opens for it (#8); none if no page is known. */
  page?: string;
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
  /** Whether the text box in the Peek holds unsent text. */
  | { type: 'draftChanged'; empty: boolean }
  | { type: 'escPressed' }
  /** The user pressed the global hotkey (#5). */
  | { type: 'hotkeyPressed' }
  /** The user moved the Indicator to the other screen edge from the tray (#18). */
  | { type: 'edgeChanged' }
  /** A Chat or Code session reported its Status (#6: from Claude Code hooks). */
  | ({ type: 'status' } & StatusEvent)
  /** A Code session ended (closed, cleared or switched away from): its Status no longer counts. */
  | { type: 'codeSessionEnded'; id: string }
  /**
   * claude.ai in the Peek now shows `page` (a load or an in-page switch), already allowlisted by
   * `claudePage` (#8): while the Peek is open, every Done shown there is read. Null when it shows a
   * page `claudePage` refuses (/login, /settings): no page is on screen, so no Done clears.
   */
  | { type: 'pageViewed'; page: string | null }
  | { type: 'tick' };

/** Statuses from least to most important: the Indicator shows the most important one (spec #1). */
const PRIORITY: readonly Status[] = ['idle', 'working', 'done', 'needs-approval'];

/** The Done card: which Chat or Code session finished, and how its reply starts. */
export type Card = Pick<StatusEvent, 'name' | 'firstLine'>;

/** What the overlay shows right now. The window shell renders exactly this. */
export interface OverlayView {
  indicator: 'hidden' | 'visible';
  /** The most important Status across Chats and Code sessions; colors the Indicator. */
  status: Status;
  /** Shown beside the Indicator for CARD_MS when a reply is Done. */
  card: Card | null;
  /** The Peek only takes keyboard focus once the user clicks into it (#4). */
  peek: 'closed' | 'open-unfocused' | 'open-focused';
  /** Fully opaque while hovered or typed in, slightly see-through otherwise (#4). */
  peekOpacity: 'idle' | 'active';
  /**
   * The page the open Peek was opened on, for the Chat or Code session with something new (#8), or
   * null to stay on the page the user last viewed. Null while closed.
   */
  peekPage: string | null;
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
  // Whether an unsent draft holds the Peek open. Outlives a closed Peek (hiding it keeps claude.ai's
  // text box, and the draft), but Esc releases it until the draft next changes (#4: "until send or Esc").
  let draftHolds = false;
  // Whether the hotkey summoned the open Peek: it holds the Peek, which the pointer may never have
  // touched, until the user clicks away, presses it again or Esc (#5). Also true while the OS has
  // yet to give the Peek focus, so a second press still closes it if focus never comes.
  let summoned = false;
  let openAt: number | null = null;
  let closeAt: number | null = null;
  /** Each Chat or Code session's latest Status, by id, when it expires (Code sessions only), and the most important. */
  const statuses = new Map<string, { status: Status; expiresAt: number | null; page?: string }>();
  let topStatus: Status = 'idle';
  /** The Done card on screen, and when it goes. */
  let card: { shown: Card; until: number; id: string } | null = null;
  /** The page the open Peek was opened on (OverlayView.peekPage). */
  let peekPage: string | null = null;
  /** The page claude.ai shows in the Peek, open or not; null until its first page loads. Reading follows it. */
  let shownPage: string | null = null;

  function rankStatuses() {
    let top = 0; // A loop, not Math.max(...spread), which throws on a huge map.
    for (const { status } of statuses.values()) top = Math.max(top, PRIORITY.indexOf(status));
    topStatus = PRIORITY[top];
  }

  /** Drops the Code session heard from least recently once more than MAX_CODE_SESSIONS are tracked. */
  function evictOldestCodeSession() {
    let count = 0;
    let oldest: string | null = null;
    for (const [id, { expiresAt }] of statuses) {
      if (expiresAt === null) continue; // Chats don't expire and aren't capped.
      count++;
      oldest ??= id;
    }
    if (count > MAX_CODE_SESSIONS && oldest !== null) statuses.delete(oldest);
  }

  /**
   * Done brings the Indicator back with a card; Needs approval brings it back for the usual time.
   * Working never shows it on its own (spec #1): it only colors the dots when they are shown.
   */
  function onStatus({ id, name, status: reported, firstLine, source, page }: StatusEvent, now: number) {
    let status = reported;
    statuses.delete(id); // Re-insert so the map stays ordered by last event, oldest first.
    // A Done for the page the open Peek shows is read as it arrives (#8: viewing a Done clears it).
    if (status === 'done' && peekOpen && shownPage === (page || CODE_SESSIONS_PAGE)) status = 'idle';
    statuses.set(id, { status, expiresAt: source === 'hook' ? now + CODE_SESSION_EXPIRY_MS : null, page });
    if (source === 'hook') evictOldestCodeSession();
    rankStatuses();
    if (status === 'done' && !peekOpen) {
      // An open Peek is where the user reads replies already; a card would sit over it.
      card = { shown: { name, firstLine }, until: now + CARD_MS, id };
    } else if (status === 'needs-approval' && !pointerInHotZone) {
      hideAt = Math.max(hideAt ?? 0, now + AUTO_HIDE_MS);
    }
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

  /** The Chat or Code session with a page that reported `status` most recently, if any. */
  function newestWithPage(status: Status): string | undefined {
    let found: string | undefined;
    for (const [id, entry] of statuses) if (entry.status === status && entry.page) found = id;
    return found;
  }

  /**
   * The session to open the Peek for: the carded one while it is still tracked (not ended, evicted
   * or expired), else the newest Needs approval, then the newest Done, that has a page.
   */
  function targetSession(): string | undefined {
    return card && statuses.has(card.id) ? card.id : newestWithPage('needs-approval') ?? newestWithPage('done');
  }

  /**
   * The page to open the Peek on for Chat or Code session `id`, or null to stay on the page last
   * viewed. A session with no page of its own is on the Code session list.
   */
  function pageFor(id: string | undefined): string | null {
    const entry = id === undefined ? undefined : statuses.get(id);
    return entry ? entry.page || CODE_SESSIONS_PAGE : null;
  }

  /**
   * Every Done shown on `page` is read, so each becomes Idle (#8). On the Code session list that is
   * the Code sessions with no page of their own; a Remote Control session's Done is on its own
   * `/code/session_x` page, so only viewing that page clears it.
   */
  function markRead(page: string) {
    for (const entry of statuses.values()) {
      if ((entry.page || CODE_SESSIONS_PAGE) === page && entry.status === 'done') entry.status = 'idle';
    }
    rankStatuses();
  }

  function openPeek() {
    openAt = null;
    // Opening elsewhere would throw away an unsent draft (#4), so a held Peek reopens where it was.
    if (!peekOpen && !draftHolds) {
      peekPage = pageFor(targetSession());
      if (peekPage) shownPage = peekPage; // The shell loads it as the Peek opens.
    }
    peekOpen = true;
    if (shownPage) markRead(shownPage);
    card = null; // The user went for it; the Peek now covers where it was.
  }

  function closePeek() {
    peekOpen = false;
    pointerInPeek = false;
    peekFocused = false;
    summoned = false;
    closeAt = null;
    peekPage = null;
    // The Indicator stayed up for the open Peek; it now hides on the usual schedule.
    if (!pointerInHotZone) hideAt = clock.now() + AUTO_HIDE_MS;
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
          hideAt = now + AUTO_HIDE_MS;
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
          onStatus(event, now);
          break;
        case 'codeSessionEnded':
          // A card already up for it stays its ~5 s: the reply it announces is still there to read.
          statuses.delete(event.id);
          rankStatuses();
          break;
        case 'pageViewed':
          shownPage = event.page;
          if (peekOpen && shownPage) markRead(shownPage);
          break;
        case 'tick':
          // Expiry first, so a session that expires now can't be the Peek's target.
          for (const [id, { expiresAt }] of statuses) if (expiresAt !== null && now >= expiresAt) statuses.delete(id);
          rankStatuses();
          if (hideAt !== null && now >= hideAt) hideAt = null;
          if (card && now >= card.until) card = null;
          if (openAt !== null && now >= openAt) openPeek();
          if (closeAt !== null && now >= closeAt) closePeek();
          break;
      }
    },
    view: () => ({
      indicator: pointerInHotZone || hideAt !== null || peekOpen || card !== null ? 'visible' : 'hidden',
      status: topStatus,
      card: card?.shown ?? null,
      peek: !peekOpen ? 'closed' : peekFocused ? 'open-focused' : 'open-unfocused',
      // All false while closed: they are only set while open, and cleared on close.
      peekOpacity: pointerInPeek || peekFocused || summoned ? 'active' : 'idle',
      peekPage,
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
