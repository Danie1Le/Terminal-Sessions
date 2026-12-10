/** The `screen` events that mean the overlay may need a new place (#10). */
export const DISPLAY_EVENTS = ['display-added', 'display-removed', 'display-metrics-changed'] as const;

/**
 * Whether a display event changed only a work area: the Dock, menu bar or taskbar grew, shrank or
 * moved, on the same display at the same size and scale. Electron reports that as
 * display-metrics-changed with changedMetrics `['workArea']`. The overlay then moves in place and an
 * open Peek stays open: on macOS the Dock resizes whenever an app with a Dock icon starts or quits,
 * which closed the Peek under the user's pointer (#155).
 */
export function isWorkAreaOnly(event: (typeof DISPLAY_EVENTS)[number], changedMetrics: unknown): boolean {
  return event === 'display-metrics-changed' && Array.isArray(changedMetrics) && changedMetrics.length > 0 && changedMetrics.every((metric) => metric === 'workArea');
}

/**
 * Calls `onChange` for every display event, through one handler so none is forgotten, saying
 * whether only a work area changed (isWorkAreaOnly).
 */
export function watchDisplays(
  source: { on(event: (typeof DISPLAY_EVENTS)[number], listener: (event?: unknown, display?: unknown, changedMetrics?: unknown) => void): unknown },
  onChange: (workAreaOnly: boolean) => void,
): void {
  for (const event of DISPLAY_EVENTS) source.on(event, (_event, _display, changedMetrics) => onChange(isWorkAreaOnly(event, changedMetrics)));
}
