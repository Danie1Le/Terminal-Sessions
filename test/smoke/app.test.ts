import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';

// Launches the built app (run via `npm run test:smoke`, which builds first). Needs a display, not
// the network: every copy starts through claude-stand-in.cjs, which serves a stand-in page for each
// https request in the Peek. Runs as a fresh install, in a userData folder of its own, so it starts
// on the right edge (#18) and never touches the user's settings or claude.ai sign-in.
let app: ElectronApplication;
let page: Page;
const userData = mkdtempSync(join(tmpdir(), 'ts-smoke-'));
// Every launch gets a temp Claude Code settings folder and home folder, so the hook installer (#7)
// can never reach the user's real ~/.claude/settings.json.
const claudeDir = mkdtempSync(join(tmpdir(), 'ts-smoke-claude-'));
const claudeFile = join(claudeDir, 'settings.json');
const home = mkdtempSync(join(tmpdir(), 'ts-smoke-home-'));
const env = { ...process.env, CLAUDE_CONFIG_DIR: claudeDir, HOME: home, USERPROFILE: home };
/** Saved by a copy that has answered the first-run hooks question (no), so only the overlay's windows open. */
const answered = { claudeHooks: false };
writeFileSync(join(userData, 'settings.json'), JSON.stringify(answered));

/** The Electron executable, as the `electron` package exports it to Node. */
const electronBinary = createRequire(import.meta.url)('electron') as string;

const INDICATOR = 'Terminal-Sessions Indicator';
const PEEK = 'Terminal-Sessions Peek';

type MenuItem = { label?: string; click?(): void };
/** Launches another copy, in userData folder `dir`, that keeps each tray menu it builds (menu-entry.cjs). */
const launchCopy = (dir: string) => electron.launch({ args: [join(import.meta.dirname, 'menu-entry.cjs'), `--user-data-dir=${dir}`], env });
/** Clicks Settings… in the latest tray menu `copy` built. */
const openSettings = (copy: ElectronApplication) =>
  copy.evaluate(() => {
    const menu = (globalThis as unknown as { trayMenus: MenuItem[][] }).trayMenus.at(-1)!;
    menu.find((item) => item.label === 'Settings…')!.click!();
  });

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

/**
 * Rests the cursor away from the overlay long enough for the main process to see it: midway across
 * the free side of the work area, beside the Peek. A fixed point won't do: the Peek is half the
 * work area wide (#29), so on a small display any one spot is inside it on one edge or the other.
 */
async function moveCursorAway() {
  const x = await app.evaluate(({ BrowserWindow, screen }, title) => {
    const { workArea } = screen.getPrimaryDisplay();
    const peek = BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)?.getBounds();
    if (!peek) return workArea.width / 2;
    const before = peek.x - workArea.x;
    const after = workArea.x + workArea.width - (peek.x + peek.width);
    return before > after ? before / 2 : workArea.width - after / 2;
  }, PEEK);
  await moveCursor(Math.round(x), 100);
  await new Promise((resolve) => setTimeout(resolve, 200));
}

type Edge = 'left' | 'right';

/** Touches a screen edge; a fresh install puts the hot zone on the right. */
const touchEdge = (edge: Edge) =>
  app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea.width - 1).then((x) => moveCursor(edge === 'left' ? 0 : x, 100));

/** Rests the cursor on the middle of the Indicator's hit area, or of another element of its page. */
async function moveCursorOntoIndicator(selector = '#indicator') {
  const box = (await page.locator(selector).boundingBox())!;
  // Page coordinates are relative to the Indicator window, which sits against the work area's right side.
  const offset = await app.evaluate(({ BrowserWindow, screen }, title) => {
    const w = BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)!;
    return w.getBounds().x - screen.getPrimaryDisplay().workArea.x;
  }, INDICATOR);
  await moveCursor(offset + box.x + box.width / 2, box.y + box.height / 2);
}

/** Moves the cursor off the overlay, along the edge and onto the dots, until the Peek opens. */
async function hoverIndicatorUntilPeekOpens(edge: Edge = 'right') {
  await moveCursorAway();
  await touchEdge(edge);
  // Wait for a pointer sample to see the edge: the hidden Indicator can't be rested on.
  await expect.poll(() => page.locator('#indicator').getAttribute('data-state'), { timeout: 2_000 }).toBe('visible');
  await moveCursorOntoIndicator();
  await expect.poll(peekVisible, { timeout: 2_000 }).toBe(true);
}

/**
 * Which way the hidden Indicator's dots sit off their place, so which side they slide in from:
 * -1 left, 1 right, 0 in place (reduced motion). Waits for the hide to finish first.
 */
async function hiddenDotsSide() {
  await expect.poll(() => page.locator('#indicator').getAttribute('data-state'), { timeout: 8_000 }).toBe('hidden');
  return page.evaluate(async () => {
    const dots = document.querySelector('#indicator .dots')!;
    await Promise.all(dots.getAnimations().map((a) => a.finished));
    return Math.sign(new DOMMatrix(getComputedStyle(dots).transform).m41);
  });
}

/** Whether the Indicator page asks for reduced motion (the slides then become fades). */
const reducedMotion = () => page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches);

