/**
 * Moving the overlay to the edge chosen in the tray (#18): what happens, and in which order. The
 * steps themselves are Electron work done by main.ts; the order is kept here so it is tested.
 */
import type { Edge } from './placement';

/** The parts of an edge move, each done by main.ts. */
export interface EdgeMoveSteps {
  /** Remembers the edge across restarts. */
  save(edge: Edge): void;
  /** Moves the Indicator window and tells its page which side to draw against. */
  placeIndicator(edge: Edge): void;
  /** Tells the Overlay: it closes the Peek and shows the Indicator where it went. */
  announce(): void;
  /** Moves the (now closed) Peek beside the Indicator. */
  placePeek(edge: Edge): void;
}

/** Moves the overlay from edge `from` to `to`. Choosing the current edge again does nothing. */
export function moveOverlay(from: Edge, to: Edge, steps: EdgeMoveSteps): void {
  // Windows fires click for an already-checked radio item too.
  if (to === from) return;
  steps.save(to);
  // Before the announce shows the dots, so the page has already flipped their hidden offset and
  // they slide in from the new side, not the old one.
  steps.placeIndicator(to);
  // Closes the Peek before it moves, so it never jumps across the screen while open.
  steps.announce();
  steps.placePeek(to);
}
