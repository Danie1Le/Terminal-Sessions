/**
 * Applies a hook-installer change (hook-installer.ts) to the Claude Code settings file on disk (#7).
 * The write is atomic (writeFileAtomic), so Claude Code never reads half a file, and before the
 * first change the file as it was is kept beside it (never overwritten later, so a second change
 * can't replace the user's original with a file Terminal-Sessions already edited). A read-only file
 * is refused on every OS: Windows would fail the rename, macOS and Linux would replace it anyway.
 */
import { copyFileSync, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { writeFileAtomic } from './atomic-write';
import type { SettingsChange } from './hook-installer';

/** Appended to the settings file's name for the copy of it kept from before Terminal-Sessions first changed it. */
export const BACKUP_SUFFIX = '.terminal-sessions-backup';

/** Whether the change was made (or wasn't needed), or why the file was left alone. */
export type FileChangeResult = { ok: true } | { ok: false; problem: string };

/** The settings text (null: no file) and the real path it came from, or why it couldn't be read. Never throws. */
export function readSettingsFile(file: string): { ok: true; target: string; text: string | null } | { ok: false; problem: string } {
  try {
    const target = realpathSync(file); // A symlinked settings.json (dotfiles) stays a link to the changed file.
    return { ok: true, target, text: readFileSync(target, 'utf8') };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return { ok: false, problem: `Couldn't read ${file}: ${(error as Error).message}` };
    return { ok: true, target: file, text: null };
  }
}

/** Reads `file` (missing is null), applies `change`, and writes the result if anything changed. Never throws. */
export function changeSettingsFile(file: string, change: (text: string | null) => SettingsChange): FileChangeResult {
  const read = readSettingsFile(file);
  if (!read.ok) return read;
  const { target, text } = read;

  const result = change(text);
  if (result.kind === 'unchanged') return { ok: true };
  if (result.kind === 'unreadable') return { ok: false, problem: `Didn't change ${file}: ${result.reason}. Nothing was written.` };

  try {
    const mode = text === null ? undefined : statSync(target).mode;
    if (mode !== undefined && (mode & 0o222) === 0) return { ok: false, problem: `Didn't change ${file}: it is read-only. Nothing was written.` };
    if (text !== null && !existsSync(target + BACKUP_SUFFIX)) copyFileSync(target, target + BACKUP_SUFFIX);
    writeFileAtomic(target, result.text, mode);
    return { ok: true };
  } catch (error) {
    return refused(file, error);
  }
}

function refused(file: string, error: unknown): { ok: false; problem: string } {
  return { ok: false, problem: `Couldn't change ${file}: ${(error as Error).message}` };
}
