import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';

// Launches the built app (run via `npm run test:smoke`, which builds first). Needs a display, and
// the network for claude.ai in the Peek.
let app: ElectronApplication;
let page: Page;

const INDICATOR = 'Terminal-Sessions Indicator';
const PEEK = 'Terminal-Sessions Peek';

/** State of the window whose page has this title, read in the main process. */
function windowState(title: string) {
  return app.evaluate(({ BrowserWindow }, title) => {
    const w = BrowserWindow.getAllWindows().find((w) => w.getTitle() === title);
    if (!w) throw new Error(`no window titled ${title}`);
    return { visible: w.isVisible(), focused: w.isFocused() };
  }, title);
}

const peekVisible = async () => (await windowState(PEEK)).visible;

/** Acts on the Peek's claude.ai view, found by its partition: run page script, load a URL, or press a key. */
function inClaudeView(op: { run: string } | { load: string } | { press: string }) {
  return app.evaluate(({ session, webContents }, op) => {
    const claude = session.fromPartition('persist:claude');
    const contents = webContents.getAllWebContents().find((c) => c.session === claude)!;
    // Run as if from a click, so window.open behaves as it does for the user.
    if ('run' in op) return contents.executeJavaScript(op.run, true);
    if ('load' in op) return contents.loadURL(op.load);
    contents.sendInputEvent({ type: 'keyDown', keyCode: op.press });
  }, op);
}

/**
 * Moves the app's cursor, as `screen.getCursorScreenPoint` reports it to the main process, to a
 * point relative to the primary display's work area. The real cursor is left alone and ignored.
 */
function moveCursor(x: number, y: number) {
  return app.evaluate(({ screen }, { x, y }) => {
    const { workArea } = screen.getPrimaryDisplay();
    (globalThis as { fakeCursor?: Electron.Point }).fakeCursor = { x: workArea.x + x, y: workArea.y + y };
  }, { x, y });
}

/** Rests the cursor away from the overlay long enough for the main process to see it. */
async function moveCursorAway() {
  await moveCursor(800, 100);
  await new Promise((resolve) => setTimeout(resolve, 200));
}

/** Moves the cursor off the overlay, along the edge and onto the dots, until the Peek opens. */
async function hoverIndicatorUntilPeekOpens() {
  await moveCursorAway();
  await moveCursor(1, 100);
  // The Indicator window sits at the work area's origin, so page coordinates are work-area ones.
  const box = (await page.locator('#indicator').boundingBox())!;
  await moveCursor(box.x + box.width / 2, box.y + box.height / 2);
  await expect.poll(peekVisible, { timeout: 2_000 }).toBe(true);
}

beforeAll(async () => {
  app = await electron.launch({ args: ['.'] });
  // The main process polls the cursor for hover; feed it a fake one, so the real cursor can't interfere.
  await app.evaluate(({ screen }) => {
    const real = screen.getCursorScreenPoint.bind(screen);
    screen.getCursorScreenPoint = () => (globalThis as { fakeCursor?: Electron.Point }).fakeCursor ?? real();
  });
  await moveCursorAway();
  // The window is shown on ready-to-show; wait so it has painted before we inspect it.
  await vi.waitFor(async () => {
    page = app.windows().find((p) => p.url().endsWith('indicator.html'))!;
    if (!page || !(await windowState(INDICATOR)).visible) throw new Error('Indicator not shown yet');
  });
});

afterAll(async () => {
  await app?.close();
});

