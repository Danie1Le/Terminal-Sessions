import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { BrowserWindow, app, nativeTheme, systemPreferences } from 'electron';
import type { OverlayEvent, OverlayView } from '../overlay/overlay';
import type { SessionSummary } from '../providers/provider';
import { IPC } from '../shared/ipc';
import { themeArgs, type Theme } from '../shared/themes';
import { createFocusHandBack } from './focus-hand-back';
import { onSignalFrom } from './ipc-input';
import { appAppearance, peekOpacity, peekVibrancy } from './peek-look';
import { SANDBOXED, isPageOf, lockDownLocalPage } from './lock-down';
import type { Placement } from './placement';
import type { Approval } from '../shared/approval';
/**
 * Slide-out from the Indicator. The main process can't read tokens.css, so the distance mirrors
 * `--ts-slide`, the duration `--ts-duration-base`, and the ease-out approximates `--ts-ease`.
 * Reduced motion fades only.
 */
const SLIDE_PX = 6;
const SLIDE_MS = 200;
const FRAME_MS = 16;

/**
 * Creates the Peek (spec #1, #4): a frameless, always-on-top window next to the Indicator, toward
 * the screen centre, showing our own page, the Session list (#56, ADR 0002). It starts hidden;
 * `render` shows it without taking keyboard focus, so hovering never steals typing from the active
 * app; only the hotkey (#5) focuses it. What happens in it (focus, Esc) is reported to `dispatch` as
 * Overlay events; main.ts hit-tests the pointer against the same placement. `place` moves it to
 * another edge or display while it is closed (#18, #10). `showSessions` draws the latest list, `showApprovals` the Approvals waiting (#63).
 * `isPage` tells its page's IPC apart from any other page's. Its page starts in `theme` (#59);
 * `useTheme` matches the macOS blur to a Theme picked later (#160).
 */
