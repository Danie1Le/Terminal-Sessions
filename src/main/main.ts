import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { app, dialog, globalShortcut, nativeTheme, screen, shell } from 'electron';
import { createOverlay, transcriptStatus, type OverlayEvent } from '../overlay/overlay';
import { claudeConfigDir, createClaudeCodeProvider } from '../providers/claude-code';
import { codexHome, createCodexProvider } from '../providers/codex';
import { createProviderSet } from '../providers/provider-set';
import { IPC, type CodexTrustWhy, type FolderChoice, type HotkeyStatus, type PageRect, type ReplyUpdate, type Started } from '../shared/ipc';
import type { SessionSummary, ThreadItem } from '../providers/provider';
import { isApprovalChoice } from '../shared/approval';
import { isSessionId } from '../shared/session-id';
import { isTheme } from '../shared/themes';
import { openClaudeApp } from './claude-app';
import { claudeAppDataFolders, findAppChat } from './claude-app-sessions';
import { claudeAppTarget, typeIntoApp } from './app-typing';
import { watchDisplays } from './display-events';
import { quitOnStopSignal } from './stop-signals';
import { moveOverlay, replaceOverlay } from './edge-move';
import { folderProblem, normalFolder } from './folder-choice';
import { createApprovals } from './approvals';
import { approvalWiring } from './approval-wiring';
import { codexHooksFile, codexInstaller } from './codex-hooks';
import { CLAUDE_CHOICE, CODEX_CHOICE, createHookChoice, removeHooksAndForget, type ConsentAsk } from './hook-choice';
import { claudeInstaller, claudeSettingsFile } from './hook-installer';
import { startHookChannel, type HookChannel } from './hook-channel';
import { forwarderCommand, HOOK_FLAG, runForwarder } from './hook-forwarder';
import { chooseHotkey, createHotkey, resumeHotkey } from './hotkey';
import { createIndicatorWindow } from './indicator-window';
import { handleFrom, isBoolean, isNewSession, isReply, isUndefined, onRectFrom, onSignalFrom, onValidFrom } from './ipc-input';
import { createLocalWindow } from './local-window';
import { syncLoginItem } from './login-item';
import { removeOldClaudeData } from './old-claude-data';
import { appAppearance } from './peek-look';
import { createPeekRuns } from './peek-runs';
import { createPeekWindow } from './peek-window';
import { placement, type Edge } from './placement';
import { clickCaptureChange, pointerEvents, pointerRegions, type PointerRegions } from './pointer-regions';
import { createReplyHolds } from './reply-holds';
import { isHotkeyText, readSettings, writeSettings } from './settings';
import { createTray, type AppTray } from './tray';

/**
 * How often the cursor is hit-tested against the overlay. Keep it well under PEEK_CLOSE_GRACE_MS
 * (overlay.ts), or moving from the Indicator into the Peek can close it before a sample sees the
 * pointer arrive.
 */
const POINTER_POLL_MS = 50;

/**
 * Run with this to take Terminal-Sessions' hooks out of the user's Claude Code settings and Codex's hooks.json, turn launch at login off, and quit
 * (#7, README): what an uninstaller runs, or the user before deleting the app.
 */
const REMOVE_HOOKS_FLAG = '--remove-hooks';

/** What a reply refused for a session some process holds says (#62): resuming it would fork its transcript. */
const HELD = 'This session is open somewhere else, so reply there or in the Claude app';
const BUSY = 'A reply to this session is still running';
/** What a start says before a folder is chosen (#64). */
const NO_FOLDER = 'Choose a folder for the session first';

// Module scope keeps the tray alive for the app's lifetime.
let tray: AppTray | undefined;

const appSettingsFile = () => path.join(app.getPath('userData'), 'settings.json');

