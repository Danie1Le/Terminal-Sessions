import type { HooksStatus } from '../shared/ipc';
import { INSTALLED_HOOK_EVENTS } from './hook-adapter';
import { CODEX_HOOK_EVENTS, removeCodexHooks } from './codex-hooks';
import { removeHooks, type HookInstaller } from './hook-installer';
import { changeSettingsFile, readSettingsFile } from './hook-settings-file';
import { syncLoginItem, type LoginItemHost } from './login-item';
import { clearSetting, writeSettings, type Settings } from './settings';

/** Where one Provider's hooks choice is kept in the app's settings, and what a yes saved with no event list covered. */
export interface SavedChoice {
  on: 'claudeHooks' | 'codexHooks';
  events: 'claudeHookEvents' | 'codexHookEvents';
  /** The events a yes saved with no list covered. */
  before: readonly string[];
}

/** The events a yes from before #62 covered: every one installed then (SessionStart came with #62, PermissionRequest with #63). */
const EVENTS_BEFORE_62: readonly string[] = INSTALLED_HOOK_EVENTS.filter((event) => event !== 'SessionStart' && event !== 'PermissionRequest');

/** The Claude Code hooks choice (#7). */
export const CLAUDE_CHOICE: SavedChoice = { on: 'claudeHooks', events: 'claudeHookEvents', before: EVENTS_BEFORE_62 };
/** The Codex hooks choice (#149): every yes saved its events. */
export const CODEX_CHOICE: SavedChoice = { on: 'codexHooks', events: 'codexHookEvents', before: CODEX_HOOK_EVENTS };

/** What the hook choice works on: one Provider's hooks file, what goes in it, and the app's saved choice. */
export interface HookChoiceDeps {
  /** The hooks file to change: Claude Code's settings (claudeSettingsFile) or Codex's hooks.json (#149); a temp file in tests. */
  file: string;
  /** What goes in it, running this app as the forwarder (#65): claudeInstaller or codexInstaller. */
  installer: HookInstaller;
  /** Where the choice is saved: CLAUDE_CHOICE or CODEX_CHOICE, so one Provider's answer never lands on the other's. */
  keys: SavedChoice;
  /** The choice saved so far; null until the consent screen is answered. */
  saved: boolean | null;
  /** The hook events the saved yes covered (the setting at `keys.events`); null: a yes saved with no list (`keys.before`). */
  savedEvents?: string[] | null;
  /** Saves a new choice to the app's settings; false if it couldn't. */
  save(changes: Partial<Pick<Settings, SavedChoice['on'] | SavedChoice['events']>>): boolean;
  /** Told each time a failed start-up update starts or stops standing (null), so the tray can say so. */
  onStartupProblem?(problem: string | null): void;
  /** Told when the start-up update rewrote our entries, which Codex then runs only once trusted again (#149). */
  onUpdated?(): void;
  /** Where a start-up change worth knowing about is logged. */
  log?(message: string): void;
}

/**
 * Why the consent window is open (#137): the first-run question at start, a newer version's events
 * at start (#62), or the Peek's Turn on hooks button. It decides what Add does and what closing means.
 */
export type ConsentAsk = 'first-run' | 'new-events' | 'peek';

/** Shown when the Provider's hooks file agrees with a choice the app's own settings couldn't keep. */
const UNSAVED = "Couldn't save this choice in Terminal-Sessions' settings; it applies until the app quits.";

/**
 * The user's yes or no to one Provider's Terminal-Sessions hooks: Claude Code's (#7) or Codex's
 * (#149), shared by the first-run consent screen and Settings. The choice is saved only once the
 * Provider's hooks file agrees with it, so a file that can't be changed leaves the choice where it
 * was, with the reason in `problem`.
 * Its status shows what the file holds, read afresh each time, so Settings is right after entries
 * were taken out by hand or by `--remove-hooks` (#47 review).
 */