export function createPeekWindow(initial: Placement, dispatch: (event: OverlayEvent) => void, theme: Theme) {
  let current = initial;

  nativeTheme.themeSource = appAppearance(process.platform, theme);
  const win = new BrowserWindow({
    ...initial.peek,
    frame: false,
    show: false,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    // Windows: a tool window stays out of Alt-Tab (spec #1, story 34).
    ...(process.platform === 'win32' && { type: 'toolbar' }),
    ...peekVibrancy(process.platform, theme),
    webPreferences: { preload: path.join(__dirname, 'peek-preload.js'), additionalArguments: themeArgs(theme), ...SANDBOXED },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  // macOS: it opens over the Indicator on whatever Space is showing, a full-screen app's too (#11).
  // With visibleOnFullScreen (and no skipTransformProcessType) Electron also marks every window that
  // exists by then, the Indicator and this one, as one `app.hide()` leaves on screen (setCanHide:NO):
  // the focus hand-back below relies on that.
  if (process.platform === 'darwin') win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  lockDownLocalPage(win.webContents);
  void win.loadFile(path.join(__dirname, 'renderer', 'peek.html'));

  /**
   * The latest Session list, sent again whenever the page (re)loads: it drops messages sent before.
   * Null until the first read finishes, so the page never says "no sessions" while still loading.
   */
  let sessions: SessionSummary[] | null = null;
  function sendSessions() {
    if (sessions !== null && !win.isDestroyed()) win.webContents.send(IPC.sessions, sessions);
  }
  /** The latest view, sent again on (re)load: the page colours each row by its Status and opens the card's session (#60). */
  let view: OverlayView | null = null;
  const sendView = () => view && !win.isDestroyed() && win.webContents.send(IPC.view, view);
  /** The Approvals the app holds for the Peek to answer (#63), sent again on (re)load. */
  let approvals: Approval[] = [];
  const sendApprovals = () => !win.isDestroyed() && win.webContents.send(IPC.approvals, approvals);
  win.webContents.on('did-finish-load', () => {
    sendSessions();
    sendView();
    sendApprovals();
  });
  function showSessions(next: SessionSummary[]) {
    sessions = next;
    sendSessions();
  }
  function showApprovals(next: Approval[]) {
    approvals = next;
    sendApprovals();
  }

  // Alt+F4 (Windows) or Cmd+W (macOS) would destroy the Peek for good, so a close outside quitting
  // hides it the way Esc does, through the state machine.
  let quitting = false;
  app.on('before-quit', () => (quitting = true));
  win.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    dispatch({ type: 'escPressed' });
  });
  const handBack = createFocusHandBack();
  win.on('focus', () => dispatch({ type: 'peekFocused' }));
  win.on('blur', () => {
    handBack.peekBlurred();
    dispatch({ type: 'peekBlurred' });
  });
  // Esc belongs to the page, which knows what it shows: in a thread it goes back to the list (#58),
  // on the list it reports Esc here to close the Peek.
  onSignalFrom(IPC.escape, win.webContents, () => dispatch({ type: 'escPressed' }));

  let opacity = peekOpacity(process.platform, false, 'idle');
  /**
   * Whether this shows the Peek. Not `win.isVisible()`: on macOS that also reads the window's
   * occlusion, which can say an open Peek isn't visible, and then render would slide it in again (#11).
   */
  let shown = false;
  /** Set only while the slide-in runs. */
  let slideTimer: NodeJS.Timeout | undefined;

  function stopSlide() {
    clearInterval(slideTimer);
    slideTimer = undefined;
  }

  /** Slides the Peek out from the Indicator, away from the edge, while fading it in. Never focuses it. */
  function slideIn() {
    const travel = systemPreferences.getAnimationSettings().prefersReducedMotion ? 0 : SLIDE_PX;
    // It starts nearer the edge: left of its place on the left edge, right of it on the right.
    const towardEdge = current.edge === 'left' ? -1 : 1;
    const start = performance.now();
    const step = () => {
      if (win.isDestroyed()) return stopSlide();
      const t = Math.min(1, (performance.now() - start) / SLIDE_MS);
      const eased = 1 - (1 - t) ** 3;
      const { x, y } = current.peek;
      win.setPosition(Math.round(x + towardEdge * travel * (1 - eased)), y);
      win.setOpacity(opacity * eased);
      if (t === 1) stopSlide();
    };
    step();
    shown = true;
    win.showInactive();
    slideTimer = setInterval(step, FRAME_MS);
  }

  /** Shows, hides and fades the Peek as the view says, and sends it to the page. Hiding it hands focus back to the app underneath. */
  function render(next: OverlayView) {
    if (win.isDestroyed()) return; // While the app quits, the pointer poll may still render.
    view = next;
    sendView();
    opacity = peekOpacity(process.platform, nativeTheme.prefersReducedTransparency, view.peekOpacity);
    const open = view.peek !== 'closed';
    if (open && !shown) {
      slideIn();
    } else if (!open && shown) {
      stopSlide();
      const giveBack = handBack.closing({ peekFocused: win.isFocused() });
      shown = false;
      win.hide();
      // Windows hands focus back to the app underneath on its own; macOS keeps this app active with
      // no window, so hiding the app gives the previous app focus (#11). The overlay stays on screen
      // (see setVisibleOnAllWorkspaces above); not `app.show()` after it, which is `[NSApp unhide:]`
      // and makes this app active again. Checked on a Mac (checklist M6).
      if (giveBack) app.hide();
    } else if (open && slideTimer === undefined && win.getOpacity() !== opacity) {
      // While sliding, each animation step already fades toward the current opacity.
      win.setOpacity(opacity);
    }
  }

  /**
   * Gives the open Peek keyboard focus, for the hotkey (#5). The window then reports `peekFocused`
   * as it does for a click; Tab then moves into the list.
   */
  function focus() {
    if (win.isDestroyed() || !shown) return;
    // macOS gives focus only to the active app, which a menu-bar app isn't while you work elsewhere (#11).
    if (process.platform === 'darwin') {
      handBack.hotkeyFocused({ appWasActive: BrowserWindow.getFocusedWindow() !== null });
      app.focus({ steal: true });
    }
    win.focus();
    win.webContents.focus();
  }

  /**
   * Moves the Peek to `placement`'s edge. Close it first for an edge move or a new display (main.ts
   * does): an open one would jump. A work area change moves an open one in place (#155).
   */
  function place(placement: Placement) {
    current = placement;
    if (win.isDestroyed()) return;
    win.setBounds(placement.peek);
  }

  /** Matches the macOS blur's material and the app's appearance to `next`'s scheme (#160); the page re-themes itself. */
  function useTheme(next: Theme) {
    nativeTheme.themeSource = appAppearance(process.platform, next);
    const { vibrancy } = peekVibrancy(process.platform, next);
    if (vibrancy && !win.isDestroyed()) win.setVibrancy(vibrancy);
  }

  const isPage = isPageOf(() => win);

  // The window itself: the parent the folder dialog opens over (#64).
  return { window: win, webContents: win.webContents, render, place, focus, showSessions, showApprovals, useTheme, isPage };
}
