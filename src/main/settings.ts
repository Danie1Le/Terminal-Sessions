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

/** What is saved across restarts. */
export interface Settings {
  /** Which edge of the primary display the Indicator lives on. */
  edge: Edge;
}

/** Reads the settings at `file`, using the default for anything missing or not understood. */
export function readSettings(file: string): Settings {
  let saved: unknown;
  try {
    saved = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    saved = null; // No file yet, unreadable, or not JSON.
  }
  const edge = (saved as { edge?: unknown } | null)?.edge;
  return { edge: edge === 'left' || edge === 'right' ? edge : DEFAULT_EDGE };
}

/**
 * Saves `settings` to `file`. A failure is only logged: the choice still applies until the app
 * quits, and the previous file is left intact.
 */
export function writeSettings(file: string, settings: Settings): void {
  const temporary = `${file}.tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(temporary, JSON.stringify(settings, null, 2));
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