/**
 * Where the #29 rule puts the Peek on the right edge of `workArea`: half its width (420-960, but
 * never past the 24 px Indicator), full height less 16 px above and below.
 */
function largePeekOnRight(workArea: Electron.Rectangle): Electron.Rectangle {
  const width = Math.min(960, Math.max(420, Math.round(workArea.width / 2)), workArea.width - 24);
  return { x: workArea.x + workArea.width - 24 - width, y: workArea.y + 16, width, height: workArea.height - 32 };
}

/** Opens the Peek by hovering, recording every x it passes through on the way (the slide-in). */
async function peekSlideOnOpen(edge: Edge) {
  await app.evaluate(({ BrowserWindow }, title) => {
    const w = BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)!;
    const xs: number[] = [];
    (globalThis as { peekXs?: number[] }).peekXs = xs;
    w.on('move', () => xs.push(w.getBounds().x));
  }, PEEK);

  await hoverIndicatorUntilPeekOpens(edge);
  await new Promise((resolve) => setTimeout(resolve, 500));
  return app.evaluate(({ BrowserWindow, screen, systemPreferences }, title) => {
    const w = BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)!;
    return {
      xs: (globalThis as { peekXs?: number[] }).peekXs!,
      final: w.getBounds().x,
      bounds: w.getBounds(),
      workArea: screen.getPrimaryDisplay().workArea,
      reducedMotion: systemPreferences.getAnimationSettings().prefersReducedMotion,
    };
  }, PEEK);
}

/** Starts the app, claude.ai stood in for, with the test's userData folder and waits for the Indicator to show. */
async function launch() {
  app = await electron.launch({ args: [join(import.meta.dirname, 'claude-stand-in.cjs'), `--user-data-dir=${userData}`], env });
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
}

beforeAll(() => launch());

