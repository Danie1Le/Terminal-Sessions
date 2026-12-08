/** The `screen` events that mean the overlay may need a new place (#10). */
export const DISPLAY_EVENTS = ['display-added', 'display-removed', 'display-metrics-changed'] as const;

/** Calls `onChange` for every display event, through one handler so none is forgotten. */
export function watchDisplays(source: { on(event: (typeof DISPLAY_EVENTS)[number], listener: () => void): unknown }, onChange: () => void): void {
  for (const event of DISPLAY_EVENTS) source.on(event, onChange);
}
