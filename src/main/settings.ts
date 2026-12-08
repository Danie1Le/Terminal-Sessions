/**
 * The user's saved choices, kept in a small JSON file in the app's userData folder (#18).
 * Reading never fails: a missing, corrupt or unknown value falls back to the default, so a bad file
 * can't stop the app from starting. Writing replaces the file whole (write a temporary file, then
 * rename it over), so a crash mid-write leaves the old settings, not half a file.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Edge } from './placement';

/** A fresh install's edge: a hard screen edge on most setups, where a second monitor sits to the left (#18). */
const DEFAULT_EDGE: Edge = 'right';

/**
 * The port Claude Code's http hooks POST to on 127.0.0.1 (#6). Fixed, because the hook URL in the
 * user's Claude Code settings names it; below the OS's ephemeral range (49152+) so outgoing
 * connections don't take it. Changeable as `hookPort` in settings.json if another program has it.
 */
export const DEFAULT_HOOK_PORT = 47615;

/** What is saved across restarts. */
export interface Settings {
  /** Which edge of the primary display the Indicator lives on. */
  edge: Edge;
  /** The loopback port the hook endpoint listens on. */
  hookPort: number;
  /** Whether the app starts at login (#10): on unless the user turns it off from the tray. */
  launchAtLogin: boolean;
}

/** The JSON object saved in `file`, or an empty one if there is no file, it is unreadable or it holds no object. */
function readSaved(file: string): Record<string, unknown> {
  try {
    const saved: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return typeof saved === 'object' && saved !== null && !Array.isArray(saved) ? (saved as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Reads the settings at `file`, using the default for anything missing or not understood. */
export function readSettings(file: string): Settings {
  const { edge, hookPort, launchAtLogin } = readSaved(file);
  return {
    edge: edge === 'left' || edge === 'right' ? edge : DEFAULT_EDGE,
    // A fixed, unprivileged port: 0 would make the OS pick one the hooks can't know.
    hookPort:
      typeof hookPort === 'number' && Number.isInteger(hookPort) && hookPort >= 1024 && hookPort <= 65535
        ? hookPort
        : DEFAULT_HOOK_PORT,
    launchAtLogin: launchAtLogin !== false,
  };
}

/**
 * Saves `changes` to `file`, keeping every other key already there (a hand-set `hookPort`, or keys
 * a newer version wrote). A failure is only logged: the choice still applies until the app quits,
 * and the previous file is left intact.
 */
export function writeSettings(file: string, changes: Partial<Settings>): void {
  const temporary = `${file}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(temporary, JSON.stringify({ ...readSaved(file), ...changes }, null, 2));
    renameSync(temporary, file);
  } catch (error) {
    console.warn(`Could not save settings to ${file}:`, error);
    try {
      rmSync(temporary, { force: true }); // Don't leave a stray settings.json.tmp after a failed rename.
    } catch {
      // Still held open; nothing more to do, and saving must never throw.
    }
  }
}