afterAll(async () => {
  await app?.close();
  rmSync(userData, { recursive: true, force: true });
  rmSync(claudeDir, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe('Indicator window', () => {
  it('runs in the test userData folder, not the user own', async () => {
    expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(userData);
  });

  it('is created always-on-top, frameless and transparent at the primary display right edge on a fresh install', async () => {
    const win = await app.evaluate(async ({ BrowserWindow, screen }, title) => {
      const w = BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)!;
      // The window's top-left pixel is away from the Indicator: alpha 0 only if the window is transparent.
      const corner = await w.webContents.capturePage({ x: 0, y: 0, width: 1, height: 1 });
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
    expect(win.bounds.x + win.bounds.width).toBe(win.workArea.x + win.workArea.width);
    expect(win.bounds.y).toBe(win.workArea.y);
    expect(win.bounds.height).toBe(win.workArea.height);
  });

  it('draws the Indicator vertically centered against the right edge', async () => {
    const box = await page.locator('#indicator .dots').boundingBox();
    const { width, height } = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));

    expect(box).not.toBeNull();
    expect(width - (box!.x + box!.width)).toBeLessThan(10);
    expect(Math.abs(box!.y + box!.height / 2 - height / 2)).toBeLessThanOrEqual(1);
  });

  // The fake cursor covers cursor poll -> state machine -> page, not the real OS cursor (README manual checklist).
  it('auto-hides off to the right, then reappears when the pointer enters the hot zone', async () => {
    const indicator = page.locator('#indicator');
    expect(await hiddenDotsSide()).toBe((await reducedMotion()) ? 0 : 1);

    await touchEdge('right');

    await expect.poll(() => indicator.getAttribute('data-state'), { timeout: 2_000 }).toBe('visible');
  });
});

describe('Peek window', () => {
  it('is created hidden, frameless and always-on-top, large, just left of the right-edge Indicator', async () => {
    const win = await app.evaluate(({ BrowserWindow, screen }, title) => {
      const w = BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)!;
      return {
        visible: w.isVisible(),
        alwaysOnTop: w.isAlwaysOnTop(),
        bounds: w.getBounds(),
        contentBounds: w.getContentBounds(),
        viewBounds: w.contentView.children[0].getBounds(),
        workArea: screen.getPrimaryDisplay().workArea,
      };
    }, PEEK);

    expect(win.visible).toBe(false);
    expect(win.alwaysOnTop).toBe(true);
    expect(win.contentBounds).toEqual(win.bounds);
    expect(win.bounds).toEqual(largePeekOnRight(win.workArea));
    // claude.ai fills the Peek inside the 8 px frame rim.
    expect(win.viewBounds).toEqual({ x: 8, y: 8, width: win.bounds.width - 16, height: win.bounds.height - 16 });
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

  it('slides out from the right-edge Indicator toward the screen centre (in place under reduced motion)', async () => {
    const slide = await peekSlideOnOpen('right');

    if (slide.reducedMotion) {
      expect(slide.xs.every((x) => x === slide.final)).toBe(true);
    } else {
      // Starts nearer the right edge and moves left, never past where it settles.
      expect(slide.xs[0]).toBeGreaterThan(slide.final);
      expect(slide.xs.every((x) => x >= slide.final)).toBe(true);
      expect(slide.xs.at(-1)).toBe(slide.final);
    }
    // Open, it is still the large Peek, fully inside the work area (the slide never resizes it).
    expect(slide.bounds).toEqual(largePeekOnRight(slide.workArea));
    await inClaudeView({ press: 'Escape' });
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
  });

  // Google's sign-in page is stood in for too (claude-stand-in.cjs serves the whole partition).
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

/** A port nothing listens on right now, so the relaunched app's hook endpoint can't clash with a running copy. */
async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

let hookPort: number;

describe('Position across restarts', () => {
  it('starts on the left edge when left was saved, with the Peek just right of the Indicator', async () => {
    await app.close();
    hookPort = await freePort();
    writeFileSync(join(userData, 'settings.json'), JSON.stringify({ ...answered, edge: 'left', hookPort }));
    await launch();

    const placed = await app.evaluate(({ BrowserWindow, screen }, titles) => {
      const bounds = (title: string) => BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)!.getBounds();
      return { indicator: bounds(titles[0]), peek: bounds(titles[1]), workArea: screen.getPrimaryDisplay().workArea };
    }, [INDICATOR, PEEK]);
    const dots = (await page.locator('#indicator .dots').boundingBox())!;

    expect(placed.indicator.x).toBe(placed.workArea.x);
    expect(placed.peek.x).toBe(placed.workArea.x + 24);
    expect(dots.x).toBeLessThan(10);
  });

  it('mirrors the slides on the left edge: the dots hide off to the left, the Peek slides out rightward', async () => {
    expect(await hiddenDotsSide()).toBe((await reducedMotion()) ? 0 : -1);

    const slide = await peekSlideOnOpen('left');
    if (slide.reducedMotion) {
      expect(slide.xs.every((x) => x === slide.final)).toBe(true);
    } else {
      // Starts nearer the left edge and moves right, never past where it settles.
      expect(slide.xs[0]).toBeLessThan(slide.final);
      expect(slide.xs.every((x) => x <= slide.final)).toBe(true);
      expect(slide.xs.at(-1)).toBe(slide.final);
    }
    await inClaudeView({ press: 'Escape' });
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
  });
});

/** POSTs a hook payload the way Claude Code's http hook does, to the port saved in settings, with any extra headers. */
const postHook = (payload: object, headers: Record<string, string> = {}) =>
  fetch(`http://127.0.0.1:${hookPort}/hooks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ cwd: 'C:\\code\\overlay', transcript_path: 'x.jsonl', ...payload }),
  });
const indicator = () => page.locator('#indicator');
const card = () => page.locator('#card');

describe('Status from Claude Code hooks (#6)', () => {
  it('shows the Done card beside the Indicator with the Code session name and first line', async () => {
    // The test before leaves the cursor on the dots, which holds the Indicator up.
    await moveCursorAway();
    await expect.poll(() => indicator().getAttribute('data-state'), { timeout: 8_000 }).toBe('hidden');

    const res = await postHook({ session_id: 's1', hook_event_name: 'Stop', last_assistant_message: 'All 42 tests pass.\nMore.' });

    expect(res.status).toBe(204);
    await expect.poll(() => card().getAttribute('data-state'), { timeout: 2_000 }).toBe('visible');
    expect(await indicator().getAttribute('data-state')).toBe('visible');
    expect(await indicator().getAttribute('data-status')).toBe('done');
    expect(await card().locator('.card-name').textContent()).toBe('overlay');
    expect(await card().locator('.card-line').textContent()).toBe('All 42 tests pass.');
    // Left edge: the card sits right of the dots, inside the click-through window.
    const [dots, box] = [await page.locator('#indicator .dots').boundingBox(), await card().boundingBox()];
    expect(box!.x).toBeGreaterThan(dots!.x + dots!.width);
    expect(box!.x + box!.width).toBeLessThanOrEqual(await page.evaluate(() => window.innerWidth));
  });

  it('hides the card after about 5 s, and turns the dots blue when another Code session Needs approval', async () => {
    await expect.poll(() => card().getAttribute('data-state'), { timeout: 8_000 }).toBe('hidden');

    await postHook({ session_id: 's2', hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission' });

    await expect.poll(() => indicator().getAttribute('data-status'), { timeout: 2_000 }).toBe('needs-approval');
    expect(await indicator().getAttribute('data-state')).toBe('visible');
  });
});

describe('Opening the right conversation (#8)', () => {
  /** Every page the claude.ai view has requested since launch (claude-stand-in.cjs serves them all). */
  const claudePages = () => app.evaluate(() => (globalThis as unknown as { claudePages: string[] }).claudePages);
  const savedPage = () => JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')).lastPage;
  const chat = 'https://claude.ai/chat/0b5a1c2e-1111-2222-3333-444455556666';

  beforeAll(async () => {
    await app.close();
    await launch(); // A fresh list of the pages claude.ai's view requested.
  });

  it('hovering the Done card of a Code session with Remote Control on opens its own page', async () => {
    await expect.poll(() => indicator().getAttribute('data-state'), { timeout: 8_000 }).toBe('hidden');
    await postHook({ session_id: 's4', hook_event_name: 'Stop', last_assistant_message: 'Done.' }, { 'X-Claude-Bridge-Session': 'session_01SmokeTest' });
    await expect.poll(() => card().getAttribute('data-state'), { timeout: 2_000 }).toBe('visible');

    await moveCursorOntoIndicator('#card');

    await expect.poll(async () => (await claudePages()).at(-1), { timeout: 5_000 }).toBe('https://claude.ai/code/session_01SmokeTest');
    await expect.poll(savedPage, { timeout: 2_000 }).toBe('https://claude.ai/code/session_01SmokeTest');
    await moveCursorAway();
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
  });

  it('hovering the Done card opens the Peek on the Code session list without a good id, clears the Done, and remembers the page', async () => {
    await expect.poll(() => indicator().getAttribute('data-state'), { timeout: 8_000 }).toBe('hidden');
    // Hook data is untrusted: a page named in the payload, or a malformed id, is never followed.
    const payload = { session_id: 's3', hook_event_name: 'Stop', last_assistant_message: 'Done.', page: 'https://evil.example/', url: 'https://evil.example/' };
    await postHook(payload, { 'X-Claude-Bridge-Session': 'session_01/../../settings' });
    await expect.poll(() => card().getAttribute('data-state'), { timeout: 2_000 }).toBe('visible');

    await moveCursorOntoIndicator('#card');

    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(true);
    await expect.poll(async () => (await claudePages()).at(-1), { timeout: 5_000 }).toBe('https://claude.ai/code');
    expect((await claudePages()).every((url) => url.startsWith('https://claude.ai/'))).toBe(true);
    expect(await indicator().getAttribute('data-status')).toBe('idle');
    await expect.poll(savedPage, { timeout: 2_000 }).toBe('https://claude.ai/code');

    await moveCursorAway();
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
    await expect.poll(() => indicator().getAttribute('data-state'), { timeout: 8_000 }).toBe('hidden');
  });

  it('with nothing new, reopens on the page last viewed, also after a restart', async () => {
    // claude.ai moves between Chats in-page; a full load counts the same.
    await inClaudeView({ load: `${chat}?from=sidebar` });
    await expect.poll(savedPage, { timeout: 2_000 }).toBe(chat);
    const seen = (await claudePages()).length;

    await hoverIndicatorUntilPeekOpens('left');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await claudePages()).length).toBe(seen);
    await inClaudeView({ press: 'Escape' });

    await app.close();
    await launch();
    await expect.poll(async () => (await claudePages())[0], { timeout: 5_000 }).toBe(chat);
    await hoverIndicatorUntilPeekOpens('left');
    expect(await claudePages()).toEqual([chat]);
    await inClaudeView({ press: 'Escape' });
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
  });

  it("reads a Done once claude.ai switches to its page in-page, remembers that page, and reads the next Done there on arrival", async () => {
    const rcPage = 'https://claude.ai/code/session_01InPage';
    const done = () => postHook({ session_id: 's5', hook_event_name: 'Stop', last_assistant_message: 'Done.' }, { 'X-Claude-Bridge-Session': 'session_01InPage' });
    await hoverIndicatorUntilPeekOpens('left'); // Nothing new: it stays on the Chat.
    await done();
    await expect.poll(() => indicator().getAttribute('data-status'), { timeout: 2_000 }).toBe('done');
    const seen = (await claudePages()).length;

    // How claude.ai moves between Chats and Code sessions: no load, just a history entry.
    await inClaudeView({ run: `history.pushState({}, '', '/code/session_01InPage?from=list')` });

    await expect.poll(() => indicator().getAttribute('data-status'), { timeout: 2_000 }).toBe('idle');
    await expect.poll(savedPage, { timeout: 2_000 }).toBe(rcPage);
    expect((await claudePages()).length).toBe(seen);
    await done();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await indicator().getAttribute('data-status')).toBe('idle');
    await inClaudeView({ press: 'Escape' });
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
  });

  it('keeps a draft-held Peek where it is when a new reply would open it elsewhere', async () => {
    await hoverIndicatorUntilPeekOpens('left');
    await inClaudeView({ run: `document.body.insertAdjacentHTML('beforeend', '<div id="box" contenteditable="true"></div>'); box.focus(); box.textContent = 'unsent'` });
    await new Promise((resolve) => setTimeout(resolve, 500));
    // A display change closes the Peek; the draft still holds it for its next open.
    await app.evaluate(({ screen }) => void screen.emit('display-metrics-changed'));
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
    await moveCursorAway();
    await postHook({ session_id: 's6', hook_event_name: 'Stop', last_assistant_message: 'Done.' }, { 'X-Claude-Bridge-Session': 'session_01Elsewhere' });
    await expect.poll(() => card().getAttribute('data-state'), { timeout: 2_000 }).toBe('visible');
    const seen = (await claudePages()).length;

    await moveCursorOntoIndicator('#card');

    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect((await claudePages()).length).toBe(seen);
    expect(await inClaudeView({ run: '[location.pathname, box.textContent]' })).toEqual(['/code/session_01InPage', 'unsent']);
    expect(await indicator().getAttribute('data-status')).toBe('done'); // Its page was never shown.
    await inClaudeView({ run: `box.textContent = ''` });
    await inClaudeView({ press: 'Escape' });
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
  });
});

describe('Background behaviour (#10)', () => {
  it('re-places the overlay on the chosen edge when the primary display changes', async () => {
    // Stands in for docking or a moved taskbar: the work area shrinks and shifts; the edge (left) stays.
    const moved = await app.evaluate(({ BrowserWindow, screen }, titles) => {
      const real = screen.getPrimaryDisplay.bind(screen);
      const { workArea } = real();
      const shifted = { x: workArea.x + 40, y: workArea.y + 30, width: workArea.width - 100, height: workArea.height - 60 };
      screen.getPrimaryDisplay = () => ({ ...real(), workArea: shifted });
      screen.emit('display-metrics-changed');
      screen.getPrimaryDisplay = real;
      const bounds = (title: string) => BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)!.getBounds();
      return { shifted, indicator: bounds(titles[0]), peek: bounds(titles[1]) };
    }, [INDICATOR, PEEK]);

    expect(moved.indicator).toMatchObject({ x: moved.shifted.x, y: moved.shifted.y, height: moved.shifted.height });
    expect(moved.peek).toMatchObject({ x: moved.shifted.x + 24, y: moved.shifted.y + 16, height: moved.shifted.height - 32 });

    // And back when the display returns.
    const restored = await app.evaluate(({ BrowserWindow, screen }, title) => {
      screen.emit('display-metrics-changed');
      const indicator = BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)!.getBounds();
      return { indicator, workArea: screen.getPrimaryDisplay().workArea };
    }, INDICATOR);
    expect(restored.indicator).toMatchObject({ x: restored.workArea.x, y: restored.workArea.y, height: restored.workArea.height });
  });

  it('quits a second launch at once, leaving the running copy alone', async () => {
    const second = spawn(electronBinary, ['.', `--user-data-dir=${userData}`], { stdio: 'ignore', env });
    const code = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        second.kill();
        reject(new Error('the second launch kept running'));
      }, 15_000);
      second.on('exit', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });

    expect(code).toBe(0);
    expect((await windowState(INDICATOR)).visible).toBe(true);
  });

  it.runIf(process.platform === 'win32')('keeps both windows out of Alt-Tab and the taskbar as tool windows', async () => {
    const handles = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((w) => w.getNativeWindowHandle().readBigUInt64LE(0).toString()),
    );
    // WS_EX_TOOLWINDOW (0x80): Windows lists the window in neither Alt-Tab nor the taskbar.
    const exStyles = handles.map((hwnd) =>
      Number(
        execFileSync('powershell', [
          '-NoProfile',
          '-Command',
          `Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern long GetWindowLongPtr(System.IntPtr h, int i);'; [W.U]::GetWindowLongPtr([System.IntPtr]${hwnd}, -20)`,
        ]),
      ),
    );

    expect(exStyles).toHaveLength(2);
    expect(exStyles.map((style) => (style & 0x80) !== 0)).toEqual([true, true]);
  });

  it('never registers this development build to launch at login', async () => {
    expect(await app.evaluate(({ app }) => app.getLoginItemSettings().openAtLogin)).toBe(false);
  });
});

