import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { BrowserWindow, app, nativeTheme, systemPreferences } from 'electron';
import type { OverlayEvent, OverlayView } from '../overlay/overlay';
import { IPC } from '../shared/ipc';
import { createClaudeView, openClaudePage, type ClaudePages } from './claude-view';
import { onBooleanFrom } from './ipc-input';
import { SANDBOXED, lockDownLocalPage } from './lock-down';
import type { Placement, Rect } from './placement';

/** How much of the blurred frame shows around claude.ai (on the 4 px grid). */
const FRAME_INSET = 8;
/**
 * claude.ai's corner radius. Nested in the OS-rounded window (8 px on Windows 11) it would be
 * 8 - inset = 0; 4 is the smallest radius that still reads as deliberate.
 */
const VIEW_RADIUS = 4;
/**
 * Window opacity: spec #1 asks for 85-90% opaque when idle, fully opaque while hovered or typed in.
 * On Windows any opacity below 1 makes the window layered, which turns acrylic off, so the blur
 * shows only while the Peek is active.
 */
const OPACITY = { idle: 0.88, active: 1 } as const;
/**
 * Slide-out from the Indicator. The main process can't read tokens.css, so the distance mirrors
 * `--ts-slide`, the duration `--ts-duration-base`, and the ease-out approximates `--ts-ease`.
 * Reduced motion fades only.
 */
const SLIDE_PX = 6;
const SLIDE_MS = 200;
const FRAME_MS = 16;

/**
 * Creates the Peek (spec #1, #4): a frameless, always-on-top, blurred window next to the Indicator,
 * toward the screen centre, showing claude.ai. It starts hidden; `render` shows it without taking
 * keyboard focus, so hovering never steals typing from the active app; only the hotkey (#5)
 * focuses it. What happens in it (focus, draft, Esc) is reported to `dispatch` as Overlay events;
 * main.ts hit-tests the pointer against the same placement. `place` moves it to another edge or
 * display while it is closed (#18, #10). claude.ai starts on `pages.start`, each page viewed goes to
 * `pages.onViewed`, and it opens on the view's `peekPage` when there is one (#8).
 */
export function createPeekWindow(
  initial: Placement,
  dispatch: (event: OverlayEvent) => void,
  pages: ClaudePages,
) {
  let current = initial;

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
    // The OS blurs what is behind the window; the frame page tints it.
    backgroundColor: '#00000000',
    backgroundMaterial: 'acrylic',
    vibrancy: 'under-window',
    visualEffectState: 'active',
    webPreferences: SANDBOXED,
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  lockDownLocalPage(win.webContents);
  void win.loadFile(path.join(__dirname, 'renderer', 'peek.html'));

  const claude = createClaudeView(pages);
  /** Insets claude.ai in a Peek of `peek`'s size; its size follows the work area (#29). */
  const fitClaude = ({ width, height }: Rect) =>
    claude.setBounds({ x: FRAME_INSET, y: FRAME_INSET, width: width - 2 * FRAME_INSET, height: height - 2 * FRAME_INSET });
  fitClaude(initial.peek);
  claude.setBorderRadius(VIEW_RADIUS);
  win.contentView.addChildView(claude);

  // Alt+F4 (Windows) or Cmd+W (macOS) would destroy the Peek and its claude.ai view for good, so a
  // close outside quitting hides it the way Esc does, through the state machine.
  let quitting = false;
  app.on('before-quit', () => (quitting = true));
  win.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    dispatch({ type: 'escPressed' });
  });
  win.on('focus', () => dispatch({ type: 'peekFocused' }));
  win.on('blur', () => dispatch({ type: 'peekBlurred' }));
  // Esc still reaches claude.ai too, so its own menus and dialogs keep closing with it.
  for (const contents of [win.webContents, claude.webContents]) {
    contents.on('before-input-event', (_event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') dispatch({ type: 'escPressed' });
    });
  }
  onBooleanFrom(IPC.draftEmpty, claude.webContents, (empty) => dispatch({ type: 'draftChanged', empty }));

  let opacity: number = OPACITY.idle;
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
    win.showInactive();
    slideTimer = setInterval(step, FRAME_MS);
  }

  /** Shows, hides and fades the Peek as the view says. Hiding it hands focus back to the app underneath. */
  function render(view: OverlayView) {
    if (win.isDestroyed()) return; // While the app quits, the pointer poll may still render.
    // Reduce transparency (Windows and macOS accessibility setting) keeps it fully opaque.
    opacity = nativeTheme.prefersReducedTransparency ? OPACITY.active : OPACITY[view.peekOpacity];
    const open = view.peek !== 'closed';
    if (open && !win.isVisible()) {
      // Opening on a new reply or Approval (#8); otherwise it shows the page last viewed, as left.
      if (view.peekPage) openClaudePage(claude, view.peekPage);
      slideIn();
    } else if (!open && win.isVisible()) {
      stopSlide();
      win.hide();
    } else if (open && slideTimer === undefined && win.getOpacity() !== opacity) {
      // While sliding, each animation step already fades toward the current opacity.
      win.setOpacity(opacity);
    }
  }

  /**
   * Gives the open Peek keyboard focus, for the hotkey (#5). The window then reports `peekFocused`
   * as it does for a click. Focusing claude.ai's view puts the caret back where it was, its text
   * box unless the user last clicked elsewhere in it (claude.ai focuses the box on load).
   */
  function focus() {
    if (win.isDestroyed() || !win.isVisible()) return;
    win.focus();
    claude.webContents.focus();
  }

  /** Moves the Peek to `placement`'s edge. Close it first (main.ts does, for an edge move and a display change): an open one would jump. */
  function place(placement: Placement) {
    current = placement;
    if (win.isDestroyed()) return;
    win.setBounds(placement.peek);
    fitClaude(placement.peek);
  }

  return { render, place, focus };
}
