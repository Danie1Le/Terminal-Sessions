import { lstat, rm, unlink } from 'node:fs/promises';
import path from 'node:path';

/** What happened to the old claude.ai data folder. */
export type OldClaudeDataOutcome = 'removed' | 'link removed' | 'absent' | 'not a folder' | 'failed';

/**
 * Deletes `<userData>/Partitions/claude`, where builds before #61 kept the embedded claude.ai's
 * cookies and storage: a sign-in nothing uses any more, left on disk. Only that exact path; every
 * other partition stays. A link there is removed as a link and never followed, and anything that
 * isn't a folder is left alone. Logs a deletion or a failure in one line and never rejects, so the
 * app always starts (#61 ruling). If `Partitions` itself is a link, nothing is touched: a path
 * through it would lead outside userData.
 */
export async function removeOldClaudeData(userData: string, log: Pick<Console, 'info' | 'warn'> = console): Promise<OldClaudeDataOutcome> {
  const partitions = path.join(userData, 'Partitions');
  const folder = path.join(partitions, 'claude');
  try {
    if ((await lstat(partitions).catch(() => null))?.isSymbolicLink()) {
      log.info(`Left the old claude.ai sign-in data alone: ${partitions} is a link.`);
      return 'not a folder';
    }
    const stats = await lstat(folder).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (stats === null) return 'absent';
    // A junction reads as a link too; unlink takes away the link alone.
    if (stats.isSymbolicLink()) {
      await unlink(folder);
      log.info(`Removed the link left at ${folder} by the old claude.ai view (what it pointed to is untouched).`);
      return 'link removed';
    }
    if (!stats.isDirectory()) return 'not a folder';
    await rm(folder, { recursive: true });
    log.info(`Removed the old claude.ai sign-in data at ${folder}.`);
    return 'removed';
  } catch (error) {
    log.warn(`Could not remove the old claude.ai sign-in data at ${folder}:`, error);
    return 'failed';
  }
}