/** Presses keys on the real keyboard, by Windows virtual-key code: all down in order, then all up. */
function pressRealKeys(...virtualKeys: number[]) {
  const down = virtualKeys.map((vk) => `[K.B]::keybd_event(${vk}, 0, 0, 0)`);
  const up = virtualKeys.toReversed().map((vk) => `[K.B]::keybd_event(${vk}, 0, 2, 0)`);
  execFileSync('powershell', [
    '-NoProfile',
    '-Command',
    `Add-Type -Namespace K -Name B -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte v, byte s, int f, int e);'; ${[...down, ...up].join('; ')}`,
  ]);
}

const CTRL = 0x11;
const SHIFT = 0x10;
const SPACE = 0x20;

describe('Global hotkey (#5)', () => {
  it('holds the default hotkey, Ctrl+Shift+Space (Cmd+Shift+Space on macOS)', async () => {
    expect(await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('CommandOrControl+Shift+Space'))).toBe(true);
  });

  // Real key presses: Windows hands a registered hotkey to its owner only, so no other app sees them.
  it.runIf(process.platform === 'win32')('opens the Peek focused from another app, and closes it on a second press', async () => {
    await moveCursorAway();
    expect(await peekVisible()).toBe(false);

    pressRealKeys(CTRL, SHIFT, SPACE);
    await expect.poll(() => windowState(PEEK), { timeout: 3_000 }).toEqual({ visible: true, focused: true });
    const claudeFocused = await app.evaluate(({ session, webContents }) =>
      webContents.getAllWebContents().find((c) => c.session === session.fromPartition('persist:claude'))!.isFocused(),
    );
    expect(claudeFocused).toBe(true);

    pressRealKeys(CTRL, SHIFT, SPACE);
    await expect.poll(peekVisible, { timeout: 3_000 }).toBe(false);
    // Focus went back out of the app, to whatever was active before.
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow() === null)).toBe(true);
  });

  it.runIf(process.platform === 'win32')('closes the Peek it opened on Esc', async () => {
    pressRealKeys(CTRL, SHIFT, SPACE);
    await expect.poll(peekVisible, { timeout: 3_000 }).toBe(true);

    await inClaudeView({ press: 'Escape' });

    await expect.poll(peekVisible, { timeout: 3_000 }).toBe(false);
  });
});

