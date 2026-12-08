import type { HooksStatus } from '../shared/ipc';
import { addHooks, hasHooks, hookEntries, moveHooks, removeHooks } from './hook-installer';
import { changeSettingsFile, readSettingsFile } from './hook-settings-file';
import { clearSetting, type Settings } from './settings';

/** What the hook choice works on: the Claude Code settings file, the hook port, and the app's saved choice. */
export interface HookChoiceDeps {
  /** The Claude Code settings file to change (claudeSettingsFile; a temp file in tests). */
  file: string;
  /** The hook port the entries name (settings `hookPort`). */
  port: number;
  /** The choice saved so far; null until the consent screen is answered. */
  saved: boolean | null;
  /** Saves a new choice to the app's settings; false if it couldn't. */
  save(changes: Pick<Settings, 'claudeHooks'>): boolean;
}

/** Shown when the Claude Code settings agree with a choice the app's own settings couldn't keep. */
const UNSAVED = "Couldn't save this choice in Terminal-Sessions' settings; it applies until the app quits.";

/**
 * The user's yes or no to Terminal-Sessions' Claude Code hooks (#7), shared by the first-run consent
 * screen and Settings. The choice is saved only once the Claude Code settings file agrees with it,
 * so a file that can't be changed leaves the choice where it was, with the reason in `problem`.
 * Its status shows what the file holds, read afresh each time, so Settings is right after entries
 * were taken out by hand or by `--remove-hooks` (#47 review).
 */
export function createHookChoice({ file, port, saved, save }: HookChoiceDeps) {
  let on = saved;
  /** Why the start-up move failed, shown until a change goes through. */
  let standing: string | null = null;
  const entries = hookEntries(port);
  /** `on` is whether our entries are in the file; the saved choice when the file can't be read. */
  function status(problem: string | null): HooksStatus {
    const read = readSettingsFile(file);
    return { on: (read.ok ? hasHooks(read.text) : null) ?? on, file, entries, problem };
  }

  /** Notes the choice and saves it; the status says so if it couldn't be saved. */
  function record(next: boolean): HooksStatus {
    on = next;
    return status(save({ claudeHooks: next }) ? null : UNSAVED);
  }

  /** Adds (true) or removes (false) exactly our entries, then saves the choice. */
  function turn(next: boolean): HooksStatus {
    const result = changeSettingsFile(file, next ? (text) => addHooks(text, port) : removeHooks);
    if (!result.ok) return status(result.problem);
    standing = null;
    return record(next);
  }

  return {
    status: () => status(standing),
    turn,
    /**
     * No on the consent screen, or closing it unanswered: takes out any of our entries first (a yes
     * whose choice couldn't be saved, or entries added by hand), so a saved no always means none are
     * there. With none there the file isn't written at all.
     */
    decline: (): HooksStatus => turn(false),
    /** At start, with hooks on: moves the entries to the current port (not back, if removed by hand). */
    refresh(): HooksStatus {
      if (on !== true) return status(null);
      const result = changeSettingsFile(file, (text) => moveHooks(text, port));
      standing = result.ok ? null : result.problem;
      return status(standing);
    },
  };
}

/**
 * `--remove-hooks` (#7, README), what an uninstaller runs: takes our entries out of the Claude Code
 * settings `file`, then clears the saved choice in the app's `settingsFile`, so a reinstall asks
 * again. Exit code 1 and the reason when the file can't be changed (both left as they were) or the
 * choice can't be cleared.
 */
export function removeHooksAndForget(file: string, settingsFile: string): { code: 0 | 1; message: string | null } {
  const result = changeSettingsFile(file, removeHooks);
  if (!result.ok) return { code: 1, message: result.problem };
  if (!clearSetting(settingsFile, 'claudeHooks')) {
    return { code: 1, message: `Removed the hooks from ${file}, but couldn't clear the saved choice in ${settingsFile}.` };
  }
  return { code: 0, message: null };
}
