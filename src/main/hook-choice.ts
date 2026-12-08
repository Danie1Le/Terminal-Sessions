import type { HooksStatus } from '../shared/ipc';
import { addHooks, hookEntries, removeHooks } from './hook-installer';
import { changeSettingsFile } from './hook-settings-file';
import type { Settings } from './settings';

/** What the hook choice works on: the Claude Code settings file, the hook port, and the app's saved choice. */
export interface HookChoiceDeps {
  /** The Claude Code settings file to change (claudeSettingsFile; a temp file in tests). */
  file: string;
  port: number;
  saved: boolean | null;
  save(changes: Pick<Settings, 'claudeHooks'>): void;
}

/**
 * The user's yes or no to Terminal-Sessions' Claude Code hooks (#7), shared by the first-run consent
 * screen and Settings. The choice is saved only once the Claude Code settings file agrees with it,
 * so a file that can't be changed leaves the choice where it was, with the reason in `problem`.
 */
export function createHookChoice({ file, port, saved, save }: HookChoiceDeps) {
  let on = saved;
  const entries = JSON.stringify({ hooks: hookEntries(port) }, null, 2);
  const status = (problem: string | null = null): HooksStatus => ({ on, file, entries, problem });

  /** Saves `next` as the choice. */
  function record(next: boolean) {
    on = next;
    save({ claudeHooks: next });
  }

  return {
    status: () => status(),
    /** Adds (true) or removes (false) exactly our entries, then saves the choice. */
    turn(next: boolean): HooksStatus {
      const result = changeSettingsFile(file, next ? (text) => addHooks(text, port) : removeHooks);
      if (!result.ok) return status(result.problem);
      record(next);
      return status();
    },
    /** No on the consent screen: saved, and the Claude Code settings are not touched at all. */
    decline(): HooksStatus {
      record(false);
      return status();
    },
    /** At start, with hooks on: brings the entries to the current port (and back, if removed by hand). */
    refresh(): HooksStatus {
      if (on !== true) return status();
      const result = changeSettingsFile(file, (text) => addHooks(text, port));
      return status(result.ok ? null : result.problem);
    },
  };
}