// A Claude Code or Codex hook ran this executable as the forwarder (#65, #149, ADR 0003): pass the event on and
// exit 0, before anything else starts (no lock, no windows, no tray).
if (process.argv.includes(HOOK_FLAG)) {
  void runForwarder(process.argv).finally(() => app.exit(0));
} else if (process.argv.includes(REMOVE_HOOKS_FLAG)) {
  // After ready: the login item is read and written through `app`, which macOS only answers once the app is ready.
  void app.whenReady().then(() => {
    const { code, message } = removeHooksAndForget(claudeSettingsFile(process.env, homedir()), appSettingsFile(), codexHooksFile(process.env, homedir()), app);
    if (message) console.error(message);
    app.exit(code);
  }).catch((error) => {
    // A throw must still end the process (the uninstaller waits for it): exit 1 with the reason.
    console.error(error instanceof Error ? error.message : String(error));
    app.exit(1);
  });
}
// One copy at a time (#10): a manual start while the login item's copy runs would add a second
// Indicator and tray icon. The second launch quits at once; the running copy carries on.
else if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(() => {
  app.dock?.hide();
  // Builds before #61 left the embedded claude.ai's sign-in on disk; nothing uses it now.
  void removeOldClaudeData(app.getPath('userData'));
  const settingsFile = appSettingsFile();
  const settings = readSettings(settingsFile);
  syncLoginItem(settings.launchAtLogin, app);
  // The Theme the Peek, the Done card and Settings draw in (#59): each window starts in it, and a
  // pick in Settings goes to each of them at once (not the consent window), and is saved.
  let theme = settings.theme;
  // macOS: the Peek's blur follows the app's appearance, so the app takes the Theme's scheme (#160).
  nativeTheme.themeSource = appAppearance(process.platform, theme);
  // Closing Settings mid-recording gives the hotkey back its chord.
  const settingsWindow = createLocalWindow(
    { page: 'settings.html', preload: 'settings-preload.js', title: 'Terminal-Sessions Settings', width: 420, height: 680, theme: () => theme },
    () => endRecording(),
  );
  handleFrom(IPC.chooseTheme, settingsWindow.isPage, isTheme, (chosen) => {
    theme = chosen;
    // Created below; a pick can only come once Settings is open, after they are.
    indicator.webContents.send(IPC.theme, chosen);
    peek.webContents.send(IPC.theme, chosen);
    nativeTheme.themeSource = appAppearance(process.platform, chosen);
    settingsWindow.send(IPC.theme, chosen);
    writeSettings(settingsFile, { theme: chosen });
  });
  tray = createTray(settings, {
    onEdgeChosen: moveToEdge,
    onLaunchAtLoginChosen: (launchAtLogin) => {
      writeSettings(settingsFile, { launchAtLogin });
      syncLoginItem(launchAtLogin, app);
    },
    onSettingsChosen: settingsWindow.open,
  });

  /** Where the windows are and the pointer is hit-tested: one placement, so they never disagree. */
  let layout = placement(settings.edge, screen.getPrimaryDisplay().workArea);
  const indicator = createIndicatorWindow(layout, theme);
  // Monotonic, so a system clock change can't stretch or skip the auto-hide.
  const clock = performance;
  const overlay = createOverlay(clock);
  const peek = createPeekWindow(layout, dispatch, theme);
  let wakeTimer: NodeJS.Timeout | undefined;
  let hookChannel: HookChannel | undefined;
  // The windows are destroyed while the app quits; nothing may draw into or measure them after.
  let quitting = false;
  app.on('before-quit', () => {
    quitting = true;
    tray?.destroy();
    approvals.clear(); // Each waiting hook gets no decision: the terminal asks as usual.
    hookChannel?.close();
    stopWatchingSessions();
    stopReplies.abort();
    clearInterval(pointerPoll);
    clearTimeout(wakeTimer);
  });
  // Ctrl-C or a kill is a quit, so an open consent window counts it as no answer (#53).
  quitOnStopSignal(process, () => app.quit());

  // The Session list (#56): this computer's Code sessions, from each Provider's own files
  // (read-only), redrawn whenever they change, and the Status their files show for sessions no
  // hook reports (#60). Only the newest answer is drawn, so a slow read can't overwrite a newer one.
  // The Provider set (#132) sends each session's thread, reply and start to the Provider that owns it.
  const stopReplies = new AbortController();
  // Codex (#133) only lists its Code sessions and shows their Threads: no reply, start or Approval yet (ADR 0004).
  const providers = createProviderSet([
    createClaudeCodeProvider(claudeConfigDir(process.env, homedir()), { signal: stopReplies.signal, typesIntoApp: process.platform === 'win32' && process.env.TS_APP_TYPING !== '0' }),
    createCodexProvider(codexHome(process.env, homedir())),
  ]);
  /** The Session list as last drawn. */
  let listed: SessionSummary[] = [];
  /** Reads the Session list again and draws it (the Providers answer lists in the order asked). */
  const refreshSessions = () =>
    providers.list().then((sessions) => {
      if (quitting) return;
      listed = sessions;
      peek.showSessions(sessions);
      dispatch({ type: 'transcripts', sessions: sessions.map((session) => transcriptStatus(session, Date.now(), clock.now())) });
    });
  const stopWatchingSessions = providers.watch(() => void refreshSessions());
  // Opening a session in the Peek reads its Done (#60).
  handleFrom(IPC.read, peek.isPage, isSessionId, (id) => dispatch({ type: 'sessionRead', id }));
  // The thread view (#58), and Open Claude, which only ever opens one fixed link (claude-app.ts).
  handleFrom(IPC.thread, peek.isPage, isSessionId, (id) => {
    checkStartHook(); // The thread shows a composer or Open Claude by it.
    return providers.thread(id);
  });

  // Replies from the Peek's composer (#62): only to a session no process holds (its newest hook
  // event was SessionEnd), which its Provider sends (Claude Code: `claude -p --resume`), one at a
  // time. Main's check lets a Provider whose tool refuses a held session itself (guardsResume)
  // skip the SessionEnd (#132); the page's composer still waits for Released until such a Provider
  // can reply (research 0004, ticket 4). A session the Claude app runs is typed into the app
  // instead (app-typing.ts, Windows): the app holds it for as long as it is open.
  // The page hears each step as it streams, then Done or Failed. A draft holds the Peek open.
  /** The sessions a reply or a start runs for now, and whether another process opened one meanwhile. */
  const replying = createReplyHolds();
  /** Tells the page how the run for session `id` goes (#62). */
  const updateRun = (id: string, state: ReplyUpdate['state'], items: ThreadItem[] = [], problem: string | null = null) => {
    if (!quitting) peek.webContents.send(IPC.reply, { id, state, items, problem } satisfies ReplyUpdate);
  };
  const runs = createPeekRuns({
    holds: replying,
    update: ({ id, state, items, problem }) => updateRun(id, state, items, problem),
    relist: () => refreshSessions().then(() => listed),
    ended: (id, held) => {
      if (!quitting) dispatch({ type: 'replyEnded', id, held });
    },
  });
  /** The sessions a reply is being typed into the Claude app for now (app-typing.ts). */
  const typing = new Set<string>();
  handleFrom(IPC.send, peek.isPage, isReply, ({ id, text }) => {
    checkStartHook();
    if (replying.running(id) || typing.has(id)) return updateRun(id, 'failed', [], BUSY);
    // A session the Claude app runs: typed into the app's message box, never sent beside it.
    if (listed.find((session) => session.id === id)?.appReply) {
      typing.add(id);
      updateRun(id, 'working');
      void replyInClaudeApp(id, text).then((problem) => {
        typing.delete(id);
        updateRun(id, problem === null ? 'done' : 'failed', [], problem);
      });
      return;
    }
    if (providers.held(id, overlay.view().released)) return updateRun(id, 'failed', [], HELD);
    void runs.reply(id, (onSteps, marker) => providers.send(id, text, onSteps, marker));
  });

  // New sessions from the Peek (#64 ruling): one headless `claude -p` turn in a folder the user
  // picked in the system's folder dialog (the page never names one), under a fresh id of ours. It
  // is listed as Working at once and streams as a reply does; once it ends no process holds it, so
  // the composer continues it. A start that wrote no transcript leaves no row.
  /** The folder the next new session starts in: the last one picked, kept across restarts. */
  let folder = normalFolder(settings.lastFolder, process.platform); // Hand-edited, it may read otherwise.
  const folderNow = (): FolderChoice => ({ folder: folder !== null && folderProblem(folder, process.platform) === null ? folder : null, problem: null });
  handleFrom(IPC.folder, peek.isPage, isUndefined, folderNow);
  handleFrom(IPC.chooseFolder, peek.isPage, isUndefined, async (): Promise<FolderChoice> => {
    const { canceled, filePaths } = await dialog.showOpenDialog(peek.window, {
      title: 'Choose a project folder',
      defaultPath: folderNow().folder ?? undefined,
      properties: ['openDirectory', 'dontAddToRecent'],
    });
    if (canceled || filePaths.length !== 1) return folderNow();
    const picked = normalFolder(filePaths[0], process.platform);
    const problem = folderProblem(picked, process.platform);
    if (problem !== null) return { ...folderNow(), problem };
    folder = picked;
    writeSettings(settingsFile, { lastFolder: folder });
    return folderNow();
  });
  handleFrom(IPC.start, peek.isPage, isNewSession, async ({ text }): Promise<Started> => {
    checkStartHook();
    const cwd = folder;
    const problem = cwd === null ? NO_FOLDER : folderProblem(cwd, process.platform);
    if (cwd === null || problem !== null) return { id: null, problem };
    const id = randomUUID();
    return runs.start(id, (onSteps, marker) => providers.start(id, cwd, text, onSteps, marker));
  });
  onValidFrom(IPC.draft, peek.webContents, isBoolean, (held) => dispatch({ type: 'draftChanged', empty: !held }));
  handleFrom(IPC.openClaude, peek.isPage, isUndefined, () => openClaudeApp((url) => shell.openExternal(url)));

  // Approvals answered from the Peek (#63, ADR 0003): each one a blocking PermissionRequest hook of a
  // session run in a terminal sent, held while its forwarder waits. The page gets the list each time
  // it changes, and sends back an answer only from a click; each one-time id takes one answer.
  const approvals = createApprovals({ onChange: () => !quitting && peek.showApprovals(approvals.list()) });
  const approvalHooks = approvalWiring({ approvals, listed: () => listed, providerOf: providers.providerOf, dispatch });
  handleFrom(IPC.answer, peek.isPage, isApprovalChoice, approvalHooks.answer);

  /** Feeds one event to the state machine and draws the result. */
  function dispatch(event: OverlayEvent) {
    if (!replying.heard(event)) return; // A finished reply's late hook: its Working is gone already.
    overlay.dispatch(event);
    render();
  }

  /** Sends the current view and arms one timer for the next time-driven change. */
  function render() {
    if (quitting) return; // e.g. the Peek reporting blur as it closes.
    const view = overlay.view();
    indicator.webContents.send(IPC.view, view);
    peek.render(view);
    clearTimeout(wakeTimer);
    const wakeAt = overlay.nextWakeAt();
    if (wakeAt === null) return;
    wakeTimer = setTimeout(() => dispatch({ type: 'tick' }), wakeAt - clock.now());
  }

  /** The steps of re-placing the overlay on an edge of the primary display, shared by both callers. */
  const replaceSteps = {
    placeIndicator: (edge: Edge) => {
      layout = placement(edge, screen.getPrimaryDisplay().workArea);
      indicatorRect = null; // Stale until the page reports where the dots now are.
      indicator.place(layout);
    },
    announce: () => dispatch({ type: 'edgeChanged' }),
    placePeek: () => peek.place(layout),
  };

  /** Moves the overlay to the edge chosen in the tray, at once, and remembers it (#18). */
  function moveToEdge(edge: Edge) {
    moveOverlay(layout.edge, edge, { ...replaceSteps, save: (edge) => writeSettings(settingsFile, { edge }) });
  }

  // Keeps the overlay on the primary display's chosen edge when displays change (#10): docking, a
  // resolution or scaling change or a new primary display. An open Peek closes first, as on an edge
  // move. A change to the work area alone (the Dock, menu bar or taskbar, moved or resized) moves
  // both windows in place and leaves an open Peek open: the macOS Dock resizes whenever an app with a
  // Dock icon starts or quits, which closed the Peek under the user's pointer (#155). The Indicator's
  // hit area stays known: its page reports where the dots went after the move.
  watchDisplays(screen, (workAreaOnly) => {
    if (quitting) return;
    if (!workAreaOnly) return replaceOverlay(layout.edge, replaceSteps);
    layout = placement(layout.edge, screen.getPrimaryDisplay().workArea);
    indicator.place(layout);
    peek.place(layout);
  });

  // Messages sent before the page loads are dropped: once it has, tell it its edge, then draw, so
  // it knows which side to draw against before it first shows the Indicator.
  indicator.webContents.on('did-finish-load', () => {
    indicator.place(layout);
    render();
  });

  // Status from this computer's Code sessions: Claude Code command hooks run the forwarder, which
  // sends what Status needs over the hook channel (#65, README). Without the channel, everything
  // else still works; the tray says why the dots never change. Nothing else can be listening in its
  // place: the forwarder seals every message with this start's key.
  const channelFolder = path.join(app.getPath('userData'), 'hook-channel');
  startHookChannel(channelFolder, approvalHooks.onEvent, approvalHooks.onApproval).then(
    (channel) => (quitting ? channel.close() : (hookChannel = channel)),
    (error: Error) => {
      console.warn('Could not open the Claude Code hook channel:', error);
      if (quitting) return; // The tray is already destroyed.
      tray?.setNote('hooks', 'Code session Status off: its hook channel couldn’t open');
    },
  );

  // The global hotkey opens the Peek focused from any app (#5). A chord another app holds leaves
  // the app working without one, and the tray says so; Settings can pick another.
  const hotkey = createHotkey(globalShortcut, () => {
    dispatch({ type: 'hotkeyPressed' });
    peek.focus(); // The Peek the dispatch showed; nothing if it closed it.
  });
  const hotkeyNote = (note: string | null) => tray?.setNote('hotkey', note);
  const tryHotkey = (accelerator: string) => chooseHotkey(hotkey, accelerator, process.platform, hotkeyNote);
  let hotkeyStatus: HotkeyStatus = tryHotkey(settings.hotkey);
  /** Ends a recording that chose nothing; another app may have taken the chord meanwhile. */
  function endRecording() {
    return (hotkeyStatus = resumeHotkey(hotkey, hotkeyStatus, process.platform, hotkeyNote));
  }
  handleFrom(IPC.hotkeyStatus, settingsWindow.isPage, isUndefined, () => hotkeyStatus);
  handleFrom(IPC.chooseHotkey, settingsWindow.isPage, isHotkeyText, (accelerator) => {
    hotkeyStatus = tryHotkey(accelerator);
    if (hotkeyStatus.problem === null) writeSettings(settingsFile, { hotkey: accelerator });
    return hotkeyStatus;
  });
  handleFrom(IPC.recordingHotkey, settingsWindow.isPage, isBoolean, (recording) => {
    if (!recording) return endRecording();
    hotkey.pause();
    return hotkeyStatus;
  });
  // Claude Code hooks (#7): asked about once, on first run, showing exactly what would be added;
  // changed from Settings after. While on, each start brings them up to date in place (where this
  // executable is; an earlier version's http hooks, #65). The file is the user's global Claude Code
  // settings (CLAUDE_CONFIG_DIR, as Claude Code reads it). From a checkout, Electron runs this script.
  const forwarder = forwarderCommand(process.execPath, process.defaultApp ? __filename : null, channelFolder);
  const hookChoice = createHookChoice({
    file: claudeSettingsFile(process.env, homedir()),
    installer: claudeInstaller(forwarder),
    keys: CLAUDE_CHOICE,
    saved: settings.claudeHooks,
    savedEvents: settings.claudeHookEvents,
    save: (changes) => writeSettings(settingsFile, changes),
    // Settings shows the reason; the tray makes sure it's seen without opening Settings.
    onStartupProblem: (problem) => tray?.setNote('hookSettings', problem && 'Code session hooks: couldn’t update your Claude Code settings (see Settings)'),
  });
  // Codex hooks (#149) in its hooks.json (CODEX_HOME, as Codex reads it), the same way: asked about
  // once, beside the Claude Code question, changed from Settings after, brought up to date at start.
  // Codex runs them only once the user trusts them there; the app never writes that trust.
  /** Whether this start rewrote our Codex hooks (the app moved or was updated): the consent window then says to trust them again. */
  let codexRewritten = false;
  const codexChoice = createHookChoice({
    file: codexHooksFile(process.env, homedir()),
    installer: codexInstaller(forwarder),
    keys: CODEX_CHOICE,
    saved: settings.codexHooks,
    savedEvents: settings.codexHookEvents,
    save: (changes) => writeSettings(settingsFile, changes),
    onStartupProblem: (problem) => tray?.setNote('codexHookSettings', problem && 'Codex hooks: couldn’t update your Codex hooks.json (see Settings)'),
    // Codex trusts a hook by its hash: one rewritten for where the app is now runs only once trusted again.
    onUpdated: () => (codexRewritten = true),
  });
  // Asked about on first run (closing it unanswered, or Esc, is Don't add so it isn't asked again
  // at every login, but only while none of ours are in the file: a close never takes hooks out,
  // #137 ruling), on a newer version's events (#62: Add adds just those; Not now or closing it
  // changes nothing and asks again next start), or from the Peek's foot (#137: closing it changes
  // nothing). Quitting (tray Quit, logoff, a stop signal) is no answer: nothing is written (#53).
  // Using the Settings switch while it is open answers it, even if that change fails, so closing
  // it after can never undo what the user just did there. The Codex question (#149) is its own,
  // in the same window, asked once like the first-run one; the window closes once each question
  // it asks is answered, except after a Codex yes, which leaves it open saying where to trust them.
  /** The Claude Code question the open consent window asks (hookChoice.closedUnanswered), or null. */
  let asking: ConsentAsk | null = null;
  /** Whether the open consent window asks about the Codex hooks. */
  let askingCodex = false;
  /** Which of its questions the open consent window has had answered, by its buttons or the Settings switches. */
  let answered = false;
  let codexAnswered = false;
  /** Codex hooks the open window says to trust: added by a yes in it, or updated at start; it stays open until the user closes it. */
  let codexAdded: CodexTrustWhy | null = null;
  let consentShown = false;
  const consentWindow = createLocalWindow(
    { page: 'consent.html', preload: 'consent-preload.js', title: 'Terminal-Sessions: Code session Status', width: 520, height: 800 },
    (quitting) => {
      consentShown = false;
      if (quitting) return;
      const problems = [asking && !answered && hookChoice.closedUnanswered(asking)?.problem, askingCodex && !codexAnswered && codexChoice.closedUnanswered('first-run')?.problem];
      problems.filter(Boolean).forEach((problem) => console.warn(problem));
    },
  );
  /**
   * Opens the consent window asking about Claude Code's hooks (`why`) and/or Codex's, or saying to
   * trust the Codex hooks again once `codexUpdated` at start, or adds that to the open one.
   */
  function askHooks({ claude = null, codex = false, codexUpdated = false }: { claude?: ConsentAsk | null; codex?: boolean; codexUpdated?: boolean }) {
    if (!consentShown) {
      asking = null;
      askingCodex = answered = codexAnswered = false;
      codexAdded = null;
      consentShown = true;
    }
    if (claude && (asking === null || answered)) [asking, answered] = [claude, false];
    if (codex) askingCodex = true;
    if (codexUpdated) [askingCodex, codexAnswered, codexAdded] = [true, true, 'updated'];
    consentWindow.open();
    consentWindow.send(IPC.consentAsked); // An open page reads its questions again; a new one reads them on load.
  }
  /** Closes the consent window once every question it asks is answered, unless a Codex yes leaves it open. */
  function answeredOne() {
    if ((asking === null || answered) && (!askingCodex || codexAnswered) && !codexAdded) consentWindow.close();
  }
  /** Codex is on this computer: its home holds the Code sessions the Peek lists (#133). */
  const codexHere = () => existsSync(path.join(codexHome(process.env, homedir()), 'sessions'));
  // A terminal-run session can't be replied to from the Peek with the hooks off: its foot opens
  // this, on just the events missing if hooks are on (#62), worked out now, never kept from start.
  onSignalFrom(IPC.openHooks, peek.webContents, () => askHooks({ claude: hookChoice.newEvents().length > 0 ? 'new-events' : 'peek' }));
  handleFrom(IPC.hooksStatus, settingsWindow.isPage, isUndefined, hookChoice.status); // The consent page reads its questions instead.
  handleFrom(IPC.codexHooksStatus, settingsWindow.isPage, isUndefined, codexChoice.status);
  handleFrom(IPC.consentQuestions, consentWindow.isPage, isUndefined, () => ({
    claude: asking === null || answered ? null : hookChoice.status(),
    codex: askingCodex && !codexAnswered ? codexChoice.status() : null,
    codexTrust: codexAdded && { status: codexChoice.status(), why: codexAdded },
  }));
  handleFrom(IPC.answerHooks, consentWindow.isPage, isBoolean, (yes) => {
    if (asking === null) return hookChoice.status(); // Not asked: a page can't answer it.
    const status = asking === 'new-events' ? (yes ? hookChoice.addNew() : hookChoice.status()) : yes ? hookChoice.turn(true) : hookChoice.decline();
    checkStartHook();
    if (status.problem === null) {
      answered = true;
      answeredOne();
    }
    return status;
  });
  handleFrom(IPC.answerCodexHooks, consentWindow.isPage, isBoolean, (yes) => {
    if (!askingCodex) return codexChoice.status();
    const status = yes ? codexChoice.turn(true) : codexChoice.decline();
    if (status.problem === null) {
      codexAnswered = true;
      codexAdded = yes ? 'added' : null;
      answeredOne();
    }
    return status;
  });
  handleFrom(IPC.setHooks, settingsWindow.isPage, isBoolean, (on) => {
    const status = hookChoice.turn(on);
    checkStartHook();
    answered = true;
    answeredOne();
    return status;
  });
  handleFrom(IPC.setCodexHooks, settingsWindow.isPage, isBoolean, (on) => {
    const status = codexChoice.turn(on);
    codexAnswered = true;
    // Off: the open window no longer says to trust them.
    if (!on && codexAdded) {
      codexAdded = null;
      consentWindow.send(IPC.consentAsked);
    }
    answeredOne();
    return status;
  });
  // Whatever the choice: with it off or unasked, an earlier version's http hooks still go (#65).
  /** Whether our SessionStart hook was in the Claude Code settings when last looked; null before the first look. */
  let startHooked: boolean | null = null;
  /** Tells the overlay whether our SessionStart hook is there now (#62): without it, no session counts as released. */
  function checkStartHook() {
    const installed = hookChoice.startHooked();
    if (installed === startHooked) return;
    startHooked = installed;
    dispatch({ type: 'sessionStartHook', installed });
  }
  for (const choice of [hookChoice, codexChoice]) {
    const { problem } = choice.refresh();
    if (problem) console.warn(problem);
  }
  checkStartHook();
  const claudeAsk: ConsentAsk | null = settings.claudeHooks === null ? 'first-run' : hookChoice.newEvents().length > 0 ? 'new-events' : null;
  const codexAsk = settings.codexHooks === null && codexHere();
  if (claudeAsk || codexAsk || codexRewritten) askHooks({ claude: claudeAsk, codex: codexAsk, codexUpdated: codexRewritten });

  // Unregistered on quit, so the chord is free for other apps at once.
  app.on('will-quit', () => hotkey.release());

  let indicatorRect: PageRect | null = null;
  onRectFrom(IPC.indicatorRect, indicator.webContents, (rect) => (indicatorRect = rect));
  onSignalFrom(IPC.cardClicked, indicator.webContents, () => dispatch({ type: 'cardClicked' }));

  /** Where the pointer was at the last sample. */
  let regions: PointerRegions = { inHotZone: false, onIndicator: false, inPeek: false };
  const pointerPoll = setInterval(() => {
    const origin = layout.indicatorWindow;
    const view = overlay.view();
    const next = pointerRegions(
      screen.getCursorScreenPoint(),
      {
        hotZone: layout.hotZone,
        // The page reports its rect relative to its window; the cursor is in screen coordinates.
        indicator: indicatorRect && { ...indicatorRect, x: origin.x + indicatorRect.x, y: origin.y + indicatorRect.y },
        peek: view.peek === 'closed' ? null : layout.peek,
      },
      view.indicator === 'visible',
    );
    const events = pointerEvents(regions, next);
    const capture = clickCaptureChange(regions, next);
    if (capture !== null) indicator.setInteractive(capture);
    regions = next;
    events.forEach(dispatch);
  }, POINTER_POLL_MS);
});

/** Types `text` into the Claude app's own session for Claude Code session `id`; null once sent, else why not. */
async function replyInClaudeApp(id: string, text: string): Promise<string | null> {
  const chat = await findAppChat(await claudeAppDataFolders(process.env), id);
  if ('problem' in chat) return chat.problem;
  return typeIntoApp({ ...claudeAppTarget(process.env), chat: chat.title, text });
}
