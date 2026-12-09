import { realpathSync, statSync } from 'node:fs';
import { FOLDER_GONE } from '../providers/claude-code-runner';

/** What a folder that isn't a plain one on this computer gets. */
const NOT_LOCAL = 'Choose a folder on this computer, not a network or device path';
/** Longer than any real folder path (Windows' long paths stop at 32 767 UTF-16 units; most at 260). */
export const MAX_PATH = 4_096;

/** How the disk is asked about a folder; the real one by default, a test's own otherwise. */
export interface FolderLook {
  isDirectory(path: string): boolean;
  /** Where `path` really leads, links and mapped drives followed (Windows: a mapped network drive comes back as its UNC path). */
  realpath(path: string): string;
}

const disk: FolderLook = {
  isDirectory: (path) => statSync(path).isDirectory(),
  realpath: (path) => realpathSync.native(path),
};

/**
 * Whether `path`, written as `platform` writes paths, is a plain absolute local path: on Windows a
 * drive letter, a colon and a backslash (`C:\`), so never a UNC share (`\\server\share`), a device
 * path (`\\?\`, `\\.\`), a drive-relative `C:work` or a rootless `\work`; elsewhere a single leading
 * slash, never `//`. No NUL, nothing absurdly long.
 */
function plainLocal(path: string, platform: NodeJS.Platform): boolean {
  if (path.length > MAX_PATH || path.includes('\0')) return false;
  return platform === 'win32' ? /^[A-Za-z]:\\/.test(path) : path.startsWith('/') && !path.startsWith('//');
}

/**
 * Why `path` can't be the folder a new session starts in (#64), or null when it can: an existing
 * folder on this computer, by its path and by where it really leads. A network share is refused even
 * reached through a mapped drive or a link; a share mounted as a local folder (macOS /Volumes) can't
 * be told apart and is taken. Checked again at each start: a folder can go meanwhile.
 */
export function folderProblem(path: unknown, platform: NodeJS.Platform, look: FolderLook = disk): string | null {
  if (typeof path !== 'string' || !plainLocal(path, platform)) return NOT_LOCAL;
  try {
    if (!look.isDirectory(path)) return FOLDER_GONE;
    return plainLocal(look.realpath(path), platform) ? null : NOT_LOCAL;
  } catch {
    return FOLDER_GONE;
  }
}
