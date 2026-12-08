import path from 'node:path';
import { BrowserWindow, screen } from 'electron';

/** `#indicator` in renderer/indicator.css: 12 px strip of dots plus 6 px hit padding on each side. */
export const INDICATOR_HIT_AREA_WIDTH = 24;
/** Room past the hit area for the strip's drop shadow and the dots' glow (`--ts-shadow`, `--ts-dot-glow`). */
const SHADOW_ALLOWANCE = 8;
/**
 * Width of the transparent strip window; the drawn Indicator and hot zone sit at its left.
 * Must contain the Indicator plus its shadow: widen it if renderer/indicator.css grows.
 */
const WINDOW_WIDTH = INDICATOR_HIT_AREA_WIDTH + SHADOW_ALLOWANCE;

/**
 * Creates the Indicator window: a frameless, transparent, always-on-top strip along the primary
 * display's left edge that never takes focus. It starts fully click-through; `setInteractive`
 * turns pointer capture on only while the pointer is over the hot zone or Indicator (spec #1,
 * "Window shell").
 */
export function createIndicatorWindow() {
  const { x, y, height } = screen.getPrimaryDisplay().workArea;
  const win = new BrowserWindow({
    x,
    y,
    width: WINDOW_WIDTH,
    height,
    frame: false,
    transparent: true,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  /**
   * Captures clicks while true; passes them through to apps underneath while false. No mouse-move
   * forwarding: hover is hit-tested from the cursor position in the main process, because switching
   * this with forwarding on made Windows fire spurious mouseleaves (#4).
   */
  function setInteractive(interactive: boolean) {
    win.setIgnoreMouseEvents(!interactive);
  }

  // Above full-screen apps and the taskbar, not just normal windows.
  win.setAlwaysOnTop(true, 'screen-saver');
  setInteractive(false);
  // The page is local and static: it never opens or navigates anywhere.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.once('ready-to-show', () => win.showInactive());
  void win.loadFile(path.join(__dirname, 'renderer', 'indicator.html'));

  return { webContents: win.webContents, bounds: () => win.getBounds(), setInteractive };
}
