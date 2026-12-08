/**
 * The Overlay state machine: the single owner of what the overlay shows.
 *
 * Pure and deterministic (no Electron, no timers): the window shell feeds it events and renders
 * the view model it returns. All timing lives here, read from an injected Clock, so tests drive
 * time by hand (spec #1, "Overlay state machine").
 */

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
  /** The user moved the Indicator to the other screen edge from the tray (#18). */
  | { type: 'edgeChanged' }
  | { type: 'tick' };

/** What the overlay shows right now. The window shell renders exactly this. */
export interface OverlayView {
  indicator: 'hidden' | 'visible';
  /** The Peek only takes keyboard focus once the user clicks into it (#4). */
  peek: 'closed' | 'open-unfocused' | 'open-focused';
  /** Fully opaque while hovered or typed in, slightly see-through otherwise (#4). */
  peekOpacity: 'idle' | 'active';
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
  let openAt: number | null = null;
  let closeAt: number | null = null;

  /**
   * Starts the close countdown once nothing holds the open Peek: no pointer on it or the
   * Indicator, and no unsent draft (a draft holds it until sent or Esc).
   */
  function holdOrRelease() {
    if (!peekOpen) return; // A closed Peek has nothing to hold.
    const held = pointerOnIndicator || pointerInPeek || draftHolds;
    if (held) closeAt = null;
    else closeAt ??= clock.now() + PEEK_CLOSE_GRACE_MS;
  }

  function closePeek() {
    peekOpen = false;
    pointerInPeek = false;
    peekFocused = false;
    closeAt = null;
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
        case 'edgeChanged':
          // The Peek can't follow mid-slide, so it closes; a draft still holds it when it next opens.
          if (peekOpen) closePeek();
          openAt = null; // The dots moved out from under the pointer.
          // Show where the Indicator went, then hide on the usual schedule.
          if (!pointerInHotZone) hideAt = now + AUTO_HIDE_MS;
          break;
        case 'tick':
          if (hideAt !== null && now >= hideAt) hideAt = null;
          if (openAt !== null && now >= openAt) {
            openAt = null;
            peekOpen = true;
          }
          if (closeAt !== null && now >= closeAt) closePeek();
          break;
      }
    },
    view: () => ({
      indicator: pointerInHotZone || hideAt !== null || peekOpen ? 'visible' : 'hidden',
      peek: !peekOpen ? 'closed' : peekFocused ? 'open-focused' : 'open-unfocused',
      // Both are false while closed: they are only set while open, and cleared on close.
      peekOpacity: pointerInPeek || peekFocused ? 'active' : 'idle',
    }),
    nextWakeAt: () => earliest(hideAt, openAt, closeAt),
  };
}

/** The soonest of the pending wake-up times, or null if none is pending. */
function earliest(...times: (number | null)[]): number | null {
  const pending = times.filter((t) => t !== null);
  return pending.length ? Math.min(...pending) : null;
}
