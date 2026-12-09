import type { HooksStatus } from '../shared/ipc';
import type { ForwarderCommand } from './hook-forwarder';
import { addHooks, hasOurHook, hookEntries, removeHooks, removeOldHooks, updateHooks } from './hook-installer';
import { changeSettingsFile, readSettingsFile } from './hook-settings-file';
import { clearSetting, type Settings } from './settings';

/** What the hook choice works on: the Claude Code settings file, the forwarder the entries run, and the app's saved choice. */
export interface HookChoiceDeps {
  /** The Claude Code settings file to change (claudeSettingsFile; a temp file in tests). */
  file: string;
  /** The command the entries run: this app as the forwarder (#65). */
  forwarder: ForwarderCommand;
  /** The choice saved so far; null until the consent screen is answered. */
  saved: boolean | null;
  /** Saves a new choice to the app's settings; false if it couldn't. */
  save(changes: Pick<Settings, 'claudeHooks'>): boolean;
  /** Told each time a failed start-up update starts or stops standing (null), so the tray can say so. */
  onStartupProblem?(problem: string | null): void;
  /** Where a start-up change worth knowing about is logged. */
  log?(message: string): void;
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
export function createHookChoice({ file, forwarder, saved, save, onStartupProblem, log = console.info }: HookChoiceDeps) {
  let on = saved;
  /**
   * Why the start-up update (where the app is; an earlier version's http hooks upgraded, or taken
   * out while off) failed, shown in Settings and the tray until a change goes through or the file
   * is fixed by hand.
   */
  let standing: string | null = null;
  const stand = (problem: string | null) => {
    if (problem === standing) return;
    standing = problem;
    onStartupProblem?.(problem);
  };
  const entries = hookEntries(forwarder);

  /**
   * What the file holds now, read without writing: whether any of our entries are there (exactly
   * what removeHooks would take out), or why it can't be read. A failed start-up update no longer
   * matters once, with hooks on, ours already run the app where it now is, or, with hooks off, no
   * earlier version's http hook is left.
   */
  function inFile(): { on: boolean | null; problem: string | null } {
    const read = readSettingsFile(file);
    if (!read.ok) return { on: null, problem: read.problem };
    const ours = removeHooks(read.text);
    if (ours.kind === 'unreadable') return { on: null, problem: `Couldn't read ${file}: ${ours.reason}.` };
    const settled = on === true ? ours.kind === 'changed' && updateHooks(read.text, forwarder).kind === 'unchanged' : removeOldHooks(read.text).kind === 'unchanged';
    if (settled) stand(null);
    return { on: ours.kind === 'changed', problem: null };
  }

  /**
   * `on` is whether our entries are in the file (the saved choice if it can't be read); `problem`
   * is the one given, else a failed start-up update, else why the file can't be read.
   */
  function status(problem: string | null = null): HooksStatus {
    const seen = inFile();
    return { on: seen.on ?? on, file, entries, problem: problem ?? standing ?? seen.problem };
  }

  /** Notes the choice and saves it; the status says so if it couldn't be saved. */
  function record(next: boolean): HooksStatus {
    on = next;
    return status(save({ claudeHooks: next }) ? null : UNSAVED);
  }

  /** Adds (true) or removes (false) exactly our entries, then saves the choice. */
  function turn(next: boolean): HooksStatus {
    const result = changeSettingsFile(file, next ? (text) => addHooks(text, forwarder) : removeHooks);
    if (!result.ok) return status(result.problem);
    stand(null);
    return record(next);
  }

  return {
    status: () => status(),
    /**
     * Whether our SessionStart hook is in the file now (#62): the Peek replies to a session only
     * while it is, so a session opened again in a terminal is heard. Installs from before #62 lack it
     * until hooks are turned off and on again.
     */
    startHooked(): boolean {
      const read = readSettingsFile(file);
      return read.ok && hasOurHook(read.text, 'SessionStart');
    },
    turn,
    /**
     * No on the consent screen, or closing it unanswered: takes out any of our entries first (a yes
     * whose choice couldn't be saved, or entries added by hand), so a saved no always means none are
     * there. With none there the file isn't written at all.
     */
    decline: (): HooksStatus => turn(false),
    /**
     * At start. With hooks on: brings the entries up to date (where the app is; an earlier version's
     * http hooks, #65), in place; not back, if removed by hand. Off or not chosen yet: takes an
     * earlier version's http hooks out, adding nothing, since nothing listens on their port any more
     * (#65). Either way a failure stands until fixed (Settings, tray).
     */
    refresh(): HooksStatus {
      if (on === true) {
        const result = changeSettingsFile(file, (text) => updateHooks(text, forwarder));
        stand(result.ok ? null : result.problem);
        return status();
      }
      let removed = false;
      const result = changeSettingsFile(file, (text) => {
        const change = removeOldHooks(text);
        removed = change.kind === 'changed';
        return change;
      });
      if (!result.ok) {
        stand(`Couldn't check for, or take out, an earlier version's hooks, which send to a port nothing listens on any more: ${result.problem}`);
        return status();
      }
      stand(null);
      if (removed) log(`Took an earlier version's http hooks out of ${file}: Code session Status is off, and nothing listens on their port any more.`);
      return status();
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