export function createHookChoice({ file, installer, keys, saved, savedEvents = null, save, onStartupProblem, onUpdated, log = console.info }: HookChoiceDeps) {
  let on = saved;
  let agreed = savedEvents ?? keys.before;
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
  const entries = installer.entries;

  /**
   * What the file holds now, read without writing: whether any of our entries are there (exactly
   * what removeHooks would take out), or why it can't be read. A failed start-up update no longer
   * matters once, with hooks on, ours already run the app where it now is, or, with hooks off, no
   * earlier version's http hook is left.
   */
  function inFile(): { on: boolean | null; problem: string | null } {
    const read = readSettingsFile(file);
    if (!read.ok) return { on: null, problem: read.problem };
    const ours = installer.remove(read.text);
    if (ours.kind === 'unreadable') return { on: null, problem: `Couldn't read ${file}: ${ours.reason}.` };
    const settled = on === true ? ours.kind === 'changed' && installer.update(read.text).kind === 'unchanged' : installer.removeOld(read.text).kind === 'unchanged';
    if (settled) stand(null);
    return { on: ours.kind === 'changed', problem: null };
  }

  /**
   * `on` is whether our entries are in the file (the saved choice if it can't be read); `problem`
   * is the one given, else a failed start-up update, else why the file can't be read.
   */
  function status(problem: string | null = null): HooksStatus {
    const seen = inFile();
    const added = newEvents();
    const newEntries = added.length > 0 ? Object.fromEntries(added.map((event) => [event, entries[event]])) : null;
    return { on: seen.on ?? on, file, entries, newEntries, problem: problem ?? standing ?? seen.problem };
  }

  /**
   * With hooks on, the events this version installs that the saved yes didn't cover and the file
   * doesn't hold already (#62), in install order: what the consent screen asks about on its own.
   * None when the file can't be read, as nothing could be added to it.
   */
  function newEvents(): string[] {
    if (on !== true) return [];
    const read = readSettingsFile(file);
    // None of ours left (taken out by hand, #7): those stay out, so nothing is asked either.
    if (!read.ok || installer.remove(read.text).kind !== 'changed') return [];
    return installer.events.filter((event) => !agreed.includes(event) && !installer.has(read.text, event));
  }

  /** Notes the choice and saves it; the status says so if it couldn't be saved. */
  function record(next: boolean): HooksStatus {
    on = next;
    if (next) agreed = [...installer.events];
    return status(save(next ? { [keys.on]: true, [keys.events]: [...installer.events] } : { [keys.on]: false }) ? null : UNSAVED);
  }

  /** Adds (true) or removes (false) exactly our entries, then saves the choice. */
  function turn(next: boolean): HooksStatus {
    const result = changeSettingsFile(file, next ? (text) => installer.add(text) : installer.remove);
    if (!result.ok) return status(result.problem);
    stand(null);
    return record(next);
  }

  return {
    status: () => status(),
    /**
     * Whether our SessionStart hook is in the file now (#62): the Peek replies to a session only
     * while it is, so a session opened again in a terminal is heard. Installs from before #62 lack it
     * until the user adds it when asked at start (or turns hooks off and on).
     */
    startHooked(): boolean {
      const read = readSettingsFile(file);
      return read.ok && installer.has(read.text, 'SessionStart');
    },
    turn,
    newEvents,
    /**
     * Yes to a newer version's events (#62): adds just those (the rest stay as they are), the same
     * way and with the same backup as a first yes, then saves that the yes covers every event.
     */
    addNew(): HooksStatus {
      const adding = newEvents();
      const result = changeSettingsFile(file, (text) => installer.add(text, adding));
      if (!result.ok) return status(result.problem);
      agreed = [...installer.events];
      return status(save({ [keys.events]: [...installer.events] }) ? null : UNSAVED);
    },
    /**
     * No on the consent screen, or closing it unanswered: takes out any of our entries first (a yes
     * whose choice couldn't be saved, or entries added by hand), so a saved no always means none are
     * there. With none there the file isn't written at all.
     */
    decline: (): HooksStatus => turn(false),
    /**
     * The consent window closed unanswered (#137 ruling): a close never takes hooks out. Only the
     * first-run question with none of ours in the file counts it as Don't add, which saves the no,
     * so it isn't asked at every start, and writes nothing to the file. Opened from the Peek, on
     * newer events, with ours there or a file it can't read: no answer, nothing written or saved
     * (null). Asked from the Peek or not, an explicit Don't add still takes ours out (decline).
     */
    closedUnanswered(asked: ConsentAsk): HooksStatus | null {
      if (asked !== 'first-run' || inFile().on !== false) return null;
      return turn(false);
    },
    /**
     * At start. With hooks on: brings the entries up to date (where the app is; an earlier version's
     * http hooks, #65), in place; not back, if removed by hand. Off or not chosen yet: takes an
     * earlier version's http hooks out, adding nothing, since nothing listens on their port any more
     * (#65). Either way a failure stands until fixed (Settings, tray).
     */
    refresh(): HooksStatus {
      if (on === true) {
        let updated = false;
        const result = changeSettingsFile(file, (text) => {
          const change = installer.update(text);
          updated = change.kind === 'changed';
          return change;
        });
        stand(result.ok ? null : result.problem);
        if (result.ok && updated) onUpdated?.();
        return status();
      }
      let removed = false;
      const result = changeSettingsFile(file, (text) => {
        const change = installer.removeOld(text);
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
 * settings `file` and, if given, Codex's `codexFile` (#149), then clears each saved choice in the
 * app's `settingsFile`, so a reinstall asks again. Each file goes on its own: one that can't be
 * changed is left as it was, with its choice, and doesn't stop the other. Exit code 1 and the
 * reasons when a file can't be changed or a choice can't be cleared.
 * With `app` given it also turns launch at login off (#161), so removing the app leaves nothing
 * registered: the OS login item if one is, and the saved choice, so a later start doesn't register
 * it again. A login item that can't be unregistered, or a choice that can't be saved (settings.json isn't a JSON object,
 * say), is reported but is not a failure of the hooks: the exit code stays 0.
 */
export function removeHooksAndForget(
  file: string,
  settingsFile: string,
  codexFile?: string,
  app?: LoginItemHost,
): { code: 0 | 1; message: string | null } {
  const jobs = [
    { file, remove: removeHooks, keys: CLAUDE_CHOICE },
    ...(codexFile === undefined ? [] : [{ file: codexFile, remove: removeCodexHooks, keys: CODEX_CHOICE }]),
  ];
  const problems = jobs.flatMap(({ file, remove, keys }) => {
    const result = changeSettingsFile(file, remove);
    if (!result.ok) return [result.problem];
    if ([keys.on, keys.events].every((key) => clearSetting(settingsFile, key))) return [];
    return [`Removed the hooks from ${file}, but couldn't clear the saved choice in ${settingsFile}.`];
  });
  const notes: string[] = [];
  if (app) {
    try {
      syncLoginItem(false, app);
    } catch (error) {
      notes.push(`Couldn't remove the login item: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!writeSettings(settingsFile, { launchAtLogin: false })) notes.push(`Couldn't save launch at login as off in ${settingsFile}.`);
  }
  const message = [...problems, ...notes].join('\n');
  return { code: problems.length ? 1 : 0, message: message || null };
}