/**
 * Runs `app`'s main-process handler for `channel` as if the page whose URL ends with `page` had
 * invoked it with `value` (pages here can't name a channel themselves). 'refused' if it threw.
 */
function invokeAs(app: ElectronApplication, page: string, channel: string, value: unknown) {
  return app.evaluate(
    async ({ ipcMain, webContents }, [page, channel, value]) => {
      const sender = webContents.getAllWebContents().find((c) => c.getURL().endsWith(page as string));
      // Electron's internal table of the functions given to ipcMain.handle.
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (event: unknown, value: unknown) => unknown> })._invokeHandlers;
      try {
        return await handlers.get(channel as string)!({ sender }, value);
      } catch {
        return 'refused';
      }
    },
    [page, channel, value] as const,
  );
}

describe('Hotkey in Settings (#5)', () => {
  // A second copy with a userData folder of its own runs beside the first, which holds the default
  // hotkey, so this copy finds it taken, as if another app held it.
  const otherUserData = mkdtempSync(join(tmpdir(), 'ts-smoke-'));
  let other: ElectronApplication;

  writeFileSync(join(otherUserData, 'settings.json'), JSON.stringify(answered));

  const launchOther = () => launchCopy(otherUserData);

  /** The latest tray menu the other copy built. */
  const trayLabels = () =>
    other.evaluate(() => (globalThis as unknown as { trayMenus: MenuItem[][] }).trayMenus.at(-1)!.map((item) => item.label));

  afterAll(async () => {
    await other?.close();
    rmSync(otherUserData, { recursive: true, force: true });
  });

  it('keeps working without a hotkey when another app holds it, and says so in the tray', async () => {
    other = await launchOther();

    await expect
      .poll(trayLabels, { timeout: 5_000 })
      .toContain(`Hotkey off: ${process.platform === 'darwin' ? 'Cmd' : 'Ctrl'}+Shift+Space is in use by another app`);
    expect(await other.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(2);
  });

  it('changes the hotkey from Settings, saves it, and drops the tray note', async () => {
    await openSettings(other);
    const settings = await vi.waitFor(
      () => {
        const page = other.windows().find((p) => p.url().endsWith('settings.html'));
        if (!page) throw new Error('Settings window not open yet');
        return page;
      },
      { timeout: 5_000 },
    );
    await expect.poll(() => settings.locator('#hotkey').textContent()).toBe('None');

    // The first copy holds this one: refused, with the reason, and nothing saved.
    await settings.locator('#hotkey').click();
    await settings.keyboard.press('Control+Shift+Space');
    await expect.poll(() => settings.locator('#hotkey-status').textContent()).toMatch(/Space is in use by another app$/);

    await settings.locator('#hotkey').click();
    await settings.keyboard.press('Control+Alt+Shift+F9');
    await expect.poll(() => settings.locator('#hotkey-status').textContent()).toBe('Saved');
    expect(await settings.locator('#hotkey kbd').allTextContents()).toEqual(
      process.platform === 'darwin' ? ['Control', 'Option', 'Shift', 'F9'] : ['Ctrl', 'Alt', 'Shift', 'F9'],
    );
    // Keycaps carry no empty class attribute.
    expect(await settings.locator('#hotkey kbd[class]').count()).toBe(0);
    expect((await trayLabels()).some((label) => label?.startsWith('Hotkey off'))).toBe(false);

    // While recording, the chord is let go, so pressing it reaches the field, not the hotkey; Esc takes it back.
    const holdsF9 = () => other.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('Control+Alt+Shift+F9'));
    await settings.locator('#hotkey').click();
    await expect.poll(holdsF9).toBe(false);
    await settings.keyboard.press('Escape');
    await expect.poll(holdsF9).toBe(true);

    // Only the Settings page may change the hotkey, and main refuses a chord the recorder would not make.
    expect(await invokeAs(other, 'settings.html', 'settings:hotkey-status', undefined)).toMatchObject({ problem: null });
    expect(await invokeAs(other, 'indicator.html', 'settings:choose-hotkey', 'Control+Alt+Shift+F8')).toBe('refused');
    expect(await invokeAs(other, 'peek.html', 'settings:recording-hotkey', true)).toBe('refused');
    expect(await invokeAs(other, 'settings.html', 'settings:choose-hotkey', 'K')).toBe('refused');
    if (process.platform === 'win32') {
      expect(await invokeAs(other, 'settings.html', 'settings:choose-hotkey', 'Control+Alt+K')).toBe('refused');
    }
    expect(await holdsF9()).toBe(true);

    // Another app takes the chord while it is let go: cancelling says the hotkey is off, here and in the tray.
    await settings.locator('#hotkey').click();
    await expect.poll(holdsF9).toBe(false);
    expect(await app.evaluate(({ globalShortcut }) => globalShortcut.register('Control+Alt+Shift+F9', () => {}))).toBe(true);
    await settings.keyboard.press('Escape');
    await expect.poll(() => settings.locator('#hotkey-status').textContent()).toMatch(/F9 is in use by another app$/);
    expect(await settings.locator('#hotkey').textContent()).toBe('None');
    expect((await trayLabels()).some((label) => label?.startsWith('Hotkey off'))).toBe(true);
    await app.evaluate(({ globalShortcut }) => globalShortcut.unregister('Control+Alt+Shift+F9'));
  });

  it('holds the saved hotkey after a restart, having let it go on quit', async () => {
    await other.close();
    // Free once the other copy quit: the first copy can take it, then gives it back.
    expect(await app.evaluate(({ globalShortcut }) => globalShortcut.register('Control+Alt+Shift+F9', () => {}))).toBe(true);
    await app.evaluate(({ globalShortcut }) => globalShortcut.unregister('Control+Alt+Shift+F9'));

    other = await launchOther();

    await expect
      .poll(() => other.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('Control+Alt+Shift+F9')), { timeout: 5_000 })
      .toBe(true);
  });
});

