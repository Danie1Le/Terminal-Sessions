import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Replaces `file` with `text` whole: writes a temporary file beside it, then renames it over, so a
 * crash or a reader mid-write sees the old file or the new one, never half of one. Creates the
 * folder if needed. Throws if it fails, leaving the old file and no temporary file behind.
 */
export function writeFileAtomic(file: string, text: string, mode?: number) {
  const temporary = `${file}.terminal-sessions-tmp`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    // A leftover from a crashed write would keep its own permissions: `mode` only applies to a file this creates.
    rmSync(temporary, { force: true });
    writeFileSync(temporary, text, mode === undefined ? {} : { mode });
    renameSync(temporary, file);
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // Still held open; the file itself is untouched either way.
    }
    throw error;
  }
}
