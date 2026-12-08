/**
 * Moving the overlay to the edge chosen in the tray (#18): what happens, and in which order. The
 * steps themselves are Electron work done by main.ts; the order is kept here so it is tested.
 */
import type { Edge } from './placement';

/** The parts of re-placing the overlay, each done by main.ts. */
export interface ReplaceSteps {
  /** Moves the Indicator window and tells its page which side to draw against. */
  placeIndicator(edge: Edge): void;
  /** Tells the Overlay: it closes the Peek and shows the Indicator where it went. */
  announce(): void;
  /** Moves the (now closed) Peek beside the Indicator. */
  placePeek(edge: Edge): void;
}

/** The parts of an edge move: the re-placing plus remembering the edge. */
export interface EdgeMoveSteps extends ReplaceSteps {
  /** Remembers the edge across restarts. */
  save(edge: Edge): void;
}

/**
 * Re-places the overlay on `edge`: Indicator first, then the Overlay closes the Peek, then the
 * (closed) Peek moves. Used by an edge move and by a display change (#10).
 */
export function replaceOverlay(edge: Edge, steps: ReplaceSteps): void {
  // Before the announce shows the dots, so the page has already flipped their hidden offset and
  // they slide in from the new side, not the old one.
  steps.placeIndicator(edge);
  // Closes the Peek before it moves, so it never jumps across the screen while open.
  steps.announce();
  steps.placePeek(edge);
}

/** Moves the overlay from edge `from` to `to`. Choosing the current edge again does nothing. */
export function moveOverlay(from: Edge, to: Edge, steps: EdgeMoveSteps): void {
  // Windows fires click for an already-checked radio item too.
  if (to === from) return;
  steps.save(to);
  replaceOverlay(to, steps);
}
