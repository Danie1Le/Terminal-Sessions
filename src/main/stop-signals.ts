/** The signals that stop the app from a terminal (Ctrl-C) or the OS (kill). */
export const STOP_SIGNALS = ['SIGINT', 'SIGTERM'] as const;

/**
 * Makes a stop signal a normal quit (#53). Left alone, the signal closes the windows without a
 * `before-quit`, so the hooks consent window reads it as the user closing it: Don't add, saved.
 * Quitting first marks it as no answer, as Quit and logoff do (research 0002, finding 4).
 */
export function quitOnStopSignal(proc: { on(signal: (typeof STOP_SIGNALS)[number], listener: () => void): unknown }, quit: () => void): void {
  for (const signal of STOP_SIGNALS) proc.on(signal, quit);
}
