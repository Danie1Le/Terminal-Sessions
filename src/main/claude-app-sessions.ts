import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * The Claude desktop app's data folders on Windows that may hold its Code sessions' records: the
 * installer's `%APPDATA%\Claude`, and each `%LOCALAPPDATA%\Claude-Data\<package>` of the Store
 * build. TS_CLAUDE_APP_DATA, when set, replaces them all: the seam that points tests at a fixture.
 */
export async function claudeAppDataFolders(env: NodeJS.ProcessEnv): Promise<string[]> {
  if (env.TS_CLAUDE_APP_DATA) return [env.TS_CLAUDE_APP_DATA];
  const folders: string[] = [];
  if (env.APPDATA) folders.push(path.join(env.APPDATA, 'Claude'));
  if (env.LOCALAPPDATA) {
    const store = path.join(env.LOCALAPPDATA, 'Claude-Data');
    const packages = await readdir(store, { withFileTypes: true }).catch(() => []);
    for (const entry of packages) if (entry.isDirectory()) folders.push(path.join(store, entry.name));
  }
  return folders;
}

/** A Code session the Claude app runs, as the app's sidebar names it. */
export interface AppSession {
  title: string;
}

/** Why a session can't be found in the Claude app, as the Peek's composer says it. */
export const NOT_IN_APP = 'This session isn’t in the Claude app’s list';
export const ARCHIVED_IN_APP = 'This session is archived in the Claude app';
export const SHARED_TITLE = 'Another Claude app session has the same name. Rename one in the Claude app to reply from here';

/** One record the app keeps per Code session (`claude-code-sessions/<account>/<org>/local_<id>.json`). */
interface AppSessionRecord {
  title?: unknown;
  cliSessionId?: unknown;
  priorCliSessionIds?: unknown;
  isArchived?: unknown;
}

/**
 * The Claude app's sidebar entry for Claude Code session `cliId`, from the records in `folders`:
 * the one whose current or earlier Claude Code session is `cliId`. A problem instead when there is
 * none, it is archived, or another listed session has the same title, so a reply typed by title
 * could land in the wrong one. Never rejects: unreadable records are skipped.
 */
export async function findAppSession(folders: string[], cliId: string): Promise<AppSession | { problem: string }> {
  const records: AppSessionRecord[] = [];
  for (const folder of folders) {
    const root = path.join(folder, 'claude-code-sessions');
    for (const account of await dirs(root)) {
      for (const org of await dirs(account)) {
        const names = (await readdir(org).catch(() => [])).filter((name) => name.startsWith('local_') && name.endsWith('.json'));
        for (const name of names) {
          const record = await readFile(path.join(org, name), 'utf8')
            .then((raw) => JSON.parse(raw) as AppSessionRecord)
            .catch(() => null);
          if (record !== null && typeof record === 'object') records.push(record);
        }
      }
    }
  }
  // A record whose current Claude Code session is cliId wins over one that only lists it as earlier,
  // whatever folder order found them in.
  const mine =
    records.find((record) => record.cliSessionId === cliId) ??
    records.find((record) => Array.isArray(record.priorCliSessionIds) && record.priorCliSessionIds.includes(cliId));
  if (mine === undefined || typeof mine.title !== 'string' || mine.title.trim() === '') return { problem: NOT_IN_APP };
  if (mine.isArchived === true) return { problem: ARCHIVED_IN_APP };
  // The same session's record in two data folders (installer and Store build) is one session, not a twin.
  const twin = records.some(
    (record) => record !== mine && (typeof mine.cliSessionId !== 'string' || record.cliSessionId !== mine.cliSessionId) && record.isArchived !== true && record.title === mine.title,
  );
  if (twin) return { problem: SHARED_TITLE };
  return { title: mine.title };
}

/** The folders directly in `folder`, as full paths; none when it can't be read. */
async function dirs(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(folder, entry.name));
}