describe('Indicator window', () => {
  it('is created always-on-top, frameless and transparent at the primary display left edge', async () => {
    const win = await app.evaluate(async ({ BrowserWindow, screen }, title) => {
      const w = BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)!;
      // The window's top-right pixel is away from the Indicator: alpha 0 only if the window is transparent.
      const corner = await w.webContents.capturePage({ x: w.getContentBounds().width - 1, y: 0, width: 1, height: 1 });
      return {
        alwaysOnTop: w.isAlwaysOnTop(),
        // A framed window's content area is smaller than its outer bounds (title bar, borders).
        bounds: w.getBounds(),
        contentBounds: w.getContentBounds(),
        cornerAlpha: corner.toBitmap()[3],
        focusable: w.isFocusable(),
        workArea: screen.getPrimaryDisplay().workArea,
      };
    }, INDICATOR);

    expect(win.alwaysOnTop).toBe(true);
    expect(win.contentBounds).toEqual(win.bounds);
    expect(win.cornerAlpha).toBe(0);
    expect(win.focusable).toBe(false);
    expect(win.bounds.x).toBe(win.workArea.x);
    expect(win.bounds.y).toBe(win.workArea.y);
    expect(win.bounds.height).toBe(win.workArea.height);
  });

  it('draws the Indicator vertically centered against the left edge', async () => {
    const box = await page.locator('#indicator .dots').boundingBox();
    const height = await page.evaluate(() => window.innerHeight);

    expect(box).not.toBeNull();
    expect(box!.x).toBeLessThan(10);
    expect(Math.abs(box!.y + box!.height / 2 - height / 2)).toBeLessThanOrEqual(1);
  });

  // The fake cursor covers cursor poll -> state machine -> page, not the real OS cursor (README manual checklist).
  it('auto-hides, then reappears when the pointer enters the hot zone', async () => {
    const indicator = page.locator('#indicator');
    await expect.poll(() => indicator.getAttribute('data-state'), { timeout: 8_000 }).toBe('hidden');

    await moveCursor(1, 100);

    await expect.poll(() => indicator.getAttribute('data-state'), { timeout: 2_000 }).toBe('visible');
  });
});

