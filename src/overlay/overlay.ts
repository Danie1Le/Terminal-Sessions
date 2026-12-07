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

/**
 * Something that happened that the overlay may react to. `tick` means "time has passed": the shell
 * sends it at `nextWakeAt()` so timed changes (like auto-hide) take effect.
 */
export type OverlayEvent = { type: 'hotZoneEntered' } | { type: 'hotZoneLeft' } | { type: 'tick' };

/** What the overlay shows right now. The window shell renders exactly this. */
export interface OverlayView {
  indicator: 'hidden' | 'visible';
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

  return {
    dispatch(event) {
      switch (event.type) {
        case 'hotZoneEntered':
          pointerInHotZone = true;
          hideAt = null;
          break;
        case 'hotZoneLeft':
          if (!pointerInHotZone) break;
          pointerInHotZone = false;
          hideAt = clock.now() + AUTO_HIDE_MS;
          break;
        case 'tick':
          if (hideAt !== null && clock.now() >= hideAt) hideAt = null;
          break;
      }
    },
    view: () => ({ indicator: pointerInHotZone || hideAt !== null ? 'visible' : 'hidden' }),
    nextWakeAt: () => hideAt,
  };
}