describe('Claude Code hooks consent (#7)', () => {
  // A fresh install of its own beside the first copy; both point at the temp Claude Code settings.
  const freshData = mkdtempSync(join(tmpdir(), 'ts-smoke-'));
  let fresh: ElectronApplication;
  const before = `${JSON.stringify({ model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } }, null, 2)}\n`;

  const launchFresh = () => launchCopy(freshData);
  /** The open window whose page URL ends with `name`. */
  const windowOf = (name: string) =>
    vi.waitFor(
      () => {
        const page = fresh.windows().find((p) => p.url().endsWith(name));
        if (!page) throw new Error(`${name} not open yet`);
        return page;
      },
      { timeout: 5_000 },
    );
  const consentOpen = () => fresh.windows().some((p) => p.url().endsWith('consent.html'));
  const savedChoice = () => JSON.parse(readFileSync(join(freshData, 'settings.json'), 'utf8')).claudeHooks;
  const ourUrls = () => readFileSync(claudeFile, 'utf8').match(/http:\/\/127\.0\.0\.1:\d+\/hooks/g) ?? [];
  /** Clicks a consent button that closes the window: in page, as Playwright's click fails if the page closes under it. */
  const answer = (consent: Page, button: string) => consent.evaluate((button) => document.querySelector<HTMLElement>(button)!.click(), button);

  afterAll(async () => {
    await fresh?.close();
    rmSync(freshData, { recursive: true, force: true });
  });

  it('asks on first run with the exact entries, before writing anything; declining writes nothing and the app runs', async () => {
    rmSync(claudeFile, { force: true });
    fresh = await launchFresh();
    const consent = await windowOf('consent.html');

    await expect.poll(() => consent.locator('#file').textContent()).toBe(claudeFile);
    const entries = JSON.parse((await consent.locator('#json').textContent())!);
    expect(Object.keys(entries.hooks)).toEqual(['UserPromptSubmit', 'Stop', 'StopFailure', 'Notification', 'PostToolUse', 'SessionEnd']);
    expect(entries.hooks.Notification).toEqual([
      {
        matcher: 'permission_prompt',
        hooks: [
          {
            type: 'http',
            url: 'http://127.0.0.1:47615/hooks',
            timeout: 5,
            headers: { 'X-Claude-Bridge-Session': '$CLAUDE_CODE_BRIDGE_SESSION_ID' },
            allowedEnvVars: ['CLAUDE_CODE_BRIDGE_SESSION_ID'],
          },
        ],
      },
    ]);
    expect(existsSync(claudeFile)).toBe(false);

    await answer(consent, '#decline');

    await expect.poll(consentOpen).toBe(false);
    expect(existsSync(claudeFile)).toBe(false);
    expect(savedChoice()).toBe(false);
    expect(await fresh.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.getTitle()))).toEqual(
      expect.arrayContaining([INDICATOR, PEEK]),
    );
  });

  it('turns the hooks on beside the user hooks from Settings, and off again leaving the file as it was', async () => {
    writeFileSync(claudeFile, before);
    await openSettings(fresh);
    const settings = await windowOf('settings.html');
    const toggle = settings.locator('#hooks');
    await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('false');

    await toggle.click();
    await expect.poll(() => settings.locator('#hooks-status').textContent()).toBe('Hooks added');
    expect(await toggle.getAttribute('aria-checked')).toBe('true');
    expect(ourUrls()).toHaveLength(6);
    expect(JSON.parse(readFileSync(claudeFile, 'utf8')).hooks.Stop[0]).toEqual({ hooks: [{ type: 'command', command: 'say done' }] });
    expect(savedChoice()).toBe(true);

    await toggle.click();
    await expect.poll(() => settings.locator('#hooks-status').textContent()).toBe('Hooks removed');
    expect(readFileSync(claudeFile, 'utf8')).toBe(before);
    expect(savedChoice()).toBe(false);

    // Only the Settings page may switch them, and only the consent page may answer.
    expect(await invokeAs(fresh, 'indicator.html', 'hooks:set', true)).toBe('refused');
    expect(await invokeAs(fresh, 'settings.html', 'hooks:answer', true)).toBe('refused');
    expect(await invokeAs(fresh, 'settings.html', 'hooks:set', 'yes')).toBe('refused');
    expect(readFileSync(claudeFile, 'utf8')).toBe(before);
  });

  it('says so and changes nothing when the Claude Code settings are not plain JSON', async () => {
    await fresh.close();
    rmSync(join(freshData, 'settings.json'));
    const commented = '{\n  // mine\n  "model": "opus"\n}\n';
    writeFileSync(claudeFile, commented);
    rmSync(`${claudeFile}.terminal-sessions-backup`, { force: true });
    fresh = await launchFresh();
    const consent = await windowOf('consent.html');

    await consent.locator('#accept').click();

    await expect.poll(() => consent.locator('#status').textContent()).toMatch(/not plain JSON/);
    expect(consentOpen()).toBe(true);
    expect(readFileSync(claudeFile, 'utf8')).toBe(commented);
    expect(readdirSync(claudeDir)).toEqual(['settings.json']);
  });

  it('adds them on yes, and --remove-hooks takes exactly them out again, forgets the answer and quits', async () => {
    writeFileSync(claudeFile, before);
    const consent = await windowOf('consent.html');

    await answer(consent, '#accept');

    await expect.poll(consentOpen).toBe(false);
    expect(ourUrls()).toHaveLength(6);
    expect(savedChoice()).toBe(true);
    await fresh.close();

    const remover = spawn(electronBinary, ['.', '--remove-hooks', `--user-data-dir=${freshData}`], { stdio: 'ignore', env });
    const code = await new Promise((resolve) => remover.on('exit', resolve));

    expect(code).toBe(0);
    expect(readFileSync(claudeFile, 'utf8')).toBe(before);
    expect(savedChoice()).toBeUndefined(); // Forgotten: a reinstall asks again.
  });

  it("closing it unanswered (Esc) is Don't add: ours come out, the no is saved, and it isn't asked again", async () => {
    const ours = { hooks: [{ type: 'http', url: 'http://127.0.0.1:47615/hooks' }] };
    const parsed = JSON.parse(before);
    writeFileSync(claudeFile, JSON.stringify({ ...parsed, hooks: { Stop: [...parsed.hooks.Stop, ours] } }, null, 2));
    fresh = await launchFresh();
    const consent = await windowOf('consent.html');
    await expect.poll(() => consent.evaluate(() => document.activeElement?.id)).toBe('decline'); // Answerable once drawn.

    await consent.keyboard.press('Escape').catch(() => {}); // The page closes under Playwright.

    await expect.poll(consentOpen).toBe(false);
    await expect.poll(savedChoice).toBe(false); // Saved once main has seen the window close.
    expect(JSON.parse(readFileSync(claudeFile, 'utf8'))).toEqual(parsed);
    await fresh.close();

    fresh = await launchFresh();
    const titles = () => fresh.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.getTitle()));
    await expect.poll(titles).toContain(INDICATOR);
    expect(await titles()).not.toContain('Terminal-Sessions: Code session Status');
  });

  it('quitting while it is open is no answer: nothing is written, and the next start asks again', async () => {
    await fresh.close();
    rmSync(join(freshData, 'settings.json'));
    writeFileSync(claudeFile, before);
    fresh = await launchFresh();
    await windowOf('consent.html');

    await fresh.close();

    expect(existsSync(join(freshData, 'settings.json')) ? savedChoice() : undefined).toBeUndefined();
    expect(readFileSync(claudeFile, 'utf8')).toBe(before);
    fresh = await launchFresh();
    await windowOf('consent.html');
  });

  it('using the Settings switch while it is open answers it, even when the change fails', async () => {
    const commented = '{\n  // mine\n}\n';
    writeFileSync(claudeFile, commented);
    await windowOf('consent.html');
    await openSettings(fresh);
    const settings = await windowOf('settings.html');

    await settings.locator('#hooks').click();

    await expect.poll(() => settings.locator('#hooks-status').textContent()).toMatch(/not plain JSON/);
    await expect.poll(consentOpen).toBe(false);
    await settings.waitForTimeout(500); // Room for the consent window's closed handler, which must not decline.
    expect(readFileSync(claudeFile, 'utf8')).toBe(commented);
    expect(existsSync(join(freshData, 'settings.json')) ? savedChoice() : undefined).toBeUndefined();
  });

  it('Settings shows what the file holds: after --remove-hooks it reads Off on focus, and one click adds them back', async () => {
    writeFileSync(claudeFile, before);
    const settings = await windowOf('settings.html');
    const toggle = settings.locator('#hooks');
    await toggle.click();
    await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('true');

    const remover = spawn(electronBinary, ['.', '--remove-hooks', `--user-data-dir=${freshData}`], { stdio: 'ignore', env });
    expect(await new Promise((resolve) => remover.on('exit', resolve))).toBe(0);
    expect(readFileSync(claudeFile, 'utf8')).toBe(before);
    await settings.evaluate(() => window.dispatchEvent(new Event('focus')));

    await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('false');
    await toggle.click();
    await expect.poll(() => settings.locator('#hooks-status').textContent()).toBe('Hooks added');
    expect(ourUrls()).toHaveLength(6);
    expect(savedChoice()).toBe(true); // A real answer, given after the removal.
  });
});
