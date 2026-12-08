/**
 * Applies a hook-installer change (hook-installer.ts) to the Claude Code settings file on disk (#7).
 * The write is atomic (a temporary file beside it, renamed over), so Claude Code never reads half a
 * file, and the file as it was is kept beside it first, so the user can always get it back.
 */
import { copyFileSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { SettingsChange } from './hook-installer';

/** Appended to the settings file's name for the copy kept before each change. */
export const BACKUP_SUFFIX = '.terminal-sessions-backup';

/** Whether the change was made (or wasn't needed), or why the file was left alone. */
export type FileChangeResult = { ok: true } | { ok: false; problem: string };

/** Reads `file` (missing is null), applies `change`, and writes the result if anything changed. Never throws. */
export function changeSettingsFile(file: string, change: (text: string | null) => SettingsChange): FileChangeResult {
  let target = file;
  let text: string | null;
  try {
    target = realpathSync(file); // A symlinked settings.json (dotfiles) stays a link to the changed file.
    text = readFileSync(target, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return refused(file, error);
    text = null;
  }

  const result = change(text);
  if (result.kind === 'unchanged') return { ok: true };
  if (result.kind === 'unreadable') return { ok: false, problem: `Didn't change ${file}: ${result.reason}. Nothing was written.` };

  const temporary = `${target}.terminal-sessions-tmp`;
  try {
    mkdirSync(dirname(target), { recursive: true });
    if (text !== null) copyFileSync(target, target + BACKUP_SUFFIX);
    writeFileSync(temporary, result.text, text === null ? {} : { mode: statSync(target).mode });
    renameSync(temporary, target);
    return { ok: true };
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // Still held open; the settings file itself is untouched either way.
    }
    return refused(file, error);
  }
}

function refused(file: string, error: unknown): FileChangeResult {
  return { ok: false, problem: `Couldn't change ${file}: ${(error as Error).message}` };
}