describe('Peek window', () => {
  it('is created hidden, frameless and always-on-top, 360 x 480 just right of the Indicator', async () => {
    const win = await app.evaluate(({ BrowserWindow, screen }, title) => {
      const w = BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)!;
      return {
        visible: w.isVisible(),
        alwaysOnTop: w.isAlwaysOnTop(),
        bounds: w.getBounds(),
        contentBounds: w.getContentBounds(),
        workArea: screen.getPrimaryDisplay().workArea,
      };
    }, PEEK);

    expect(win.visible).toBe(false);
    expect(win.alwaysOnTop).toBe(true);
    expect(win.contentBounds).toEqual(win.bounds);
    expect(win.bounds).toMatchObject({ x: win.workArea.x + 24, width: 360, height: 480 });
  });

  it('shows claude.ai with no Node, in a persistent partition of its own', async () => {
    const view = await app.evaluate(({ session, webContents }) => {
      const claude = session.fromPartition('persist:claude');
      return {
        url: webContents.getAllWebContents().find((c) => c.session === claude)?.getURL(),
        persistent: claude.isPersistent(),
      };
    });
    // What claude.ai's own scripts can reach: no Node require, no Node process.
    const nodeInPage = await inClaudeView({ run: '[typeof require, typeof globalThis.process?.versions?.node]' });

    expect(view.url).toMatch(/^https:\/\/claude\.ai\//);
    expect(view.persistent).toBe(true);
    expect(nodeInPage).toEqual(['undefined', 'undefined']);
  });

  // From here on a stand-in page replaces claude.ai, so the tests can type and watch keys without
  // signing in. This one runs before any test sends input, so the view has seen no click yet.
  it('opens outside links in the default browser only right after a click, not from a frame on its own', async () => {
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as { opened?: string[] }).opened = opened;
      shell.openExternal = async (url) => void opened.push(url);
    });
    const opened = () => app.evaluate(() => (globalThis as { opened?: string[] }).opened);
    await inClaudeView({ load: 'data:text/html,<p>stand-in</p>' });

    // An iframe opening a link by itself, with no click anywhere.
    await inClaudeView({
      run: `document.body.insertAdjacentHTML('beforeend', '<iframe srcdoc="<script>window.open(&quot;https://example.com/no-click&quot;)</script>"></iframe>')`,
    });
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(await opened()).toEqual([]);

    await hoverIndicatorUntilPeekOpens();
    await app.evaluate(({ session, webContents }) => {
      const claude = session.fromPartition('persist:claude');
      const contents = webContents.getAllWebContents().find((c) => c.session === claude)!;
      for (const type of ['mouseDown', 'mouseUp'] as const) contents.sendInputEvent({ type, x: 10, y: 10, button: 'left', clickCount: 1 });
    });
    await inClaudeView({ run: `window.open('https://example.com/clicked'), true` });
    await expect.poll(opened, { timeout: 2_000 }).toEqual(['https://example.com/clicked']);

    await inClaudeView({ press: 'Escape' });
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
  });

  it('opens without taking focus after resting on the Indicator; Esc closes it and still reaches the page', async () => {
    await inClaudeView({ load: 'data:text/html,<div id="box" contenteditable="true"></div>' });
    await inClaudeView({ run: `addEventListener('keydown', (e) => { if (e.key === 'Escape') window.sawEsc = true })` });

    await hoverIndicatorUntilPeekOpens();
    expect((await windowState(PEEK)).focused).toBe(false);

    await inClaudeView({ press: 'Escape' });

    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
    expect(await inClaudeView({ run: 'window.sawEsc === true' })).toBe(true);
  });

  it('stays open after the pointer leaves while a draft is unsent, closes once it is cleared, and opens again', async () => {
    await hoverIndicatorUntilPeekOpens();

    // Like a paste into claude.ai's editor: the focused box fills with no input event.
    await inClaudeView({ run: `box.focus(); box.textContent = 'pasted reply'` });
    await new Promise((resolve) => setTimeout(resolve, 500));
    await moveCursorAway();
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(await peekVisible()).toBe(true);

    // claude.ai empties the box itself on send, without an input event.
    await inClaudeView({ run: `box.textContent = ''` });
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);

    await hoverIndicatorUntilPeekOpens();
    await inClaudeView({ press: 'Escape' });
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
  });

  it('hides on Alt+F4 / Cmd+W instead of being destroyed, and opens again on hover', async () => {
    await hoverIndicatorUntilPeekOpens();

    // The same `close` a focused window gets from Alt+F4 (Windows) or Cmd+W (macOS).
    await app.evaluate(({ BrowserWindow }, title) => {
      BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)!.close();
    }, PEEK);

    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
    await hoverIndicatorUntilPeekOpens();
    await inClaudeView({ press: 'Escape' });
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
  });

  // Loads Google's real sign-in page (network); types nothing into it.
  it('opens Google sign-in as a popup in the same partition, and returns to claude.ai in the Peek', async () => {
    const popupState = () =>
      app.evaluate(({ BrowserWindow, session }) => {
        const claude = session.fromPartition('persist:claude');
        const popup = BrowserWindow.getAllWindows().find((w) => w.webContents.session === claude);
        return popup && { url: popup.webContents.getURL(), alwaysOnTop: popup.isAlwaysOnTop() };
      });

    await inClaudeView({ run: `window.open('https://accounts.google.com/o/oauth2/v2/auth', 'google'), true` });
    await expect.poll(async () => (await popupState())?.url ?? '', { timeout: 10_000 }).toMatch(/^https:\/\/accounts\.google\.com\//);
    expect((await popupState())?.alwaysOnTop).toBe(true);

    // The flow's last step: Google sends the popup back to claude.ai.
    await app.evaluate(({ BrowserWindow, session }) => {
      const claude = session.fromPartition('persist:claude');
      const popup = BrowserWindow.getAllWindows().find((w) => w.webContents.session === claude)!;
      void popup.webContents.executeJavaScript(`location.href = 'https://claude.ai/'`);
    });

    await expect.poll(popupState, { timeout: 5_000 }).toBeUndefined();
    await expect.poll(() => inClaudeView({ run: 'location.origin' }), { timeout: 10_000 }).toBe('https://claude.ai');
  });
});
