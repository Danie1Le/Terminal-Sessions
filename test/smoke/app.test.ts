import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createRequire } from 'node:module';
import { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';

// Launches the built app (run via `npm run test:smoke`, which builds first). Needs a display, not
// the network: every copy starts through network-log.cjs, which writes each request it makes to
// networkLog, checked last (#61). Runs as a fresh install, in a userData folder of its own, so it
// starts on the right edge (#18) and never touches the user's settings.
//
// Every describe passes on its own (`-t "^<describe name> "`), so none may rely on another (#91
// ruling): each reads the edge from the saved settings (currentEdge) or sets it, writes the
// transcript files it reads, and takes back the Statuses its hooks set. Tests inside one describe
// may build on each other only in a SEQUENTIAL describe that says why in one line.
let app: ElectronApplication;
let page: Page;
// Every temp folder by its real path: macOS's temp folder is a link (/var -> /private/var), and the
// app, a child's cwd and Electron's userData all read the real one (#11).
const temp = realpathSync(tmpdir());
const userData = mkdtempSync(join(temp, 'ts-smoke-'));
// Every launch gets a temp Claude Code config folder and home folder, so the hook installer (#7)
// can never reach the user's real ~/.claude/settings.json, and the Peek lists the fixture
// sessions (#56), never the user's own.
const claudeDir = mkdtempSync(join(temp, 'ts-smoke-claude-'));
const claudeFile = join(claudeDir, 'settings.json');
const fixtures = join(import.meta.dirname, '..', 'fixtures');
cpSync(join(fixtures, 'claude-config'), claudeDir, { recursive: true });

/**
 * Moves every timestamp in the copied transcript `file` by the same amount, so its newest is `ago`
 * ms before now. The fixtures were recorded days ago; the Session list shows only the last 48 hours
 * (#57), and an hour or more back no file reads as mid-turn Working (#60).
 */
function freshen(file: string, ago: number) {
  const text = readFileSync(file, 'utf8');
  const stamp = /"timestamp":"([^"]+)"/g;
  const newest = Math.max(...[...text.matchAll(stamp)].map(([, time]) => Date.parse(time)));
  const shift = Date.now() - ago - newest;
  writeFileSync(file, text.replace(stamp, (_, time: string) => `"timestamp":"${new Date(Date.parse(time) + shift).toISOString()}"`));
}
const HOUR_MS = 3_600_000;
freshen(join(claudeDir, 'projects', 'C--work-terminal-sessions', '2b7d4e10-8c3f-4a5b-9d6e-7f8a9b0c1d22.jsonl'), 1 * HOUR_MS);
freshen(join(claudeDir, 'projects', 'C--work-portfolio-site', '1f0c6a52-3a6e-4c7e-9b1e-5d2a4f0e8a11.jsonl'), 3 * HOUR_MS);
freshen(join(claudeDir, 'projects', '-home-dan-dotfiles', '3c9e5f21-9d4a-4b6c-8e7f-0a1b2c3d4e33.jsonl'), 20 * HOUR_MS);
const home = mkdtempSync(join(temp, 'ts-smoke-home-'));
// An empty temp CODEX_HOME, so the Peek never lists the user's own Codex threads (#133); the Codex
// describe copies the synthetic fixture threads in and takes them out again.
const codexDir = mkdtempSync(join(temp, 'ts-smoke-codex-'));
// The pretend Claude: the fake `claude` comes first on PATH and logs every call, so a run that
// would spend the user's tokens shows up in the log instead (spec #54: no test spends tokens).
const fakeClaudeLog = join(home, 'fake-claude-calls.jsonl');
/** Every request any copy of the app made this run, one per line (network-log.cjs). */
const networkLog = join(home, 'network.log');
/** The fake Claude's answer to a reply, as a test sets it (fake-claude.cjs); none: it replies "OK". */
const fakeClaudeMode = join(home, 'fake-claude-mode.json');
const env = {
  // One PATH: Windows spells it Path, and a copy holding both could let either win, the real claude's too.
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'PATH')),
  CLAUDE_CONFIG_DIR: claudeDir,
  CODEX_HOME: codexDir,
  HOME: home,
  USERPROFILE: home,
  PATH: `${join(fixtures, 'fake-claude')}${delimiter}${process.env.PATH}`,
  FAKE_CLAUDE_LOG: fakeClaudeLog,
  FAKE_CLAUDE_MODE_FILE: fakeClaudeMode,
  // The fake claude runs our hooks with the user's own profile, as Claude Code would (#63): Electron
  // started with the temp USERPROFILE crashes at start (see hookEnv).
  FAKE_HOOK_ENV: JSON.stringify({ HOME: process.env.HOME ?? '', USERPROFILE: process.env.USERPROFILE ?? '' }),
  NETWORK_LOG: networkLog,
  // Replies to desktop-app sessions are typed into the Claude app on Windows; off for every test but
  // the ones that type into a stand-in app (Reply into the Claude app), so none reaches the real one.
  TS_APP_TYPING: '0',
};
/** Saved by a copy that has answered the first-run hooks question (no), so only the overlay's windows open. */
const answered = { claudeHooks: false };
/** The settings.json of the app under test, and what it holds now. */
const settingsFile = join(userData, 'settings.json');
const readSettings = () => JSON.parse(readFileSync(settingsFile, 'utf8'));
writeFileSync(settingsFile, JSON.stringify(answered));
// What a build before #61 left: the embedded claude.ai's sign-in, beside another partition.
const oldClaudeData = join(userData, 'Partitions', 'claude');
mkdirSync(join(oldClaudeData, 'Network'), { recursive: true });
writeFileSync(join(oldClaudeData, 'Network', 'Cookies'), 'old sign-in');
mkdirSync(join(userData, 'Partitions', 'other'));

/** The Electron executable, as the `electron` package exports it to Node. */
const electronBinary = createRequire(import.meta.url)('electron') as string;

const INDICATOR = 'Terminal-Sessions Indicator';
const PEEK = 'Terminal-Sessions Peek';

type MenuItem = { label?: string; click?(): void; submenu?: MenuItem[] };
/** Launches another copy, in userData folder `dir`, that keeps each tray menu it builds (menu-entry.cjs). */
const launchCopy = (dir: string, extraEnv: Record<string, string> = {}) => electron.launch({ args: [join(import.meta.dirname, 'menu-entry.cjs'), `--user-data-dir=${dir}`], env: { ...env, ...extraEnv } });
/** Clicks the item at `labels` (a submenu's label, then its item's) in the latest tray menu `copy` built. */
const clickTrayItem = (copy: ElectronApplication, ...labels: string[]) =>
  copy.evaluate((_electron, labels) => {
    let items = (globalThis as unknown as { trayMenus: MenuItem[][] }).trayMenus.at(-1)!;
    let item: MenuItem | undefined;
    for (const label of labels) {
      item = items.find((each) => each.label === label)!;
      items = item.submenu ?? [];
    }
    item!.click!();
  }, labels);
/** Clicks Settings… in the latest tray menu `copy` built. */
const openSettings = (copy: ElectronApplication) => clickTrayItem(copy, 'Settings…');
/**
 * Clicks a consent button that closes the window: in page, as Playwright's click fails if the page
 * closes under it, and just after the evaluate returns, which the closing page beat on the macOS runner (#155).
 */
const answerConsent = (consent: Page, button: string) => consent.evaluate((button) => void setTimeout(() => document.querySelector<HTMLElement>(button)!.click()), button);
/** The open window of `copy` whose page URL ends with `name`, once it is there. */
const windowOf = (copy: ElectronApplication, name: string, timeout = 5_000) =>
  vi.waitFor(
    () => {
      const page = copy.windows().find((p) => p.url().endsWith(name));
      if (!page) throw new Error(`${name} not open yet`);
      return page;
    },
    { timeout },
  );

/**
 * State of the window whose page has this title, read in the main process. On macOS, `visible` is
 * the app's intent, from its own show and hide calls (menu-entry.cjs), not whether the window is on
 * screen: isVisible() there reads the window's occlusion too, inverted, so it says false for a shown
 * window whenever macOS reports it on screen (Electron 45 NativeWindowMac::IsVisible, #155). So a
 * macOS run misses a window shown or hidden another way (`focus()` on a hidden window, `app.show()`,
 * `app.hide()`); whether a window is really on screen is checked on Windows, which keeps isVisible().
 */
function windowState(title: string) {
  return app.evaluate(({ BrowserWindow }, title) => {
    const w = BrowserWindow.getAllWindows().find((w) => w.getTitle() === title);
    if (!w) throw new Error(`no window titled ${title}`);
    const { shownByApp } = globalThis as unknown as { shownByApp: (w: Electron.BrowserWindow) => boolean };
    return { visible: process.platform === 'darwin' ? shownByApp(w) && !w.isMinimized() : w.isVisible(), focused: w.isFocused() };
  }, title);
}

const peekVisible = async () => (await windowState(PEEK)).visible;
/** How many times the app has shown the Peek since it started (menu-entry.cjs). */
const peekShows = () =>
  app.evaluate(({ BrowserWindow }, title) => {
    const w = BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)!;
    return (globalThis as unknown as { showsOf: (w: Electron.BrowserWindow) => number }).showsOf(w);
  }, PEEK);

/** Presses a key in the Peek's page, as the keyboard would. */
function pressInPeek(key: string) {
  return app.evaluate(({ BrowserWindow }, [title, key]) => {
    BrowserWindow.getAllWindows()
      .find((w) => w.getTitle() === title)!
      .webContents.sendInputEvent({ type: 'keyDown', keyCode: key });
  }, [PEEK, key]);
}

/** One line of a Claude Code transcript for session `sessionId` in `cwd`, as the Provider reads it. */
function transcriptLine(sessionId: string, cwd: string, entry: object, timestamp = new Date().toISOString()) {
  return `${JSON.stringify({ sessionId, cwd, timestamp, ...entry })}\n`;
}

/** The Peek's own page (peek.html). */
const peekPage = () => app.windows().find((p) => p.url().endsWith('peek.html'))!;

/** Which of the Peek's two views is showing: the list or a thread. */
const showing = () => peekPage().evaluate(() => ({ list: !document.getElementById('list')!.hidden, thread: !document.getElementById('thread')!.hidden }));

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
 * the free side of the work area, beside the Peek. A fixed point won't do: on a small display
 * any one spot may be inside the Peek on one edge or the other.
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

/** A describe's tests one at a time, in file order: vitest 5's spelling of describe.sequential (#91 ruling). */
const SEQUENTIAL = { concurrent: false, shuffle: false } as const;

/** The edge the app under test draws on, as its settings.json says: right without one (#18). */
function currentEdge(): Edge {
  return existsSync(settingsFile) && readSettings().edge === 'left' ? 'left' : 'right';
}

/** Moves the app under test to `edge` from its tray menu, as a user does, and waits until it is saved. */
async function useEdge(edge: Edge) {
  if (currentEdge() === edge) return;
  await clickTrayItem(app, 'Position', edge === 'left' ? 'Left' : 'Right');
  await vi.waitFor(
    () => {
      if (currentEdge() !== edge) throw new Error(`not on the ${edge} edge yet`);
    },
    { timeout: 5_000 },
  );
}

/** Touches the screen edge the app draws on (or `edge`). */
const touchEdge = (edge: Edge = currentEdge()) =>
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

/**
 * Moves the cursor off the overlay, along the edge and onto the dots, until the Peek opens. A Peek
 * already open is held instead, by resting the cursor on its dots: moving away first starts its
 * 250 ms close countdown, which a slow runner lost to the steps below, so it closed (and reopened)
 * under the test's next click (#155). It counts as held once it has outlasted that countdown
 * without being shown again; else it is let close, and opened afresh.
 */
/** The Peek's close grace, src/overlay/overlay.ts PEEK_CLOSE_GRACE_MS: a wait that proves it stayed open must outlast it. */
const CLOSE_GRACE_MS = 250;

async function hoverIndicatorUntilPeekOpens(edge: Edge = currentEdge()) {
  if (await peekVisible()) {
    const shows = await peekShows();
    await moveCursorOntoIndicator();
    await new Promise((resolve) => setTimeout(resolve, CLOSE_GRACE_MS + 150)); // And a few pointer polls.
    if ((await peekVisible()) && (await peekShows()) === shows) return;
  }
  await moveCursorAway();
  await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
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
 * Where #56 puts the Peek on `edge` of `workArea`: 420 x 600 beside the 24 px Indicator, vertically
 * centred, shrunk to keep 16 px above and below on a short work area.
 */
function peekOn(edge: Edge, workArea: Electron.Rectangle): Electron.Rectangle {
  const width = Math.min(420, workArea.width - 24);
  const height = Math.min(600, workArea.height - 32);
  const x = edge === 'left' ? workArea.x + 24 : workArea.x + workArea.width - 24 - width;
  return { x, y: Math.round(workArea.y + (workArea.height - height) / 2), width, height };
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

/** Whether the app under test has quit, as a test that restarts it can leave it if it fails midway. */
let appClosed = true;

/** The extra environment of the latest launch, which a restart after a failed test keeps. */
let launchEnv: Record<string, string> = {};
/**
 * Starts the app, its requests and tray menus recorded (menu-entry.cjs), with the test's userData
 * folder and waits for the Indicator to show.
 */
async function launch(extraEnv: Record<string, string> = launchEnv) {
  launchEnv = extraEnv;
  app = await launchCopy(userData, extraEnv);
  appClosed = false;
  const launched = app;
  launched.once('close', () => {
    if (app === launched) appClosed = true; // Not once a later launch has taken its place.
  });
  // `screen` throws before the app is ready, which the macOS runner wasn't yet when launch resolved (#155).
  await app.evaluate(({ app }) => app.whenReady());
  // The main process polls the cursor for hover; feed it a fake one, so the real cursor can't interfere.
  await app.evaluate(({ screen }) => {
    const real = screen.getCursorScreenPoint.bind(screen);
    screen.getCursorScreenPoint = () => (globalThis as { fakeCursor?: Electron.Point }).fakeCursor ?? real();
  });
  await moveCursorAway();
  // The window is shown on ready-to-show; wait so it has painted before we inspect it, and for the
  // Peek's page, whose title names the window the tests find it by. Not vi.waitFor's default 1 s:
  // the macOS runner took 3 s from ready to showing the Indicator, and the Peek came later (#155).
  await vi.waitFor(
    async () => {
      page = app.windows().find((p) => p.url().endsWith('indicator.html'))!;
      if (!page || !(await windowState(INDICATOR)).visible) throw new Error('Indicator not shown yet');
      const peekLoaded = await app.evaluate(({ BrowserWindow }, title) => BrowserWindow.getAllWindows().some((w) => w.getTitle() === title), PEEK);
      if (!peekLoaded) throw new Error('Peek page not loaded yet');
    },
    { timeout: 10_000 },
  );
}

beforeAll(() => launch());

// A failed test can leave the app where no test starts from: the Peek open on a thread, a search or
// a form, summoned by the hotkey, a main-process function swapped for a stand-in, a Status set, the
// app's cursor on the dots, or the app closed mid-restart. Esc presses put back only some of that,
// and on macOS they checked a visibility that isn't the app's (#155), so one failure failed every
// test after it. A failed test restarts the app instead, on the same settings and files, so it fails
// only itself (#97). A passing test is left as it ended: a SEQUENTIAL describe's next test may go on
// from there.
afterEach(async ({ task }) => {
  if (task.result?.state !== 'fail') return;
  if (!appClosed) await closeOrKill(app);
  await launch();
}, 30_000);

/**
 * Closes a copy of the app, or kills it if closing throws or takes over 10 s (a hung main process),
 * so the restart after a failed test still fits the hook's 30 s. It waits for the process to exit
 * either way: a copy still running would hold the single-instance lock, and the next launch quit.
 */
async function closeOrKill(copy: ElectronApplication) {
  const closing = copy.close();
  closing.catch(() => {}); // Abandoned below if it hangs.
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([closing, new Promise((_, reject) => (timer = setTimeout(() => reject(new Error('close took over 10 s')), 10_000)))]);
  } catch {
    const child = copy.process();
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill('SIGKILL');
      await exited;
    }
  } finally {
    clearTimeout(timer);
  }
}

afterAll(async () => {
  await app?.close();
  rmSync(userData, { recursive: true, force: true });
  rmSync(claudeDir, { recursive: true, force: true });
  rmSync(codexDir, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe('Indicator window', () => {
  beforeAll(() => useEdge('right')); // A fresh install's edge; a no-op on one.

  it('runs in the test userData folder, not the user own', async () => {
    expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(userData);
  });

  it("deletes an earlier build's claude.ai sign-in data at start, and no other partition (#61)", async () => {
    await expect.poll(() => existsSync(oldClaudeData), { timeout: 5_000 }).toBe(false);
    expect(existsSync(join(userData, 'Partitions', 'other'))).toBe(true);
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

  // isVisibleOnAllWorkspaces reads only "can join all Spaces"; showing over full-screen apps is checked by hand (checklist M7).
  it.runIf(process.platform === 'darwin')('puts the Indicator and the Peek on every Space (#11)', async () => {
    const everySpace = await app.evaluate(({ BrowserWindow }, titles) => titles.map((title) => BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)!.isVisibleOnAllWorkspaces()), [INDICATOR, PEEK]);
    expect(everySpace).toEqual([true, true]);
  });

  // Closing a Peek the hotkey focused hides the app to give focus back (#11); the dots must stay.
  // In a copy of its own: hiding, then showing (which activates), the shared copy unsettled later tests.
  it.runIf(process.platform === 'darwin')('keeps the Indicator on screen while the app is hidden', async () => {
    const dir = mkdtempSync(join(temp, 'ts-smoke-hide-'));
    writeFileSync(join(dir, 'settings.json'), JSON.stringify(answered));
    const copy = await launchCopy(dir);
    try {
      // isVisible(), not the app's own show calls: app.hide() hides windows natively, which those
      // don't see. Its occlusion term (windowState) can only turn a true into a false, so a true here
      // still means the window is shown.
      const indicatorShown = (title: string) =>
        copy.evaluate(({ BrowserWindow }, title) => BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)?.isVisible() ?? false, title);
      await expect.poll(() => indicatorShown(INDICATOR), { timeout: 10_000 }).toBe(true);
      const state = await copy.evaluate(async ({ app, BrowserWindow }, title) => {
        app.hide();
        await new Promise((settled) => setTimeout(settled, 500));
        return { hidden: app.isHidden(), indicator: BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)!.isVisible() };
      }, INDICATOR);

      expect(state).toEqual({ hidden: true, indicator: true });
    } finally {
      await copy.close();
      rmSync(dir, { recursive: true, force: true });
    }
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
  beforeAll(() => useEdge('right'));

  it('is created hidden, frameless and always-on-top, large, just left of the right-edge Indicator', async () => {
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
    expect(win.bounds).toEqual(peekOn('right', win.workArea));
  });

  it('shows its own page with no Node in it, and no web page beside it (ADR 0002, #61)', async () => {
    const view = await app.evaluate(({ BrowserWindow, session, webContents }, title) => {
      const w = BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)!;
      const others = webContents.getAllWebContents().filter((c) => c.session !== session.defaultSession || !c.getURL().startsWith('file:'));
      return { childViews: w.contentView.children.length, otherPages: others.map((c) => c.getURL()) };
    }, PEEK);
    const nodeInPage = await peekPage().evaluate(() => [typeof require, typeof (globalThis as { process?: unknown }).process]);

    expect(view).toEqual({ childViews: 0, otherPages: [] });
    expect(nodeInPage).toEqual(['undefined', 'undefined']);
  });

  it('opens without taking focus after resting on the Indicator; Esc closes it', async () => {
    await hoverIndicatorUntilPeekOpens();
    expect((await windowState(PEEK)).focused).toBe(false);

    await pressInPeek('Escape');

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
    await pressInPeek('Escape');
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
    // Open, it is still the same size, fully inside the work area (the slide never resizes it).
    expect(slide.bounds).toEqual(peekOn('right', slide.workArea));
    await pressInPeek('Escape');
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
  });
});

// Sequential: the new-app session one test writes is what the next three change and read.
describe('Session list (#56)', SEQUENTIAL, () => {
  const projects = join(claudeDir, 'projects');
  /** Each row as the user reads it: Provider mark, title, where, age, and any note. */
  const rows = () =>
    peekPage().$$eval('#sessions > li:not(.group)', (items) =>
      items.map((li) => ({
        mark: li.querySelector('.mark')?.textContent,
        title: li.querySelector('.title')?.textContent,
        where: li.querySelector('.where')?.textContent,
        age: li.querySelector('.age')?.textContent,
        note: li.querySelector('.note')?.textContent ?? null,
      })),
    );
  const titles = async () => (await rows()).map((row) => row.title);
  /** Every file and folder under the fixture projects, with each file's text and modified time. */
  const snapshot = () =>
    Object.fromEntries(
      readdirSync(projects, { recursive: true, encoding: 'utf8' }).map((name) => {
        const path = join(projects, name);
        const info = statSync(path);
        return [name, info.isFile() ? `${info.mtimeMs} ${readFileSync(path, 'utf8')}` : 'folder'];
      }),
    );
  let before: Record<string, string>;
  beforeAll(() => (before = snapshot()));
  afterAll(() => rmSync(join(projects, 'C--work-new-app'), { recursive: true, force: true }));

  it("opens on this computer's Code sessions, newest first, each with its title, project, Provider and age", async () => {
    await hoverIndicatorUntilPeekOpens();

    await expect.poll(titles, { timeout: 5_000 }).toEqual([
      'Review the spike #2 write-up',
      'Move the contact form to its own route',
      'Sync the PowerShell profile across machines',
    ]);
    expect((await rows()).map(({ mark, where, note }) => ({ mark, where, note }))).toEqual([
      { mark: 'CC', where: 'Claude Code · terminal-sessions', note: null },
      { mark: 'CC', where: 'Claude Code · portfolio-site', note: null },
      { mark: 'CC', where: 'Claude Code · dotfiles', note: null },
    ]);
    // The fixture sessions are hours old (freshen): each row says when, in the list's short form.
    expect((await rows()).map(({ age }) => age)).toEqual(['1 h', '3 h', '20 h']);
  });

  it('shows a new session file, and new lines in one, without a restart', async () => {
    const folder = join(projects, 'C--work-new-app');
    mkdirSync(folder);
    const file = join(folder, '4d0a6b32-0e5b-4c7d-9f80-1b2c3d4e5f44.jsonl');
    const line = (entry: object) => transcriptLine('4d0a6b32', 'C:\\work\\new-app', entry);
    writeFileSync(file, line({ type: 'user', message: { role: 'user', content: 'Set up the new app' } }));

    await expect.poll(titles, { timeout: 5_000 }).toContain('Set up the new app');
    expect((await rows())[0]).toMatchObject({ title: 'Set up the new app', where: 'Claude Code · new-app', age: 'now' });

    appendFileSync(file, line({ type: 'ai-title', aiTitle: 'Scaffold the new app' }));
    await expect.poll(async () => (await titles())[0], { timeout: 5_000 }).toBe('Scaffold the new app');
  });

  it('lists a session it cannot read with a short note, and keeps working', async () => {
    // A file with nothing readable in it: listed with the note.
    writeFileSync(join(projects, 'C--work-new-app', 'unreadable.jsonl'), '\u0000\u0001 not json\n{"type": "user", "message"');
    // A folder named like a transcript is no file at all: skipped, never opened (a FIFO would block).
    mkdirSync(join(projects, 'C--work-new-app', 'folder.jsonl'));
    // A half-written line at the end of a live session is skipped, the rest still shown.
    appendFileSync(join(projects, 'C--work-new-app', '4d0a6b32-0e5b-4c7d-9f80-1b2c3d4e5f44.jsonl'), '{"type":"assistant","mess');

    await expect.poll(async () => (await rows()).find((row) => row.note !== null), { timeout: 5_000 }).toMatchObject({
      title: 'Untitled session',
      note: 'Couldn’t read this session’s file',
    });
    expect(await titles()).toContain('Scaffold the new app');
    expect((await rows()).filter((row) => row.note !== null)).toHaveLength(1);
    expect(await peekVisible()).toBe(true);
  });

  it('draws transcript text as text, never as markup', async () => {
    const title = '<img src=x onerror="document.title=1"><b>bold</b> & co';
    writeFileSync(join(projects, 'C--work-new-app', 'markup.jsonl'), `${JSON.stringify({ type: 'custom-title', customTitle: title, timestamp: new Date().toISOString() })}\n`);

    await expect.poll(titles, { timeout: 5_000 }).toContain(title);
    expect(await peekPage().locator('#sessions img, #sessions b').count()).toBe(0);
  });

  it('sends nothing off the computer: the page can make no request', async () => {
    let requests = 0;
    const server = createHttpServer((_req, res) => {
      requests++;
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

    await peekPage().evaluate(async (url) => {
      await fetch(url).catch(() => {});
      await new Promise((resolve) => Object.assign(new Image(), { src: url, onerror: resolve, onload: resolve }));
    }, url);
    server.close();

    expect(requests).toBe(0);
  });

  it('changed none of the fixture transcripts it read, and never ran the `claude` program', async () => {
    await pressInPeek('Escape');
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);

    const after = snapshot();
    for (const [name, content] of Object.entries(before)) expect(after[name], name).toBe(content);
    expect(existsSync(fakeClaudeLog)).toBe(false);
  });

  it('says so when there are no Code sessions, and lists them again once they are back', async () => {
    const saved = mkdtempSync(join(temp, 'ts-smoke-projects-'));
    cpSync(projects, saved, { recursive: true });
    rmSync(projects, { recursive: true, maxRetries: 5 });
    try {
      await hoverIndicatorUntilPeekOpens();
      await expect.poll(() => peekPage().locator('#empty').isVisible(), { timeout: 5_000 }).toBe(true);
      expect(await peekPage().locator('#tab-all .count').textContent()).toBe('0');
      expect(await peekPage().locator('#nothing').isVisible()).toBe(false); // The one note: no sessions at all.
      expect(await rows()).toEqual([]);
    } finally {
      cpSync(saved, projects, { recursive: true });
      rmSync(saved, { recursive: true, force: true });
    }

    await expect.poll(() => peekPage().locator('#empty').isVisible(), { timeout: 5_000 }).toBe(false);
    expect(Number(await peekPage().locator('#tab-all .count').textContent())).toBe((await rows()).length);
    await pressInPeek('Escape');
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
  });
});

// Sequential: a test may go on from the thread or list the one before left open.
describe('Thread view (#58)', SEQUENTIAL, () => {
  const projects = join(claudeDir, 'projects');
  const longFolder = join(projects, 'C--work-long-threads');
  const LONG_CWD = 'C:\\work\\long-threads';
  const SPIKE = 'Review the spike #2 write-up';
  /** A session run in the Claude desktop app: the Peek never replies to it. */
  const DESKTOP = 'Move the contact form to its own route';
  /** Each step of the open thread as the user reads it: who said what, or a tool's one line. */
  const steps = () =>
    peekPage().$$eval('#items > li', (items) =>
      items.map((li) =>
        li.classList.contains('tool')
          ? { tool: li.querySelector('.tool-name')?.textContent, target: li.querySelector('.target')?.textContent, change: li.querySelector('.change')?.textContent }
          : { who: li.querySelector('.who')?.textContent ?? null, text: li.querySelector('.text')?.textContent },
      ),
    );
  const row = (title: string) => peekPage().locator('#sessions .row', { hasText: title });
  /** Whether the thread is scrolled to its newest step. */
  const atNewest = () =>
    peekPage().evaluate(() => {
      const steps = document.getElementById('steps')!;
      return steps.scrollHeight > steps.clientHeight && steps.scrollTop + steps.clientHeight >= steps.scrollHeight - 1;
    });
  const focused = () => peekPage().evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.id ?? document.activeElement?.id ?? null);
  /** Writes a session of `n` long replies, `minutesAgo` old, into the long-thread project. */
  function writeLong(id: string, title: string, n: number, minutesAgo = 0) {
    const time = new Date(Date.now() - minutesAgo * 60_000).toISOString();
    const line = (entry: object) => transcriptLine(id, LONG_CWD, entry, time);
    const replies = Array.from({ length: n }, (_, i) =>
      line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `Reply ${i}: ${'a fairly long sentence '.repeat(6)}` }] } }),
    );
    writeFileSync(join(longFolder, `${id}.jsonl`), line({ type: 'custom-title', customTitle: title }) + replies.join(''));
  }
  /** Gives the open Peek keyboard focus, as the hotkey does. */
  const focusPeek = () =>
    app.evaluate(({ BrowserWindow }, title) => {
      const w = BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)!;
      w.focus();
      w.webContents.focus();
    }, PEEK);

  beforeAll(() => mkdirSync(longFolder, { recursive: true }));
  afterAll(() => rmSync(longFolder, { recursive: true, force: true }));

  it("opens a session's thread: header, the user's messages, the Agent's replies, one line per tool step", async () => {
    await hoverIndicatorUntilPeekOpens();
    await expect.poll(() => row(SPIKE).count(), { timeout: 5_000 }).toBe(1);

    await row(SPIKE).click();

    await expect.poll(steps, { timeout: 5_000 }).toEqual([
      { who: 'You', text: 'Read docs/research/0002-status-sources.md and check every claim against the logs.' },
      { tool: 'Read', target: 'docs/research/0002-status-sources.md', change: '' },
      { tool: 'Edit', target: 'docs/research/0002-status-sources.md', change: '+2 −2' },
      { tool: 'Bash', target: 'npm run test:smoke', change: '' },
      { who: 'Claude Code', text: 'Checked 14 claims against the two logs. Two needed a fix.' },
    ]);
    expect(await showing()).toEqual({ list: false, thread: true });
    expect(await peekPage().locator('#thread-title').textContent()).toBe(SPIKE);
    expect(await peekPage().locator('#thread-where').textContent()).toBe('Claude Code · terminal-sessions');
    expect(await peekPage().locator('#thread-mark').textContent()).toBe('CC');
    expect(await peekPage().locator('#earlier').isVisible()).toBe(false);
  });

  it('follows the open session: a new reply appears without reopening it', async () => {
    const file = join(projects, 'C--work-terminal-sessions', '2b7d4e10-8c3f-4a5b-9d6e-7f8a9b0c1d22.jsonl');
    const before = readFileSync(file);
    const reply = { type: 'assistant', timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'One more thing.' }] } };
    appendFileSync(file, `${JSON.stringify(reply)}\n`);
    try {
      await expect.poll(async () => (await steps()).at(-1), { timeout: 5_000 }).toEqual({ who: null, text: 'One more thing.' });
    } finally {
      writeFileSync(file, before);
    }
  });

  it('Back returns to the list; a thread that could not be read says so', async () => {
    await peekPage().locator('#back').click();
    expect(await showing()).toEqual({ list: true, thread: false });
    // The row opened with the mouse is now the list's one tab stop, so Tab returns to it.
    expect(await peekPage().locator('#sessions .row[tabindex="0"] .title').allTextContents()).toEqual([SPIKE]);

    // A file with nothing readable in it: listed with a note, and its thread says the same.
    writeFileSync(join(longFolder, 'unreadable-thread.jsonl'), '\u0000\u0001 not json\n{"type": "user", "message"');
    await expect.poll(() => row('Untitled session').count(), { timeout: 5_000 }).toBe(1);
    await row('Untitled session').click();
    await expect.poll(() => peekPage().locator('#thread-note').textContent(), { timeout: 5_000 }).toBe('Couldn’t read this session’s file');
    expect(await steps()).toEqual([]);
    await peekPage().locator('#back').click();
  });

  it('draws message text as text, never as markup', async () => {
    const markup = '<img src=x onerror="document.title=1"> <b>bold</b> **stars** & co';
    const entry = (fields: object) => transcriptLine('markup-thread', LONG_CWD, fields);
    writeFileSync(
      join(longFolder, 'markup-thread.jsonl'),
      entry({ type: 'custom-title', customTitle: 'Markup thread' }) +
        entry({ type: 'user', message: { role: 'user', content: markup } }) +
        entry({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: markup }] } }),
    );
    await expect.poll(() => row('Markup thread').count(), { timeout: 5_000 }).toBe(1);

    await row('Markup thread').click();

    await expect.poll(steps, { timeout: 5_000 }).toEqual([
      { who: 'You', text: markup },
      { who: 'Claude Code', text: markup },
    ]);
    expect(await peekPage().locator('#items img, #items b').count()).toBe(0);
    expect(await peekPage().title()).toBe('Terminal-Sessions Peek');
    await peekPage().locator('#back').click();
  });

  it('opens a long thread at its newest step, keeps at most 200 steps, and says older ones are left out', async () => {
    writeLong('long-thread', 'A long thread', 250);
    await expect.poll(() => row('A long thread').count(), { timeout: 5_000 }).toBe(1);

    await row('A long thread').click();

    await expect.poll(async () => (await steps()).at(-1)?.text, { timeout: 5_000 }).toMatch(/^Reply 249:/);
    expect(await steps()).toHaveLength(200);
    expect(await atNewest()).toBe(true);
    expect(await peekPage().locator('#earlier').isVisible()).toBe(true);
    // It scrolls back through the older steps.
    await peekPage().locator('#steps').evaluate((steps) => (steps.scrollTop = 0));
    expect(await peekPage().locator('#items > li').first().isVisible()).toBe(true);
    await peekPage().locator('#back').click();
  });

  it('works from the keyboard: arrows move through the list, Enter opens, Esc goes back where it was, a second Esc closes', async () => {
    // Enough sessions that the list scrolls.
    for (let i = 0; i < 24; i++) writeLong(`filler-${i}`, `Filler session ${i}`, 2, 10 + i);
    await expect.poll(() => row('Filler session 23').count(), { timeout: 5_000 }).toBe(1);
    await focusPeek();

    // From the top of the page, the tabs come first (#57), then the list's one tab stop.
    await peekPage().evaluate(() => document.getElementById('list')!.focus());
    await peekPage().keyboard.press('Tab');
    expect(await focused()).toBe('tab-all');
    await peekPage().keyboard.press('Tab');
    const first = await focused();
    expect(await peekPage().evaluate(() => document.activeElement?.classList.contains('row'))).toBe(true);
    for (let i = 0; i < 20; i++) await peekPage().keyboard.press('ArrowDown');
    const chosen = await focused();
    expect(chosen).not.toBe(first);
    const scroll = await peekPage().locator('#list-scroll').evaluate((list) => list.scrollTop);
    expect(scroll).toBeGreaterThan(0); // The selection scrolled into view.
    const title = await peekPage().evaluate(() => document.activeElement?.querySelector('.title')?.textContent);

    await peekPage().keyboard.press('Enter');

    await expect.poll(() => peekPage().locator('#thread-title').textContent(), { timeout: 5_000 }).toBe(title);
    expect(await showing()).toEqual({ list: false, thread: true });

    await pressInPeek('Escape');

    await expect.poll(showing, { timeout: 2_000 }).toEqual({ list: true, thread: false });
    expect(await peekVisible()).toBe(true);
    expect(await peekPage().locator('#list-scroll').evaluate((list) => list.scrollTop)).toBe(scroll);
    expect(await focused()).toBe(chosen);
    await peekPage().keyboard.press('ArrowUp');
    expect(await focused()).not.toBe(chosen);

    await pressInPeek('Escape');

    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
  });

  /**
   * Makes the main process answer `peek:thread` after `delayMs`, or fail, until the returned function
   * puts the real answer back: the Peek's reading and failed-read states can't be seen otherwise.
   * Counts each read meanwhile (threadReads).
   */
  async function slowThread(delayMs: number, fail = false) {
    await app.evaluate(
      ({ ipcMain }, [delayMs, fail]) => {
        // Electron's internal table of the functions given to ipcMain.handle.
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (event: unknown, value: unknown) => unknown> })._invokeHandlers;
        const real = handlers.get('peek:thread')!;
        const kept = globalThis as { realThread?: unknown; threadReads?: number };
        kept.realThread = real;
        kept.threadReads = 0;
        handlers.set('peek:thread', async (event, value) => {
          kept.threadReads!++;
          await new Promise((resolve) => setTimeout(resolve, delayMs as number));
          if (fail) throw new Error('read failed');
          return real(event, value);
        });
      },
      [delayMs, fail] as const,
    );
    return () =>
      app.evaluate(({ ipcMain }) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, unknown> })._invokeHandlers;
        handlers.set('peek:thread', (globalThis as { realThread?: unknown }).realThread);
      });
  }
  /** How many times the Peek read a thread since slowThread was last called. */
  const threadReads = () => app.evaluate(() => (globalThis as { threadReads?: number }).threadReads);
  const note = () => peekPage().locator('#thread-note');

  it('says it is reading while the thread is on its way, then shows it', async () => {
    const restore = await slowThread(1_500);
    try {
      await hoverIndicatorUntilPeekOpens();
      await row(SPIKE).click();

      await expect.poll(() => note().textContent(), { timeout: 3_000 }).toBe('Reading this session…');
      expect(await note().evaluate((el) => el.classList.contains('reading'))).toBe(true);
      expect(await steps()).toEqual([]);
      await expect.poll(async () => (await steps()).length, { timeout: 5_000 }).toBe(5);
      expect(await note().isHidden()).toBe(true);
    } finally {
      await restore();
    }
    await peekPage().locator('#back').click();
  });

  it('says so when a session has nothing to show yet, and when its thread cannot be read', async () => {
    writeFileSync(join(longFolder, 'empty-thread.jsonl'), transcriptLine('empty-thread', LONG_CWD, { type: 'custom-title', customTitle: 'Empty thread' }));
    await hoverIndicatorUntilPeekOpens();
    await expect.poll(() => row('Empty thread').count(), { timeout: 5_000 }).toBe(1);

    await row('Empty thread').click();

    await expect.poll(() => note().textContent(), { timeout: 5_000 }).toBe('Nothing in this session yet');
    expect(await steps()).toEqual([]);
    await peekPage().locator('#back').click();

    const restore = await slowThread(0, true);
    try {
      await row(SPIKE).click();
      await expect.poll(() => note().textContent(), { timeout: 5_000 }).toBe('Couldn’t read this session');
      expect(await steps()).toEqual([]);
    } finally {
      await restore();
    }
    await peekPage().locator('#back').click();
  });

  it('keeps a thread still while its reader is scrolled up, offers "New steps", and follows again from the newest step', async () => {
    writeLong('moving-thread', 'Moving thread', 60);
    const file = join(longFolder, 'moving-thread.jsonl');
    const reply = (text: string) => transcriptLine('moving-thread', LONG_CWD, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
    await hoverIndicatorUntilPeekOpens();
    await expect.poll(() => row('Moving thread').count(), { timeout: 5_000 }).toBe(1);
    await row('Moving thread').click();
    await expect.poll(atNewest, { timeout: 5_000 }).toBe(true);
    const newStepsButton = peekPage().locator('#new-steps-slot button');
    expect(await newStepsButton.count()).toBe(0);

    // Scrolled up, with a mark on the first step so a redraw would show.
    await peekPage().evaluate(() => {
      const scroller = document.getElementById('steps')!;
      scroller.scrollTop = 0;
      (document.querySelector('#items > li') as HTMLElement & { seen?: boolean }).seen = true;
    });
    const view = () =>
      peekPage().evaluate(() => ({
        top: document.getElementById('steps')!.scrollTop,
        count: document.querySelectorAll('#items > li').length,
        kept: (document.querySelector('#items > li') as HTMLElement & { seen?: boolean }).seen === true,
      }));
    expect(await view()).toEqual({ top: 0, count: 60, kept: true });

    appendFileSync(file, reply('A new reply'));

    await expect.poll(() => newStepsButton.count(), { timeout: 5_000 }).toBe(1);
    expect(await newStepsButton.textContent()).toBe('New steps');
    expect(await peekPage().locator('#new-steps-slot').getAttribute('role')).toBe('status'); // Announced politely.
    expect(await view()).toEqual({ top: 0, count: 60, kept: true }); // Nothing moved, nothing redrawn.

    // The button jumps to the newest step and follows again.
    await newStepsButton.click();

    await expect.poll(async () => (await steps()).at(-1)?.text, { timeout: 2_000 }).toBe('A new reply');
    expect(await atNewest()).toBe(true);
    expect(await newStepsButton.count()).toBe(0);
    expect(await focused()).toBe('steps');
    appendFileSync(file, reply('Another reply'));
    await expect.poll(async () => (await steps()).at(-1)?.text, { timeout: 5_000 }).toBe('Another reply');
    expect(await atNewest()).toBe(true);

    // Reaching the newest step by scrolling also resumes.
    await peekPage().evaluate(() => (document.getElementById('steps')!.scrollTop = 0));
    appendFileSync(file, reply('A third reply'));
    await expect.poll(() => newStepsButton.count(), { timeout: 5_000 }).toBe(1);
    await peekPage().evaluate(() => {
      const scroller = document.getElementById('steps')!;
      scroller.scrollTop = scroller.scrollHeight;
    });

    await expect.poll(async () => (await steps()).at(-1)?.text, { timeout: 2_000 }).toBe('A third reply');
    expect(await newStepsButton.count()).toBe(0);
    await peekPage().locator('#back').click();
  });

  it('goes back to the list when the Peek closes, reads no thread while it is closed, and opens again on the list (#91 ruling)', async () => {
    const file = join(projects, 'C--work-terminal-sessions', '2b7d4e10-8c3f-4a5b-9d6e-7f8a9b0c1d22.jsonl');
    const before = readFileSync(file);
    await hoverIndicatorUntilPeekOpens();
    await row(SPIKE).click();
    await expect.poll(async () => (await steps()).length, { timeout: 5_000 }).toBe(5);
    const restore = await slowThread(0); // Counts each read from here on.
    try {
      await moveCursorAway(); // The pointer leaves: the Peek closes.
      await expect.poll(peekVisible, { timeout: 5_000 }).toBe(false);
      expect(await showing()).toEqual({ list: true, thread: false });
      // A busy session: a new step every half second while the Peek is closed, each heard by the list.
      for (let i = 0; i < 6; i++) {
        const reply = { type: 'assistant', timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: `Written while hidden ${i}.` }] } };
        appendFileSync(file, `${JSON.stringify(reply)}\n`);
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      await expect.poll(() => row(SPIKE).locator('.age').textContent(), { timeout: 3_000 }).toBe('now');
      expect(await threadReads()).toBe(0);

      await hoverIndicatorUntilPeekOpens();

      expect(await showing()).toEqual({ list: true, thread: false });
      await peekPage().waitForTimeout(1_500); // A list push or two: still on the list, still nothing read.
      expect(await showing()).toEqual({ list: true, thread: false });
      expect(await threadReads()).toBe(0);
    } finally {
      await restore();
      writeFileSync(file, before);
    }
    await pressInPeek('Escape');
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
  });

  it('updates the list in place: the focused row is the same node, and nothing scrolls unless the reader did', async () => {
    await hoverIndicatorUntilPeekOpens();
    await focusPeek();
    await expect.poll(() => row('Filler session 23').count(), { timeout: 5_000 }).toBe(1);
    await row('Filler session 10').focus();
    // The reader scrolls the list away from the focused row with the wheel.
    const marked = await peekPage().evaluate(() => {
      const button = document.activeElement as HTMLElement & { same?: boolean };
      button.same = true;
      document.getElementById('list-scroll')!.scrollTop = 0;
      return button.dataset.id!;
    });

    // The focused session gets a new title and the newest activity: its row is patched and moves to the top.
    appendFileSync(join(longFolder, `${marked}.jsonl`), transcriptLine(marked, LONG_CWD, { type: 'custom-title', customTitle: 'Renamed in place' }));

    // To the top of Last 48 hours: a session reading as Working from its file is grouped above it (#57).
    await expect.poll(() => peekPage().locator('#sessions > li[data-status="idle"]').first().textContent(), { timeout: 5_000 }).toContain('Renamed in place');
    expect(await peekPage().evaluate(() => ({ same: (document.activeElement as HTMLElement & { same?: boolean }).same === true, scrolled: document.getElementById('list-scroll')!.scrollTop }))).toEqual({
      same: true,
      scrolled: 0,
    });
  });

  it('after Back, shows the row that was opened even if the list re-sorted while the thread was open', async () => {
    await hoverIndicatorUntilPeekOpens();
    await expect.poll(() => row('Filler session 22').count(), { timeout: 5_000 }).toBe(1);
    await peekPage().evaluate(() => {
      const list = document.getElementById('list-scroll')!;
      list.scrollTop = list.scrollHeight;
    });
    await row('Filler session 22').click();
    await expect.poll(() => peekPage().locator('#thread-title').textContent(), { timeout: 5_000 }).toBe('Filler session 22');
    // Its new activity sorts it to the top of the list, away from the scroll position Back restores.
    appendFileSync(join(longFolder, 'filler-22.jsonl'), transcriptLine('filler-22', LONG_CWD, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'More.' }] } }));
    await expect.poll(async () => (await steps()).at(-1)?.text, { timeout: 5_000 }).toBe('More.');

    await peekPage().locator('#back').click();

    expect(await focused()).toBe('filler-22');
    const inView = await peekPage().evaluate(() => {
      const rect = document.activeElement!.getBoundingClientRect();
      const list = document.getElementById('list-scroll')!.getBoundingClientRect();
      return rect.top >= list.top - 1 && rect.bottom <= list.bottom + 1;
    });
    expect(inView).toBe(true);
  });

  it('Open Claude opens the Claude app through its one fixed link, and says so when it cannot', async () => {
    // Stands in for the OS: records what would open instead of opening the real Claude app.
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as { opened?: string[] }).opened = opened;
      shell.openExternal = async (url: string) => {
        opened.push(url);
      };
    });
    await hoverIndicatorUntilPeekOpens();
    await row(DESKTOP).click();

    await peekPage().locator('#open-claude').click();

    await expect.poll(() => app.evaluate(() => (globalThis as { opened?: string[] }).opened)).toEqual(['claude://code/new']);
    expect(await peekPage().locator('#open-note').textContent()).toBe('Reply in the Claude app: find this session in its Code list');

    // No Claude app to open it with.
    await app.evaluate(({ shell }) => {
      shell.openExternal = async () => {
        throw new Error('Failed to open');
      };
    });
    await peekPage().locator('#open-claude').click();

    await expect.poll(() => peekPage().locator('#open-note').textContent()).toBe('Couldn’t open the Claude app. Is it installed?');
    await peekPage().locator('#back').click();
  });

  /** Opens `title`'s thread in a Peek opened by hover, from the list. */
  async function openThreadOf(title: string) {
    if (!(await peekVisible())) await hoverIndicatorUntilPeekOpens();
    if (await peekPage().locator('#thread').isVisible()) await peekPage().locator('#back').click();
    await row(title).click();
    await expect.poll(() => peekPage().locator('#thread-title').textContent()).toBe(title);
  }
  const consentOpen = () => app.windows().some((p) => p.url().endsWith('consent.html'));
  /** Clicks Add hooks… in the open thread's foot and waits for the consent window it opens. */
  async function addHooksFromFoot() {
    await expect.poll(peekVisible).toBe(true); // A click on a Peek sliding away may reach no one.
    await peekPage().locator('#open-hooks').click();
    const consent = await windowOf(app, 'consent.html', 10_000);
    expect(await consent.locator('h1').textContent()).toBe('Show the Status of your Code sessions?');
    return consent;
  }
  /** One of our entries, as an install leaves it. */
  const ourEntry = () => ({ hooks: [{ type: 'command', command: electronBinary, args: ['--terminal-sessions-hook', join(userData, 'hook-channel')], timeout: 5 }] });
  const fileOrNull = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : null);
  /** Puts `path` back exactly as `text` had it (null: no file). */
  const restore = (path: string, text: string | null) => (text === null ? rmSync(path, { force: true }) : writeFileSync(path, text));

  it('asks for the hooks, not Open Claude, for a terminal-run session while they are off; closing their window changes nothing, even with some of ours there (#137)', async () => {
    const claudeBefore = fileOrNull(claudeFile);
    // Hooks taken partly out by hand: one of ours is left, SessionStart isn't, so replies need the hooks.
    writeFileSync(claudeFile, JSON.stringify({ model: 'opus', hooks: { Stop: [ourEntry()] } }, null, 2));
    const claudeNow = readFileSync(claudeFile, 'utf8');
    const appNow = readFileSync(settingsFile, 'utf8');
    try {
      await openThreadOf(SPIKE);
      expect(await peekPage().locator('#open-note').textContent()).toBe('Replying from here needs Terminal-Sessions’ Code session hooks');
      expect(await peekPage().locator('#open-claude').isVisible()).toBe(false);
      expect(await peekPage().locator('#composer').isVisible()).toBe(false);
      await addHooksFromFoot();

      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('consent.html'))?.close());
      await expect.poll(consentOpen).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 500)); // Room for main's closed handler, which must write nothing.

      expect(readFileSync(claudeFile, 'utf8')).toBe(claudeNow);
      expect(readFileSync(settingsFile, 'utf8')).toBe(appNow);

      // A session run in the desktop app keeps Open Claude, hooks or not.
      await openThreadOf(DESKTOP);
      expect(await peekPage().locator('#open-claude').isVisible()).toBe(true);
      expect(await peekPage().locator('#open-hooks').isVisible()).toBe(false);
      expect(await peekPage().locator('#open-note').textContent()).toBe('Reply in the Claude app: find this session in its Code list');
      await peekPage().locator('#back').click();
    } finally {
      restore(claudeFile, claudeBefore);
    }
  });

  it('after Add hooks, the foot says replying waits for its terminal, never Open Claude (#137)', async () => {
    const claudeBefore = fileOrNull(claudeFile);
    const appBefore = readFileSync(settingsFile, 'utf8');
    try {
      await openThreadOf(SPIKE);
      const consent = await addHooksFromFoot();
      await expect.poll(() => consent.evaluate(() => (document.getElementById('accept') as HTMLButtonElement).disabled)).toBe(false);
      await consent.evaluate(() => document.getElementById('accept')!.click()).catch(() => {}); // The page closes under it.
      await expect.poll(consentOpen).toBe(false);
      expect(readFileSync(claudeFile, 'utf8')).toContain('SessionStart');

      // SessionStart is in now, so the foot changes without reopening the thread.
      await openThreadOf(SPIKE);
      await expect.poll(() => peekPage().locator('#open-note').textContent()).toBe('Replying from here works once this session closes in a terminal with the hooks on');
      expect(await peekPage().locator('#open-hooks').isVisible()).toBe(false);
      expect(await peekPage().locator('#open-claude').isVisible()).toBe(false);
      await peekPage().locator('#back').click();
    } finally {
      // Off again as a user would turn them off, then both files exactly as they were.
      await openSettings(app);
      const settings = await windowOf(app, 'settings.html');
      await expect.poll(() => settings.locator('#hooks').getAttribute('aria-checked')).toBe('true');
      await settings.locator('#hooks').click();
      await expect.poll(() => settings.locator('#hooks').getAttribute('aria-checked')).toBe('false');
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('settings.html'))?.close());
      restore(claudeFile, claudeBefore);
      writeFileSync(settingsFile, appBefore);
    }
  });

  it('answers only the Peek page, and only with a session id', async () => {
    // Its own recording stand-in for the OS, so this test needs no other one to have run.
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as { opened?: string[] }).opened = opened;
      shell.openExternal = async (url: string) => {
        opened.push(url);
      };
    });
    expect(await invokeAs(app, 'peek.html', 'peek:thread', '../C--work-terminal-sessions/2b7d4e10-8c3f-4a5b-9d6e-7f8a9b0c1d22')).toBe('refused');
    expect(await invokeAs(app, 'peek.html', 'peek:thread', { id: 'x' })).toBe('refused');
    expect(await invokeAs(app, 'indicator.html', 'peek:thread', '2b7d4e10-8c3f-4a5b-9d6e-7f8a9b0c1d22')).toBe('refused');
    expect(await invokeAs(app, 'indicator.html', 'peek:open-claude', undefined)).toBe('refused');
    expect(await invokeAs(app, 'peek.html', 'peek:open-claude', 'https://example.com')).toBe('refused');
    expect(await app.evaluate(() => (globalThis as { opened?: string[] }).opened)).toEqual([]);
  });

  it('never ran the `claude` program', async () => {
    await pressInPeek('Escape');
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
    expect(existsSync(fakeClaudeLog)).toBe(false);
  });
});

// Sequential: each test goes on from the list or thread the one before left open.
describe('Codex threads in the Peek (#133)', SEQUENTIAL, () => {
  const sessions = join(codexDir, 'sessions');
  const index = join(codexDir, 'session_index.jsonl');
  const DONE = { id: '0193f2a0-7c1e-7a10-9b2c-3d4e5f601a01', title: 'Invoice webhook retries', file: join(sessions, '2026', '12', '08', 'rollout-2026-12-08T09-12-03-0193f2a0-7c1e-7a10-9b2c-3d4e5f601a01.jsonl') };
  const WORKING = { id: '0193f2b4-1d2e-7f30-8a4b-5c6d7e8f9b02', title: 'Why does the sync test flake on CI?', file: join(sessions, '2026', '12', '08', 'rollout-2026-12-08T10-40-15-0193f2b4-1d2e-7f30-8a4b-5c6d7e8f9b02.jsonl') };
  const COLD = { id: '0193c8e1-5a6b-7c70-9d8e-0f1a2b3c4d03', title: 'Summarise the open TODOs in src/', file: join(sessions, '2026', '11', '28', 'rollout-2026-11-28T16-05-44-0193c8e1-5a6b-7c70-9d8e-0f1a2b3c4d03.jsonl') };
  const SUBAGENT = join(sessions, '2026', '12', '08', 'rollout-2026-12-08T09-12-08-0193f2a9-2b3c-7d40-a5b6-c7d8e9f0a104.jsonl');
  const BROKEN = join(sessions, '2026', '12', '09', 'rollout-2026-12-09T08-00-00-0193f300-0000-7000-8000-00000000000e.jsonl.zst');
  /** Each row as the user reads it: mark, title, where, Status and any note. */
  const rows = () =>
    peekPage().$$eval('#sessions > li:not(.group)', (items) =>
      items.map((li) => ({
        mark: li.querySelector('.mark')?.textContent,
        title: li.querySelector('.title')?.textContent,
        where: li.querySelector('.where')?.textContent,
        status: li.dataset.status,
        note: li.querySelector('.note')?.textContent ?? null,
      })),
    );
  const row = (title: string) => peekPage().locator('#sessions .row', { hasText: title });
  /** Every file under the Codex folder, with its bytes and modified time. */
  const snapshot = () =>
    Object.fromEntries(
      readdirSync(codexDir, { recursive: true, encoding: 'utf8' }).map((name) => {
        const path = join(codexDir, name);
        const info = statSync(path);
        return [name, info.isFile() ? `${info.mtimeMs} ${readFileSync(path).toString('base64')}` : 'folder'];
      }),
    );
  let before: Record<string, string>;

  beforeAll(() => {
    cpSync(join(fixtures, 'codex-home'), codexDir, { recursive: true });
    freshen(DONE.file, 2 * HOUR_MS);
    freshen(WORKING.file, 60_000); // A minute ago: still Working (#60).
    freshen(SUBAGENT, 2 * HOUR_MS);
    freshen(COLD.file, 5 * HOUR_MS);
    // Compressed in place, as Codex does to a rollout untouched for 7 days.
    writeFileSync(`${COLD.file}.zst`, zstdCompressSync(readFileSync(COLD.file)));
    rmSync(COLD.file);
    before = snapshot();
  });
  afterAll(async () => {
    // Their rows go next, but the overlay would track their Status for 30 minutes: forget it while
    // Codex still lists them, as only Codex's own hooks may speak for its threads (#149).
    await forgetStatusesOf('codex', WORKING.id, DONE.id, COLD.id);
    rmSync(sessions, { recursive: true, force: true });
    rmSync(index, { force: true });
  });

  it("lists Codex threads beside Claude Code's, marked CX, a compressed one too, and no sub-agent's", async () => {
    await hoverIndicatorUntilPeekOpens();

    await expect.poll(async () => (await rows()).filter(({ mark }) => mark === 'CX').length, { timeout: 5_000 }).toBe(3);
    const listed = await rows();
    expect(listed.filter(({ mark }) => mark === 'CX').map(({ title, where, note }) => ({ title, where, note }))).toEqual([
      { title: WORKING.title, where: 'Codex · notes-app', note: null },
      { title: DONE.title, where: 'Codex · billing-api', note: null },
      { title: COLD.title, where: 'Codex · terminal-sessions', note: null },
    ]);
    expect(listed.some(({ mark }) => mark === 'CC')).toBe(true);
    expect(listed.map(({ title }) => title)).not.toContain('Review the retry change');
  });

  it('shows Working for a Codex thread whose newest turn has not ended, from its file alone', async () => {
    await expect.poll(async () => (await rows()).find(({ title }) => title === WORKING.title)?.status, { timeout: 5_000 }).toBe('working');
    expect((await rows()).find(({ title }) => title === DONE.title)?.status).not.toBe('working');
  });

  it("opens a Codex thread: its steps, the Agent named Codex, and no Open Claude, composer or Approval", async () => {
    await row(DONE.title).click();

    await expect.poll(() => peekPage().locator('#items > li').count(), { timeout: 5_000 }).toBe(4);
    expect(await peekPage().locator('#items .who').allTextContents()).toEqual(['You', 'Codex']);
    expect(await peekPage().locator('#items .tool-name').allTextContents()).toEqual(['shell_command', 'apply_patch']);
    expect(await peekPage().locator('#items .change').allTextContents()).toEqual(['', '+2 −1']);
    expect(await peekPage().locator('#thread-mark').textContent()).toBe('CX');
    expect(await peekPage().locator('#thread-where').textContent()).toBe('Codex · billing-api');
    expect(await peekPage().locator('#open-note').textContent()).toBe('Reply in Codex: find this session there');
    expect(await peekPage().locator('#open-claude').isVisible()).toBe(false);
    expect(await peekPage().locator('#open-hooks').isVisible()).toBe(false);
    expect(await peekPage().locator('#composer').isVisible()).toBe(false);
    expect(await peekPage().locator('#approval').isVisible()).toBe(false);
  });

  it('opens a compressed thread', async () => {
    await peekPage().locator('#back').click();
    await row(COLD.title).click();

    await expect.poll(() => peekPage().locator('#items .text').allTextContents(), { timeout: 5_000 }).toEqual([
      'Summarise the open TODOs in src/',
      'There are two TODOs: one in src/a.ts and one in src/b.ts.',
      'Now fix them',
    ]);
    await peekPage().locator('#back').click();
  });

  it('lists a compressed rollout it cannot read with a short note, and keeps the rest', async () => {
    mkdirSync(join(sessions, '2026', '12', '09'), { recursive: true });
    writeFileSync(BROKEN, 'not zstd at all');
    try {
      await expect.poll(async () => (await rows()).find(({ note }) => note !== null), { timeout: 5_000 }).toMatchObject({ mark: 'CX', title: 'Untitled session', note: 'Couldn’t read this session’s file' });
      expect((await rows()).filter(({ mark }) => mark === 'CX')).toHaveLength(4);
    } finally {
      rmSync(BROKEN);
    }
  });

  it('changed none of the Codex files it read, and never ran the `claude` program', async () => {
    await pressInPeek('Escape');
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);

    expect(snapshot()).toEqual({ ...before, [join('sessions', '2026', '12', '09')]: 'folder' });
    expect(existsSync(fakeClaudeLog)).toBe(false);
  });

  it("shows a Codex thread's live Status from Codex hooks (#149): Working, then Needs approval at once, then Done; Interrupt is Idle", async () => {
    /** Runs the forwarder as a Codex hook entry does, for DONE's thread, with Codex's payload keys. */
    const codexHook = (payload: object, id = DONE.id) => runHook({ session_id: id, turn_id: 'turn-x', cwd: 'C:\\work\\billing-api', model: 'gpt-5', ...payload }, userData, {}, 'codex');
    const statusOf = async (title: string) => (await rows()).find((row) => row.title === title)?.status;
    await hoverIndicatorUntilPeekOpens();
    // Codex's events count only for threads it lists, so wait for this one to be listed.
    await expect.poll(() => statusOf(DONE.title), { timeout: 5_000 }).toBeDefined();
    await expect.poll(() => statusOf(COLD.title), { timeout: 5_000 }).toBeDefined();

    await codexHook({ hook_event_name: 'UserPromptSubmit', prompt: 'private' });
    await expect.poll(() => statusOf(DONE.title), { timeout: 5_000 }).toBe('working');

    // Never held: no decision at once (Electron's own newline, then {}), so Codex's own dialog asks.
    const ask = await codexHook({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'npm publish' } });
    expect([ask.code, ask.stdout.trim()]).toEqual([0, '{}']);
    expect(ask.ms).toBeLessThan(3_000);
    await expect.poll(() => statusOf(DONE.title), { timeout: 5_000 }).toBe('needs-approval');
    await expect.poll(() => indicator().getAttribute('data-status'), { timeout: 2_000 }).toBe('needs-approval');

    // No cross-firing, each sent where it would change what shows: Codex's entry speaks for no Claude
    // Code session, and Claude Code's for no Codex one. Events are heard in order, so once the last
    // one, for COLD, shows, the two before it were heard too.
    const spike = await statusOf('Review the spike #2 write-up');
    expect(spike).not.toBe('working');
    await codexHook({ hook_event_name: 'UserPromptSubmit' }, '2b7d4e10-8c3f-4a5b-9d6e-7f8a9b0c1d22');
    await runHook({ session_id: DONE.id, hook_event_name: 'Stop', cwd: 'C:\\work\\billing-api', last_assistant_message: 'Not Codex’s.' }, userData);
    await codexHook({ hook_event_name: 'UserPromptSubmit' }, COLD.id);
    await expect.poll(() => statusOf(COLD.title), { timeout: 5_000 }).toBe('working');
    expect(await statusOf('Review the spike #2 write-up')).toBe(spike);
    expect(await statusOf(DONE.title)).toBe('needs-approval');

    await codexHook({ hook_event_name: 'Stop', last_assistant_message: 'Published v2.' });
    await expect.poll(() => statusOf(DONE.title), { timeout: 5_000 }).toBe('done');
    await codexHook({ hook_event_name: 'UserPromptSubmit' });
    await expect.poll(() => statusOf(DONE.title), { timeout: 5_000 }).toBe('working');
    await codexHook({ hook_event_name: 'Interrupt' });
    await expect.poll(() => statusOf(DONE.title), { timeout: 5_000 }).toBe('idle');
    await pressInPeek('Escape');
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);

    // Nor for a session no Provider lists: its Stop would put up a card of its own before DONE's does.
    await page.evaluate(() => {
      const names: string[] = [];
      const watch = new MutationObserver(() => names.push(document.querySelector('#card .card-name')?.textContent ?? ''));
      watch.observe(document.querySelector('#card')!, { subtree: true, childList: true, characterData: true, attributes: true });
      Object.assign(globalThis, { cardNames: names, cardWatch: watch });
    });
    await codexHook({ hook_event_name: 'Stop', cwd: 'C:\\work\\nobody', last_assistant_message: 'Nobody’s.' }, '0193ffff-0000-7000-8000-00000000dead');
    await codexHook({ hook_event_name: 'Stop', last_assistant_message: 'Published v3.' });
    await expect.poll(() => card().locator('.card-name').textContent(), { timeout: 3_000 }).toBe('billing-api');
    const seen = await page.evaluate(() => {
      const { cardNames, cardWatch } = globalThis as unknown as { cardNames: string[]; cardWatch: MutationObserver };
      cardWatch.disconnect();
      return cardNames;
    });
    expect(seen).not.toContain('nobody');
    // The card goes before the next test looks for none.
    await expect.poll(() => card().getAttribute('data-state'), { timeout: 10_000 }).toBe('hidden');
  });

  it('lets a Working Codex turn the user interrupts go Idle, with no Done card', async () => {
    appendFileSync(WORKING.file, `${JSON.stringify({ timestamp: new Date().toISOString(), type: 'event_msg', payload: { type: 'turn_aborted', turn_id: 'turn-b2', reason: 'interrupted' } })}\n`);
    await hoverIndicatorUntilPeekOpens();

    await expect.poll(async () => (await rows()).find(({ title }) => title === WORKING.title)?.status, { timeout: 5_000 }).not.toBe('working');
    expect((await rows()).find(({ title }) => title === WORKING.title)?.status).not.toBe('done');
    expect(await card().getAttribute('data-state')).toBe('hidden');
    await pressInPeek('Escape');
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
  });
});

// Sequential: each test goes on from the copy, and the answer, the test before left.
describe('Codex hooks consent (#149)', SEQUENTIAL, () => {
  // A fresh install of its own, with its own temp CODEX_HOME holding Codex threads: never ~/.codex.
  const data = mkdtempSync(join(temp, 'ts-smoke-'));
  const codexHome = mkdtempSync(join(temp, 'ts-smoke-codex-hooks-'));
  const hooksFile = join(codexHome, 'hooks.json');
  // Its own Claude Code settings too, as a Claude Code yes here must not turn the other tests' hooks on.
  const claudeHome = mkdtempSync(join(temp, 'ts-smoke-codex-claude-'));
  const ownEnv = { CODEX_HOME: codexHome, CLAUDE_CONFIG_DIR: claudeHome };
  const theirs =`${JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done', timeout: 10 }] }] } }, null, 2)}\n`;
  let copy: ElectronApplication | undefined;
  const launchWith = async (saved: object | null) => {
    if (saved) writeFileSync(join(data, 'settings.json'), JSON.stringify(saved));
    else rmSync(join(data, 'settings.json'), { force: true });
    copy = await launchCopy(data, ownEnv);
    return windowOf(copy, 'consent.html', 10_000);
  };
  const consentOpen = () => copy!.windows().some((p) => p.url().endsWith('consent.html'));
  /** Whether main still has the consent window: once it hasn't, its closed handler has run. */
  const consentInMain = () => copy!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.webContents.getURL().endsWith('consent.html')));
  const saved = () => JSON.parse(readFileSync(join(data, 'settings.json'), 'utf8')) as Record<string, unknown>;
  /** Our handlers in the file: one per event, each with its command and commandWindows. */
  const ours = () => readFileSync(hooksFile, 'utf8').match(/"commandWindows": ".*--terminal-sessions-hook/g) ?? [];

  beforeAll(() => mkdirSync(join(codexHome, 'sessions')));
  // Killed if its close hangs, as one did on the macOS runner: a copy left running holds the
  // single-instance lock, and the next test's copy quits at start.
  afterEach(async () => {
    if (copy) await closeOrKill(copy);
    copy = undefined;
  }, 30_000);
  afterAll(() => {
    rmSync(data, { recursive: true, force: true });
    rmSync(codexHome, { recursive: true, force: true });
    rmSync(claudeHome, { recursive: true, force: true });
  });

  it("asks about Codex hooks as their own choice beside Claude Code's, writing nothing first; Don't add writes nothing, and a Claude Code yes nothing of Codex's", async () => {
    const consent = await launchWith(null);

    await expect.poll(() => consent.locator('#codex-file').textContent()).toBe(hooksFile);
    expect(await consent.locator('#claude').isVisible()).toBe(true);
    const json = JSON.parse((await consent.locator('#codex-json').textContent())!);
    expect(Object.keys(json.hooks)).toEqual(['SessionStart', 'UserPromptSubmit', 'PermissionRequest', 'Stop', 'SessionEnd', 'Interrupt']);
    expect(json.hooks.Interrupt[0].hooks[0]).toMatchObject({ type: 'command', timeout: 3, commandWindows: expect.stringMatching(/"--terminal-sessions-hook" ".*hook-channel" "--provider" "codex"$/) });
    expect(await consent.locator('#codex-trust').textContent()).toMatch(/trust them under Settings > Hooks/);
    expect(existsSync(hooksFile)).toBe(false);

    await answerConsent(consent, '#codex-decline');

    await expect.poll(() => consent.locator('#codex-choice').isHidden()).toBe(true);
    expect(consentOpen()).toBe(true); // The Claude Code question is still open.
    expect(existsSync(hooksFile)).toBe(false);
    expect(saved().codexHooks).toBe(false);
    await answerConsent(consent, '#accept');
    await expect.poll(consentOpen).toBe(false);
    // Each choice its own: the Claude Code yes added its hooks and left Codex's no as it was.
    expect(readFileSync(join(claudeHome, 'settings.json'), 'utf8')).toContain('--terminal-sessions-hook');
    expect(saved()).toMatchObject({ claudeHooks: true, codexHooks: false });
    expect(existsSync(hooksFile)).toBe(false);
  });

  it('adds them beside the user’s hooks on yes, with a backup, says where to trust them, and stays open until closed', async () => {
    writeFileSync(hooksFile, theirs);
    const consent = await launchWith({ claudeHooks: false });
    expect(await consent.locator('#claude').isHidden()).toBe(true); // Only Codex is asked.

    await answerConsent(consent, '#codex-accept');

    await expect.poll(() => consent.locator('#codex-status').textContent()).toMatch(/trust them in Codex: Settings > Hooks/);
    expect(consentOpen()).toBe(true);
    expect(ours()).toHaveLength(6);
    expect(JSON.parse(readFileSync(hooksFile, 'utf8')).hooks.Stop[0]).toEqual(JSON.parse(theirs).hooks.Stop[0]);
    expect(readFileSync(`${hooksFile}.terminal-sessions-backup`, 'utf8')).toBe(theirs);
    expect(saved().codexHooks).toBe(true);
    await answerConsent(consent, '#codex-close');
    await expect.poll(consentInMain).toBe(false);
    // Main's closed handler has run, and didn't take the yes back.
    expect(ours()).toHaveLength(6);
    expect(saved().codexHooks).toBe(true);
  });

  it('rewrites ours at start where the app moved, and says to trust them again, as Codex runs them only then', async () => {
    const current = JSON.parse(readFileSync(hooksFile, 'utf8')) as unknown;
    const moved = JSON.parse(readFileSync(hooksFile, 'utf8')) as { hooks: Record<string, { hooks: Record<string, unknown>[] }[]> };
    // Ours as an install elsewhere wrote them: the same words, another program.
    for (const handler of Object.values(moved.hooks).flatMap((groups) => groups.flatMap((group) => group.hooks))) {
      if (typeof handler.commandWindows !== 'string') continue;
      handler.command = String(handler.command).replace(/^'[^']*'/, "'/old/place/Terminal-Sessions'");
      handler.commandWindows = handler.commandWindows.replace(/^"[^"]*"/, '"C:\\Old place\\Terminal-Sessions.exe"');
    }
    writeFileSync(hooksFile, `${JSON.stringify(moved, null, 2)}\n`); // As the app writes it.

    const consent = await launchWith(saved());

    await expect.poll(() => consent.locator('#codex-status').textContent()).toMatch(/^Updated for where Terminal-Sessions is now\. Now trust them again in Codex: Settings > Hooks/);
    expect(await consent.locator('#title').textContent()).toBe('Trust the updated Codex hooks');
    expect(await consent.locator('#codex-accept').isHidden()).toBe(true);
    expect(JSON.parse(readFileSync(hooksFile, 'utf8'))).toEqual(current); // Running the app where it is now.
    await answerConsent(consent, '#codex-close');
    await expect.poll(consentInMain).toBe(false);
    expect(ours()).toHaveLength(6);
    expect(saved().codexHooks).toBe(true);
  });

  it('Settings turns them off taking out only ours, and --remove-hooks takes them out too', async () => {
    copy = await launchCopy(data, ownEnv);
    await expect.poll(() => copy!.evaluate(() => (globalThis as unknown as { trayMenus: MenuItem[][] }).trayMenus.length), { timeout: 10_000 }).toBeGreaterThan(0);
    await openSettings(copy);
    const settings = await windowOf(copy, 'settings.html');
    const toggle = settings.locator('#codex-hooks');
    await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('true');
    expect(await settings.locator('#codex-hooks-file').textContent()).toBe(hooksFile);

    await toggle.click();
    await expect.poll(() => settings.locator('#codex-hooks-status').textContent()).toBe('Hooks removed');
    expect(readFileSync(hooksFile, 'utf8')).toBe(theirs);
    await toggle.click();
    await expect.poll(() => settings.locator('#codex-hooks-status').textContent()).toMatch(/Hooks added\. Now trust them in Codex/);
    expect(ours()).toHaveLength(6);
    // Only the Settings page may switch them, and only the consent page may answer.
    expect(await invokeAs(copy, 'indicator.html', 'hooks:set-codex', false)).toBe('refused');
    expect(await invokeAs(copy, 'settings.html', 'hooks:answer-codex', false)).toBe('refused');
    await closeOrKill(copy);
    copy = undefined;

    const remover = spawn(electronBinary, ['.', '--remove-hooks', `--user-data-dir=${data}`], { stdio: 'ignore', env: { ...env, ...ownEnv } });
    expect(await new Promise((resolve) => remover.on('exit', resolve))).toBe(0);
    expect(readFileSync(hooksFile, 'utf8')).toBe(theirs);
    expect(saved().codexHooks).toBeUndefined(); // Forgotten: a reinstall asks again.
  });

  it('closing the window unanswered adds nothing, and is a no so it is not asked at every start', async () => {
    const consent = await launchWith({ claudeHooks: false });
    await expect.poll(() => consent.locator('#codex-accept').isEnabled()).toBe(true);

    await consent.evaluate(() => window.close());

    await expect.poll(consentOpen).toBe(false);
    await expect.poll(() => saved().codexHooks, { timeout: 5_000 }).toBe(false);
    expect(readFileSync(hooksFile, 'utf8')).toBe(theirs);
  });
});

// Sequential: the slides are checked on the left edge the first test starts on.
describe('Position across restarts', SEQUENTIAL, () => {
  let found: Edge;
  beforeAll(() => (found = currentEdge()));
  afterAll(() => useEdge(found));

  it('starts on the left edge when left was saved, with the Peek just right of the Indicator', async () => {
    await app.close();
    writeFileSync(settingsFile, JSON.stringify({ ...readSettings(), edge: 'left' }));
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
    await pressInPeek('Escape');
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
  });
});

/**
 * The environment Claude Code gives a hook: the user's own. The forwarder reads no Claude Code
 * settings, so the temp config folder doesn't matter to it; and Electron started with stdio piped
 * and the test's temp USERPROFILE crashed at start (0x80000003) in this test process only, never
 * from a shell, a console-less parent or another vitest file (scratch t65 probes).
 */
const hookEnv = { ...process.env };

/**
 * Runs the forwarder the way Claude Code runs our command hook (#65): the built app with the flag and
 * the channel folder of the app under test, the payload on stdin; with `provider`, tagged as that
 * Provider's entry runs it (#149: `--provider codex`). Resolves with its exit code, stdout and how long it took.
 */
function runHook(payload: object, channelData = userData, extraEnv: Record<string, string> = {}, provider: string | null = null) {
  return hookProcess(payload, channelData, extraEnv, provider).done;
}

/** runHook, keeping hold of the forwarder: a PermissionRequest's waits for the Peek's answer (#63), and Claude Code may kill it. */
function hookProcess(payload: object, channelData = userData, extraEnv: Record<string, string> = {}, provider: string | null = null) {
  const started = performance.now();
  const forwarder = spawn(electronBinary, [join(import.meta.dirname, '..', '..', 'dist', 'main.js'), '--terminal-sessions-hook', join(channelData, 'hook-channel'), ...(provider ? ['--provider', provider] : [])], {
    env: { ...hookEnv, ...extraEnv },
  });
  let stdout = '';
  forwarder.stdout.on('data', (chunk) => (stdout += chunk));
  forwarder.stdin.end(JSON.stringify({ cwd: 'C:\\code\\overlay', transcript_path: 'x.jsonl', prompt: 'private', ...payload }));
  const done = new Promise<{ code: number | null; stdout: string; ms: number }>((resolve) =>
    forwarder.on('close', (code) => resolve({ code, stdout, ms: performance.now() - started })),
  );
  return { forwarder, done };
}
const indicator = () => page.locator('#indicator');
const card = () => page.locator('#card');
/** How the Indicator's first dot is drawn: a Done is a hollow ring, scaled up; every other Status a small filled dot. */
const dotLook = () => page.$eval('#indicator .dot', (dot) => ({ hollow: getComputedStyle(dot).backgroundColor === 'rgba(0, 0, 0, 0)', scaled: getComputedStyle(dot).transform !== 'none' }));

/** Takes back the Statuses hooks set for `ids`: reads any Done (which outlives its session's end), then ends each Code session. */
const forgetStatuses = (...ids: string[]) => forgetStatusesOf(null, ...ids);
/** forgetStatuses for sessions `provider` lists (#149): only its own hooks may speak for them. */
async function forgetStatusesOf(provider: string | null, ...ids: string[]) {
  await Promise.all(ids.map((id) => invokeAs(app, 'peek.html', 'peek:read', id)));
  await Promise.all(ids.map((id) => runHook({ session_id: id, hook_event_name: 'SessionEnd' }, userData, {}, provider)));
}

// Sequential: the second test waits out the card the first one brought up.
describe('Status from Claude Code hooks (#6, #65)', SEQUENTIAL, () => {
  let found: Edge;
  beforeAll(() => (found = currentEdge()));
  afterAll(async () => {
    await forgetStatuses('s1', 's2', 'side-left', 'side-right');
    await useEdge(found);
  }, 30_000);

  it('shows the Done card beside the Indicator with the Code session name and a preview of the reply', async () => {
    // A pointer resting on the dots would hold the Indicator up.
    await moveCursorAway();
    await expect.poll(() => indicator().getAttribute('data-state'), { timeout: 8_000 }).toBe('hidden');

    expect(await dotLook()).toEqual({ hollow: false, scaled: false }); // Idle: a small filled dot.
    const run = await runHook({ session_id: 's1', hook_event_name: 'Stop', last_assistant_message: 'All 42 tests pass.\nMore.' });

    // Exit 0 and an empty JSON object: no decision and no context for Claude Code.
    expect(run).toMatchObject({ code: 0 });
    expect(run.stdout.trim()).toBe('{}');
    await expect.poll(() => card().getAttribute('data-state'), { timeout: 2_000 }).toBe('visible');
    expect(await indicator().getAttribute('data-state')).toBe('visible');
    expect(await indicator().getAttribute('data-status')).toBe('done');
    // A lasting Done is told from Idle by shape and fill, not alpha alone: a larger hollow ring.
    expect(await dotLook()).toEqual({ hollow: true, scaled: true });
    expect(await card().locator('.card-name').textContent()).toBe('overlay');
    expect(await card().locator('.card-line').textContent()).toBe('All 42 tests pass. More.');
  });

  it('hides the card after about 5 s, and turns the dots blue when another Code session Needs approval', async () => {
    await expect.poll(() => card().getAttribute('data-state'), { timeout: 8_000 }).toBe('hidden');

    await runHook({ session_id: 's2', hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission' });

    await expect.poll(() => indicator().getAttribute('data-status'), { timeout: 2_000 }).toBe('needs-approval');
    expect(await indicator().getAttribute('data-state')).toBe('visible');
  });

  // The card sits beside the dots on the screen's side (right of them on the left edge, left of them
  // on the right edge), inside the click-through window: on each edge, whichever the app was left on.
  it.each(['left', 'right'] as const)('puts the Done card on the screen side of the dots on the %s edge', async (edge) => {
    await moveCursorAway();
    await useEdge(edge);
    await runHook({ session_id: `side-${edge}`, hook_event_name: 'Stop', last_assistant_message: 'Placed.' });
    await expect.poll(() => card().getAttribute('data-state'), { timeout: 3_000 }).toBe('visible');

    const [dots, box] = [(await page.locator('#indicator .dots').boundingBox())!, (await card().boundingBox())!];
    const width = await page.evaluate(() => window.innerWidth);
    if (edge === 'left') expect(box.x).toBeGreaterThan(dots.x + dots.width);
    else expect(box.x + box.width).toBeLessThan(dots.x);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    await expect.poll(() => card().getAttribute('data-state'), { timeout: 8_000 }).toBe('hidden');
  });

  it('when the app is not running, the forwarder passes nothing on and exits 0 at once', async () => {
    const never = mkdtempSync(join(temp, 'ts-smoke-'));
    try {
      const noKey = await runHook({ session_id: 's3', hook_event_name: 'Stop' }, never);
      mkdirSync(join(never, 'hook-channel'));
      writeFileSync(join(never, 'hook-channel', 'key'), 'ab'.repeat(32)); // A key from a start long gone.
      const nothingListening = await runHook({ session_id: 's3', hook_event_name: 'Stop' }, never);

      for (const run of [noKey, nothingListening]) {
        expect(run.code).toBe(0);
        expect(run.stdout.trim()).toBe('{}');
        expect(run.ms).toBeLessThan(3_000); // Electron's own start included; the forwarder gives up within 500 ms.
      }
    } finally {
      rmSync(never, { recursive: true, force: true });
    }
  });
});

// Sequential: the Statuses its hooks and files set carry from one test to the next.
describe('Status and the Done card on the Peek (#60)', SEQUENTIAL, () => {
  const projects = join(claudeDir, 'projects');
  const statusFolder = join(projects, 'C--work-status-app');
  const SPIKE = { id: '2b7d4e10-8c3f-4a5b-9d6e-7f8a9b0c1d22', title: 'Review the spike #2 write-up' };
  const PORTFOLIO = { id: '1f0c6a52-3a6e-4c7e-9b1e-5d2a4f0e8a11', title: 'Move the contact form to its own route' };
  const DOTFILES = { id: '3c9e5f21-9d4a-4b6c-8e7f-0a1b2c3d4e33', title: 'Sync the PowerShell profile across machines' };
  /** A session no hook reports: its Status comes from its file alone. */
  const FILE_ONLY = { id: '5e2b7c43-1f6c-4d8e-a091-2c3d4e5f6a55', title: 'Wire the status app' };
  const fileOnly = join(statusFolder, `${FILE_ONLY.id}.jsonl`);
  /** A transcript line of Code session `id` in this describe's project, `minutesAgo` old. */
  const statusLine = (id: string, entry: object, minutesAgo = 0) => transcriptLine(id, 'C:\\work\\status-app', entry, new Date(Date.now() - minutesAgo * 60_000).toISOString());
  const fileLine = (entry: object) => statusLine(FILE_ONLY.id, entry);
  const REPLY =
    'The contact form now lives at /contact with its own validation. All 38 tests pass; one warning is left about the unused mailer import. ' +
    'I also moved the success message into the form component so the page stays small, and checked the route in both themes.';

  /** Each row's title with the Status it shows (dot colour and words) and its Done preview. */
  const rowStatuses = () =>
    peekPage().$$eval('#sessions > li:not(.group)', (items) =>
      Object.fromEntries(
        items.map((li) => {
          const status = li.querySelector<HTMLElement>('.status')!;
          const preview = li.querySelector<HTMLElement>('.preview')!;
          return [
            li.querySelector('.title')!.textContent,
            {
              status: li.dataset.status,
              label: status.hidden ? null : status.textContent,
              dot: status.hidden ? null : getComputedStyle(status.querySelector('.status-dot')!).backgroundColor,
              preview: preview.hidden ? null : preview.textContent,
            },
          ];
        }),
      ),
    );
  /**
   * Clicks the Done card with the app's cursor away from it, so only the click can open the Peek
   * (no hover); the Peek then closes on its own, as the pointer isn't on it. Resolves once it was shown.
   */
  async function clickCard() {
    await app.evaluate(({ BrowserWindow }, title) => {
      const w = BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)!;
      (globalThis as { peekShown?: boolean }).peekShown = false;
      w.once('show', () => ((globalThis as { peekShown?: boolean }).peekShown = true));
    }, PEEK);
    await card().click();
    await expect.poll(() => app.evaluate(() => (globalThis as { peekShown?: boolean }).peekShown), { timeout: 2_000 }).toBe(true);
  }
  /** Waits for the Done card, first seen up at `shown` (performance.now()), to go; resolves with how long it was up (ms). */
  async function cardLifetime(shown: number) {
    await expect.poll(() => card().getAttribute('data-state'), { timeout: 8_000, interval: 50 }).toBe('hidden');
    return performance.now() - shown;
  }

  beforeAll(() => mkdirSync(statusFolder, { recursive: true }));
  afterAll(async () => {
    rmSync(statusFolder, { recursive: true, force: true });
    await forgetStatuses(SPIKE.id, PORTFOLIO.id, DOTFILES.id, 'not-listed');
  }, 30_000);

  it("shows the Done card for about 5 s, with Done in words and the reply's first sentences in about 3 lines", async () => {
    await moveCursorAway();

    await runHook({ session_id: SPIKE.id, hook_event_name: 'Stop', cwd: 'C:\\work\\terminal-sessions', last_assistant_message: `## Result\n\n${REPLY}` });

    await expect.poll(() => card().getAttribute('data-state'), { timeout: 3_000 }).toBe('visible');
    // Timed from here: the reads below took about 2 s on the macOS runner, which cut the lifetime short (#155).
    const shown = performance.now();
    expect(await card().locator('.card-name').textContent()).toBe('terminal-sessions');
    expect(await card().locator('.card-status').textContent()).toBe('Done');
    const line = card().locator('.card-line');
    expect(await line.textContent()).toBe(`Result ${REPLY}`.slice(0, 239) + '…');
    // Clamped to 3 lines of 18 px, the rest cut with an ellipsis.
    expect((await line.boundingBox())!.height).toBeLessThanOrEqual(3 * 18 + 1);
    expect(await line.evaluate((p) => p.scrollHeight > p.clientHeight)).toBe(true);
    const lifetime = await cardLifetime(shown);
    expect(lifetime).toBeGreaterThan(3_500); // Already up for a moment when the first poll saw it.
    expect(lifetime).toBeLessThan(6_000);
  });

  it('colours each row by its Status, in words beside the dot: Working from its file, Needs approval and Done from hooks', async () => {
    writeFileSync(fileOnly, fileLine({ type: 'user', message: { role: 'user', content: FILE_ONLY.title } }));
    await runHook({ session_id: PORTFOLIO.id, hook_event_name: 'Notification', notification_type: 'permission_prompt', cwd: 'C:\\work\\portfolio-site' });

    await hoverIndicatorUntilPeekOpens(); // The card has gone: the Peek opens on the list.
    expect(await showing()).toEqual({ list: true, thread: false });

    await expect.poll(rowStatuses, { timeout: 5_000 }).toMatchObject({
      [FILE_ONLY.title]: { status: 'working', label: 'Working', dot: 'rgb(255, 159, 10)', preview: null },
      [PORTFOLIO.title]: { status: 'needs-approval', label: 'Needs approval', dot: 'rgb(10, 132, 255)', preview: null },
      // A Done row previews the newest reply in the session's file.
      [SPIKE.title]: { status: 'done', label: 'Done', dot: 'rgb(245, 245, 247)', preview: 'Checked 14 claims against the two logs. Two needed a fix.' },
      [DOTFILES.title]: { status: 'idle', label: null, preview: null },
    });
    // The dots show the most important: an Approval waits.
    expect(await indicator().getAttribute('data-status')).toBe('needs-approval');
  });

  it('reads a Done when its session is opened: back on the list, its row no longer says Done', async () => {
    await peekPage().locator('#sessions .row', { hasText: SPIKE.title }).click();
    await expect.poll(showing).toEqual({ list: false, thread: true });

    await peekPage().locator('#back').click();

    await expect.poll(async () => (await rowStatuses())[SPIKE.title], { timeout: 3_000 }).toEqual({ status: 'idle', label: null, dot: null, preview: null });
    expect((await rowStatuses())[PORTFOLIO.title].status).toBe('needs-approval'); // Only the opened one.
    await pressInPeek('Escape');
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
  });

  it('reads a reply that finishes while its thread is on screen, and not one that finishes while the Peek is closed', async () => {
    const spike = async () => (await rowStatuses())[SPIKE.title].status;
    const stop = (text: string) => runHook({ session_id: SPIKE.id, hook_event_name: 'Stop', cwd: 'C:\\work\\terminal-sessions', last_assistant_message: text });
    await hoverIndicatorUntilPeekOpens();
    await peekPage().locator('#sessions .row', { hasText: SPIKE.title }).click();
    await expect.poll(showing).toEqual({ list: false, thread: true });

    await stop('Read while open.');
    await peekPage().waitForTimeout(1_000); // The view with it Done reaches the page, which reads it.
    expect(await spike()).toBe('idle');

    await moveCursorAway();
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);

    await stop('Finished while closed.');
    await expect.poll(spike, { timeout: 3_000 }).toBe('done');
    await peekPage().waitForTimeout(1_000);
    expect(await spike()).toBe('done'); // Still: nothing reads a Done while the Peek is closed.
    await expect.poll(() => card().getAttribute('data-state'), { timeout: 6_000 }).toBe('hidden');
    await hoverIndicatorUntilPeekOpens();

    // Closing went back to the list, so opening again shows it and reads nothing: the Done waits to be opened (#91 ruling).
    expect(await showing()).toEqual({ list: true, thread: false });
    await peekPage().waitForTimeout(1_000);
    expect(await spike()).toBe('done');
    await peekPage().locator('#sessions .row', { hasText: SPIKE.title }).click();
    await expect.poll(spike, { timeout: 3_000 }).toBe('idle');
    await peekPage().locator('#back').click();
    await pressInPeek('Escape');
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
  });

  it('stays open after a card click while the pointer rests where the card was, now inside the Peek', async () => {
    await moveCursorAway();
    await runHook({ session_id: DOTFILES.id, hook_event_name: 'Stop', cwd: '/home/dan/dotfiles', last_assistant_message: 'Synced again.' });
    await expect.poll(() => card().getAttribute('data-state'), { timeout: 3_000 }).toBe('visible');
    await moveCursorOntoIndicator('#card');
    await card().click(); // At once, before the hover delay could open it.
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(true);
    // The Peek opened over the spot: the pointer, which hasn't moved, is now in it.
    expect(
      await app.evaluate(({ BrowserWindow, screen }, title) => {
        const peek = BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)!.getBounds();
        const { x, y } = screen.getCursorScreenPoint();
        return x >= peek.x && x < peek.x + peek.width && y >= peek.y && y < peek.y + peek.height;
      }, PEEK),
    ).toBe(true);

    // Sampled, not checked once: the close countdown is 300 ms. The page's thread stays shown only
    // while the Peek stays open (a close sends it back to the list); on macOS that is what's sampled,
    // since isVisible() there follows the window's occlusion, which flickers on the headless runner (#11).
    const stillOpen = async () => (process.platform === 'darwin' ? peekPage().locator('#thread').isVisible() : peekVisible());
    await expect.poll(() => peekPage().locator('#thread').isVisible(), { timeout: 2_000 }).toBe(true);
    const samples: boolean[] = [];
    for (let i = 0; i < 20; i++) {
      samples.push(await stillOpen());
      await peekPage().waitForTimeout(100);
    }
    expect(samples.every(Boolean)).toBe(true);

    await expect.poll(() => peekPage().locator('#thread-title').textContent()).toBe(DOTFILES.title);
    await peekPage().locator('#back').click();
    await moveCursorAway();
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
  });

  it("opens the card's thread at once when the card is clicked, which reads its Done", async () => {
    await moveCursorAway();
    await runHook({ session_id: DOTFILES.id, hook_event_name: 'Stop', cwd: '/home/dan/dotfiles', last_assistant_message: 'The profile now loads from the repo.' });
    await expect.poll(() => card().getAttribute('data-state'), { timeout: 3_000 }).toBe('visible');

    await clickCard();

    await expect.poll(() => peekPage().locator('#thread-title').textContent(), { timeout: 3_000 }).toBe(DOTFILES.title);
    expect(await showing()).toEqual({ list: false, thread: true });
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow() === null)).toBe(true); // As a hover-open: typing stays where it was.
    // Opened by the pointer: no keyboard focus moved onto the thread, so no focus ring around it.
    expect(await peekPage().evaluate(() => document.activeElement === document.body)).toBe(true);
    expect(await card().getAttribute('data-state')).toBe('hidden');
    await expect.poll(async () => (await rowStatuses())[DOTFILES.title].status).toBe('idle');
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false); // The pointer never came.
    await expect.poll(showing).toEqual({ list: true, thread: false }); // Closing went back to the list (#91 ruling).
  });

  it.each([['the line is listed first', true], ['the hook arrives first', false]])('keeps a Done unread while its reply is held back behind "New steps" (%s), and reads it once the reply is shown', async (_order, lineFirst) => {
    const HELD = { id: `held-reply-${lineFirst ? 'line' : 'hook'}`, title: `Held reply ${lineFirst ? 'line' : 'hook'} first` };
    const heldFile = join(statusFolder, `${HELD.id}.jsonl`);
    const heldLine = (entry: object) => transcriptLine(HELD.id, 'C:\\work\\status-app', entry);
    const replyLine = (text: string) => heldLine({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end_turn' } });
    writeFileSync(heldFile, heldLine({ type: 'custom-title', customTitle: HELD.title }) + Array.from({ length: 60 }, (_, i) => replyLine(`Reply ${i}: ${'a fairly long sentence '.repeat(6)}`)).join(''));
    const heldStatus = async () => (await rowStatuses())[HELD.title]?.status;
    const newSteps = peekPage().locator('#new-steps-slot button');
    try {
      await moveCursorAway();
      await hoverIndicatorUntilPeekOpens();
      await expect.poll(heldStatus, { timeout: 5_000 }).toBe('idle');
      await peekPage().locator('#sessions .row', { hasText: HELD.title }).click();
      await expect.poll(showing).toEqual({ list: false, thread: true });
      await expect.poll(() => peekPage().locator('#items > li').count(), { timeout: 5_000 }).toBe(60);
      await peekPage().evaluate(() => (document.getElementById('steps')!.scrollTop = 0)); // Scrolled up: the newest step is held back.

      const line = async () => {
        appendFileSync(heldFile, replyLine('Held reply.'));
        await expect.poll(() => newSteps.count(), { timeout: 5_000 }).toBe(1);
      };
      const hook = () => runHook({ session_id: HELD.id, hook_event_name: 'Stop', cwd: 'C:\\work\\status-app', last_assistant_message: 'Held reply.' });
      for (const step of lineFirst ? [line, hook] : [hook, line]) {
        await step();
        await peekPage().waitForTimeout(1_500); // Time enough for a wrong read to arrive.
      }

      await expect.poll(heldStatus, { timeout: 3_000 }).toBe('done');
      expect(await heldStatus()).toBe('done'); // The reply isn't on screen: not read, in either order.

      await newSteps.click();

      await expect.poll(heldStatus, { timeout: 3_000 }).toBe('idle'); // Shown now: read.
      await peekPage().locator('#back').click();
      await pressInPeek('Escape');
      await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
    } finally {
      // Only the file: after a failure the app restarts (afterEach), and a click on a closed Peek
      // here waited out the test timeout, hiding what failed.
      rmSync(heldFile, { force: true });
    }
  });

  it("reads the session the thread shows, never the list's first row: the shown row vanishing leaves another unopened Done unread", async () => {
    const SHOWN = { id: 'shown-then-gone-session', title: 'Shown then gone' };
    const UNOPENED = { id: 'unopened-done-session', title: 'Unopened Done session' };
    const file = (id: string) => join(statusFolder, `${id}.jsonl`);
    const title = (id: string, name: string, minutesAgo: number) => statusLine(id, { type: 'custom-title', customTitle: name }, minutesAgo);
    writeFileSync(file(SHOWN.id), title(SHOWN.id, SHOWN.title, 10));
    writeFileSync(file(UNOPENED.id), title(UNOPENED.id, UNOPENED.title, 0)); // The newest: the list's first row.
    const titles = () => peekPage().$$eval('#sessions .title', (nodes) => nodes.map((node) => node.textContent));
    try {
      await moveCursorAway();
      await expect.poll(peekVisible, { timeout: 3_000 }).toBe(false);
      await runHook({ session_id: UNOPENED.id, hook_event_name: 'Stop', cwd: 'C:\\work\\status-app', last_assistant_message: 'Finished while you were away.' });
      await expect.poll(() => card().getAttribute('data-state'), { timeout: 3_000 }).toBe('visible');
      await expect.poll(() => card().getAttribute('data-state'), { timeout: 8_000 }).toBe('hidden');
      await hoverIndicatorUntilPeekOpens();
      await expect.poll(async () => (await titles())[0], { timeout: 5_000 }).toBe(UNOPENED.title);
      await peekPage().locator('#sessions .row', { hasText: SHOWN.title }).click();
      await expect.poll(showing).toEqual({ list: false, thread: true });

      rmSync(file(SHOWN.id)); // Its row goes while its thread is still on screen.
      await expect.poll(async () => (await titles()).includes(SHOWN.title), { timeout: 5_000 }).toBe(false);
      // Any new view reaches the page, which would read the selected row if it read by selection.
      await runHook({ session_id: 'vanish-ghost', hook_event_name: 'UserPromptSubmit' });
      await peekPage().waitForTimeout(1_500);

      expect((await rowStatuses())[UNOPENED.title].status).toBe('done');
      await peekPage().locator('#back').click();
      expect((await rowStatuses())[UNOPENED.title].status).toBe('done');
      // Opening it is what reads it.
      await peekPage().locator('#sessions .row', { hasText: UNOPENED.title }).click();
      await expect.poll(async () => (await rowStatuses())[UNOPENED.title].status, { timeout: 3_000 }).toBe('idle');
      await peekPage().locator('#back').click();
    } finally {
      await runHook({ session_id: 'vanish-ghost', hook_event_name: 'SessionEnd' });
      await pressInPeek('Escape');
      await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
      rmSync(file(SHOWN.id), { force: true });
      rmSync(file(UNOPENED.id), { force: true });
    }
  });

  it("doesn't pull the user out of the thread they opened when the card's session reaches the list later", async () => {
    const LATE = { id: 'late-listed-session', title: 'Late listed session' };
    const lateFile = join(statusFolder, `${LATE.id}.jsonl`);
    try {
      await moveCursorAway();
      await expect.poll(peekVisible, { timeout: 3_000 }).toBe(false);
      // A hook reports a session whose file isn't listed yet: its card opens the Peek on the list, the open still pending.
      await runHook({ session_id: LATE.id, hook_event_name: 'Stop', cwd: 'C:\\work\\status-app', last_assistant_message: 'Reported before its file.' });
      await expect.poll(() => card().getAttribute('data-state'), { timeout: 3_000 }).toBe('visible');
      await moveCursorOntoIndicator('#card'); // The pointer rests on the card, as a user's does, so the Peek it opens stays.
      await card().click();
      await expect.poll(peekVisible, { timeout: 2_000 }).toBe(true);
      await expect.poll(showing).toEqual({ list: true, thread: false });

      await peekPage().locator('#sessions .row', { hasText: SPIKE.title }).click();
      await expect.poll(showing).toEqual({ list: false, thread: true });
      writeFileSync(lateFile, transcriptLine(LATE.id, 'C:\\work\\status-app', { type: 'custom-title', customTitle: LATE.title }));
      await expect.poll(async () => (await rowStatuses())[LATE.title]?.status, { timeout: 5_000 }).toBe('done'); // Listed now.
      await peekPage().waitForTimeout(1_000);

      expect(await peekPage().locator('#thread-title').textContent()).toBe(SPIKE.title); // Still the one they chose.
      expect(await showing()).toEqual({ list: false, thread: true });
      await peekPage().locator('#back').click();
      await peekPage().locator('#sessions .row', { hasText: LATE.title }).click(); // Opening it reads its Done.
      await expect.poll(async () => (await rowStatuses())[LATE.title].status, { timeout: 3_000 }).toBe('idle');
      await peekPage().locator('#back').click();
    } finally {
      await moveCursorAway();
      await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
      rmSync(lateFile, { force: true });
    }
  });

  it('turns a session no hook reports from Working to Done, with a card, once its file shows the turn ended', async () => {
    appendFileSync(fileOnly, fileLine({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Wired it up.\nThe status app builds.' }], stop_reason: 'end_turn' } }));

    await expect.poll(() => card().getAttribute('data-state'), { timeout: 5_000 }).toBe('visible');
    expect(await card().locator('.card-name').textContent()).toBe('status-app');
    expect(await card().locator('.card-line').textContent()).toBe('Wired it up. The status app builds.');
    await expect.poll(() => card().getAttribute('data-state'), { timeout: 8_000 }).toBe('hidden');

    await hoverIndicatorUntilPeekOpens();
    await expect.poll(async () => (await rowStatuses())[FILE_ONLY.title]).toMatchObject({ status: 'done', label: 'Done', preview: 'Wired it up. The status app builds.' });
    await pressInPeek('Escape');
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
  });

  it('opens on the list when the card is for a session the list does not hold, and reads nothing it was not asked to', async () => {
    await moveCursorAway();
    await runHook({ session_id: 'not-listed', hook_event_name: 'Stop', last_assistant_message: 'Elsewhere.' });
    await expect.poll(() => card().getAttribute('data-state'), { timeout: 3_000 }).toBe('visible');

    await clickCard();

    await peekPage().waitForTimeout(1_500); // A list push or two: still nothing to open.
    expect(await showing()).toEqual({ list: true, thread: false });
    expect((await rowStatuses())[FILE_ONLY.title].status).toBe('done');
  });

  it('takes a read only from the Peek page, and only with a session id', async () => {
    expect(await invokeAs(app, 'indicator.html', 'peek:read', FILE_ONLY.id)).toBe('refused');
    expect(await invokeAs(app, 'peek.html', 'peek:read', { id: FILE_ONLY.id })).toBe('refused');
    expect(await invokeAs(app, 'peek.html', 'peek:read', '../x')).toBe('refused');
    expect((await rowStatuses())[FILE_ONLY.title].status).toBe('done');

    expect(await invokeAs(app, 'peek.html', 'peek:read', FILE_ONLY.id)).toBeUndefined();
    await expect.poll(async () => (await rowStatuses())[FILE_ONLY.title].status).toBe('idle');
  });

  it('shows Working as a still orange mark under reduced motion: no pulse, the dots told apart by more than colour', async () => {
    // Only Working left: the Approval was allowed and a tool ran; the card's unlisted session, left Done, is read and ends.
    await runHook({ session_id: PORTFOLIO.id, hook_event_name: 'PostToolUse', cwd: 'C:\\work\\portfolio-site' });
    await forgetStatuses('not-listed');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    try {
      await moveCursorAway();
      await touchEdge();
      await expect.poll(() => indicator().getAttribute('data-state'), { timeout: 3_000 }).toBe('visible');
      expect(await indicator().getAttribute('data-status')).toBe('working');

      const dots = await page.$$eval('#indicator .dot', (dots) =>
        dots.map((dot) => ({ animations: dot.getAnimations().length, color: getComputedStyle(dot).color, opacity: getComputedStyle(dot).opacity })),
      );
      expect(dots.map(({ animations }) => animations)).toEqual([0, 0, 0, 0, 0]);
      expect(new Set(dots.map(({ color }) => color))).toEqual(new Set(['rgb(255, 159, 10)']));
      // Still, and still not colour alone: every other dot is dimmed, which no other Status does.
      expect(dots.map(({ opacity }) => Number(opacity) < 1)).toEqual([false, true, false, true, false]);
    } finally {
      await page.emulateMedia({ reducedMotion: null });
      await moveCursorAway();
    }
  });

  it('reads a turn its file shows unanswered for over 30 minutes as Idle, and one under as Working', async () => {
    /** A session whose newest line, `minutesAgo` old, is a prompt with no reply after it. */
    const unanswered = (id: string, title: string, minutesAgo: number) =>
      writeFileSync(join(statusFolder, `${id}.jsonl`), statusLine(id, { type: 'custom-title', customTitle: title }, minutesAgo) + statusLine(id, { type: 'user', message: { role: 'user', content: 'Still going?' } }, minutesAgo));
    unanswered('stale-turn-session', 'Unanswered for 31 minutes', 31);
    unanswered('recent-turn-session', 'Unanswered for 29 minutes', 29);
    try {
      await hoverIndicatorUntilPeekOpens();
      // The file's wall-clock times reach the overlay's own clock unchanged in age (transcriptStatus).
      await expect.poll(async () => (await rowStatuses())['Unanswered for 29 minutes']?.status, { timeout: 5_000 }).toBe('working');
      expect((await rowStatuses())['Unanswered for 31 minutes']?.status).toBe('idle');
    } finally {
      for (const id of ['stale-turn-session', 'recent-turn-session']) rmSync(join(statusFolder, `${id}.jsonl`), { force: true });
      await pressInPeek('Escape');
      await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
    }
  });

  it('never ran the `claude` program', () => {
    expect(existsSync(fakeClaudeLog)).toBe(false);
  });
});

// Sequential: the old-work sessions the first tests write, and the Peek they open, are what the rest search, open and count.
describe('Tabs, the 48-hour rule and search (#57)', SEQUENTIAL, () => {
  const folder = join(claudeDir, 'projects', 'C--work-old-work');
  const MINUTE = 60_000;
  /** Sessions of the old-work project, by how long ago they last did anything. */
  const EDGE_IN = { id: 'edge-in-session', title: 'Just inside 48 hours', ago: 47 * HOUR_MS + 59 * MINUTE };
  const EDGE_OUT = { id: 'edge-out-session', title: 'Just past 48 hours', ago: 48 * HOUR_MS + MINUTE };
  const OLD = { id: 'old-prompt-session', title: 'Tune the PowerShell prompt', ago: 12 * 24 * HOUR_MS };
  const NEEDS = { id: 'tabs-approval-session', title: 'Waiting on an approval', ago: 2 * MINUTE };
  const BUSY = { id: 'tabs-working-session', title: 'Busy right now', ago: MINUTE };
  const write = ({ id, title, ago }: { id: string; title: string; ago: number }) =>
    writeFileSync(join(folder, `${id}.jsonl`), transcriptLine(id, 'C:\\work\\old-work', { type: 'custom-title', customTitle: title }, new Date(Date.now() - ago).toISOString()));
  const peek = () => peekPage();
  const titles = () => peek().$$eval('#sessions .title', (nodes) => nodes.map((node) => node.textContent));
  const headings = () => peek().$$eval('#sessions .group-title', (nodes) => nodes.map((node) => node.textContent));
  const counts = () => peek().$$eval('[role="tab"] .count', (nodes) => nodes.map((node) => Number(node.textContent)));
  const tabsState = () => peek().$$eval('[role="tab"]', (tabs) => tabs.map((tab) => `${tab.id}:${tab.getAttribute('aria-selected')}:${tab.tabIndex}`));
  const focused = () => peek().evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.id ?? document.activeElement?.id ?? null);
  const note = () => peek().locator('#hidden-note');
  const statusesOf = () => peek().$$eval('#sessions > li:not(.group)', (items) => items.map((li) => li.dataset.status));
  const openTab = (name: string) => peek().locator('[role="tab"]', { hasText: name }).click();
  /** Gives the open Peek keyboard focus, as the hotkey does. */
  const focusPeekWindow = () =>
    app.evaluate(({ BrowserWindow }, title) => {
      const w = BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)!;
      w.focus();
      w.webContents.focus();
    }, PEEK);

  beforeAll(() => mkdirSync(folder, { recursive: true }));
  afterAll(async () => {
    rmSync(folder, { recursive: true, force: true });
    // Whatever a failed test left: a thread, then a search, then the Peek itself.
    for (let i = 0; i < 3; i++) await pressInPeek('Escape');
    await moveCursorAway();
  });

  it('says nothing of hidden sessions while none are, and counts every listed row under All', async () => {
    await moveCursorAway();
    await hoverIndicatorUntilPeekOpens();
    await expect.poll(async () => (await titles()).length, { timeout: 5_000 }).toBeGreaterThan(0);
    expect(await note().isHidden()).toBe(true);
    expect((await counts())[0]).toBe((await titles()).length);
  });

  it('lists a session 47 h 59 m old under Last 48 hours, hides one 48 h 01 m old, and says how many are hidden', async () => {
    for (const session of [EDGE_IN, EDGE_OUT, OLD]) write(session);

    await expect.poll(titles, { timeout: 5_000 }).toContain(EDGE_IN.title);
    expect(await titles()).not.toContain(EDGE_OUT.title);
    expect(await titles()).not.toContain(OLD.title);
    expect(await note().textContent()).toBe('2 older sessions are hidden here. Search finds them.');
    expect((await counts())[0]).toBe((await titles()).length);
    expect((await headings()).at(-1)).toMatch(/^Last 48 hours \d+$/);
    // The row sits at the end of Last 48 hours: the oldest listed.
    expect((await titles()).at(-1)).toBe(EDGE_IN.title);
  });

  it('keeps an old session listed under Needs you while its Done is unread, and hides it again once read', async () => {
    await runHook({ session_id: EDGE_OUT.id, hook_event_name: 'Stop', cwd: 'C:\\work\\old-work', last_assistant_message: 'Finished at last.' });

    await expect.poll(titles, { timeout: 5_000 }).toContain(EDGE_OUT.title);
    expect(await note().textContent()).toBe('1 older session is hidden here. Search finds it.');
    expect((await headings())[0]).toMatch(/^Needs you \d+$/);

    expect(await invokeAs(app, 'peek.html', 'peek:read', EDGE_OUT.id)).toBeUndefined();

    await expect.poll(titles, { timeout: 5_000 }).not.toContain(EDGE_OUT.title);
    expect(await note().textContent()).toBe('2 older sessions are hidden here. Search finds them.');
  });

  it('counts each tab, Needs you as Needs approval plus Done-unread; the tabs filter the list, grouped on All', async () => {
    write(NEEDS);
    write(BUSY);
    await expect.poll(titles, { timeout: 5_000 }).toContain(BUSY.title);
    await runHook({ session_id: NEEDS.id, hook_event_name: 'Notification', notification_type: 'permission_prompt', cwd: 'C:\\work\\old-work' });
    await runHook({ session_id: BUSY.id, hook_event_name: 'UserPromptSubmit', cwd: 'C:\\work\\old-work' });
    await runHook({ session_id: EDGE_IN.id, hook_event_name: 'Stop', cwd: 'C:\\work\\old-work', last_assistant_message: 'Done here.' });
    await expect.poll(async () => (await headings())[0], { timeout: 5_000 }).toMatch(/^Needs you /);

    const all = await statusesOf();
    const needsYou = all.filter((status) => status === 'needs-approval' || status === 'done').length;
    const working = all.filter((status) => status === 'working').length;
    expect(await counts()).toEqual([all.length, needsYou, working]);
    expect(needsYou).toBeGreaterThanOrEqual(2);
    expect(working).toBeGreaterThanOrEqual(1);
    // Grouped on All: Needs you, then Working, then Last 48 hours, each heading with its count.
    expect(await headings()).toEqual([`Needs you ${needsYou}`, `Working ${working}`, `Last 48 hours ${all.length - needsYou - working}`]);
    // A screen reader counts only the rows as the list's items.
    expect(await peek().$$eval('#sessions > li.group', (items) => items.map((li) => li.getAttribute('role')))).toEqual(['presentation', 'presentation', 'presentation']);

    await openTab('Needs you');
    expect(await tabsState()).toEqual(['tab-all:false:-1', 'tab-needs-you:true:0', 'tab-working:false:-1']);
    expect(await peek().locator('#list-scroll').getAttribute('aria-labelledby')).toBe('tab-needs-you');
    expect(await statusesOf()).toHaveLength(needsYou);
    expect((await statusesOf()).every((status) => status === 'needs-approval' || status === 'done')).toBe(true);
    expect(await titles()).toEqual(expect.arrayContaining([NEEDS.title, EDGE_IN.title]));
    expect(await headings()).toEqual([]); // One group: the tab names it.
    expect(await note().isHidden()).toBe(true); // The note is All's.

    await openTab('Working');
    expect(await statusesOf()).toEqual(Array(working).fill('working'));
    expect(await titles()).toContain(BUSY.title);
  });

  it('moves between tabs with the arrow keys, Home and End (ARIA tabs), and patches rows in place', async () => {
    await openTab('All');
    // Marks the Waiting row's node: a tab switch that rebuilt it would lose the mark.
    await peek().locator('#sessions .row', { hasText: NEEDS.title }).evaluate((row) => ((row as HTMLElement & { same?: boolean }).same = true));
    await peek().locator('#tab-all').focus();

    await peek().keyboard.press('ArrowRight');
    expect(await focused()).toBe('tab-needs-you');
    expect(await tabsState()).toEqual(['tab-all:false:-1', 'tab-needs-you:true:0', 'tab-working:false:-1']);
    expect(await peek().locator('#sessions .row', { hasText: NEEDS.title }).evaluate((row) => (row as HTMLElement & { same?: boolean }).same)).toBe(true);
    await peek().keyboard.press('ArrowRight');
    expect(await focused()).toBe('tab-working');
    await peek().keyboard.press('ArrowRight'); // Wraps round.
    expect(await focused()).toBe('tab-all');
    await peek().keyboard.press('End');
    expect(await focused()).toBe('tab-working');
    // The Busy row's node, marked on Working, is the one All shows.
    await peek().locator('#sessions .row', { hasText: BUSY.title }).evaluate((row) => ((row as HTMLElement & { same?: boolean }).same = true));
    await peek().keyboard.press('Home');
    expect(await focused()).toBe('tab-all');
    expect(await tabsState()).toEqual(['tab-all:true:0', 'tab-needs-you:false:-1', 'tab-working:false:-1']);
    expect(await peek().locator('#sessions .row', { hasText: BUSY.title }).evaluate((row) => (row as HTMLElement & { same?: boolean }).same)).toBe(true);
    // Tab leaves the tabs for the list's one tab stop.
    await peek().keyboard.press('Tab');
    expect(await peek().evaluate(() => document.activeElement?.classList.contains('row'))).toBe(true);
  });

  it('announces the counts politely', async () => {
    const said = peek().locator('#counts-said');
    expect(await said.getAttribute('role')).toBe('status');
    const [all, needsYou, working] = await counts();
    expect(await said.textContent()).toBe(`${all} sessions, ${needsYou} need you, ${working} working`);
  });

  it('finds a hidden session by title from Ctrl+F, opens it with Enter, and Esc steps back: thread, search, Peek', async () => {
    await focusPeekWindow();
    await peek().keyboard.press(process.platform === 'darwin' ? 'Meta+F' : 'Control+F');
    expect(await focused()).toBe('search');

    await peek().keyboard.type('powershell PROMPT');

    await expect.poll(titles).toEqual([OLD.title]);
    expect(await headings()).toEqual(['Older 1']);
    expect(await note().isHidden()).toBe(true);
    expect(await peek().locator('#counts-said').textContent()).toBe('1 session found');

    await peek().keyboard.press('Enter');

    await expect.poll(() => peek().locator('#thread-title').textContent(), { timeout: 5_000 }).toBe(OLD.title);
    // Sampled, not checked once: the thread it opened stays put.
    for (let i = 0; i < 10; i++) {
      expect(await showing()).toEqual({ list: false, thread: true });
      await peek().waitForTimeout(200);
    }

    await pressInPeek('Escape'); // The thread: back to the results.
    await expect.poll(showing).toEqual({ list: true, thread: false });
    expect(await titles()).toEqual([OLD.title]);
    expect(await focused()).toBe(OLD.id);

    await pressInPeek('Escape'); // The search: the whole list again.
    await expect.poll(() => peek().locator('#search').inputValue()).toBe('');
    expect(await titles()).not.toContain(OLD.title);
    expect(await note().textContent()).toBe('2 older sessions are hidden here. Search finds them.');
    expect(await peekVisible()).toBe(true);
    // Its row went with the search: the selection, and focus, take the list's first row, not the page.
    expect(await peek().evaluate(() => document.activeElement === document.querySelector('#sessions .row'))).toBe(true);

    await pressInPeek('Escape'); // The Peek.
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
  });

  it('finds hidden sessions by project, the arrow keys move from the box through the results, and Enter opens one', async () => {
    await hoverIndicatorUntilPeekOpens();
    await focusPeekWindow();
    await openTab('Working');
    await peek().locator('#search').fill('old-work');

    // A new search starts broad, on All, where the older sessions are.
    expect(await tabsState()).toEqual(['tab-all:true:0', 'tab-needs-you:false:-1', 'tab-working:false:-1']);
    await expect.poll(headings).toEqual(expect.arrayContaining(['Older 2']));
    expect(await titles()).toEqual(expect.arrayContaining([OLD.title, EDGE_OUT.title, EDGE_IN.title, NEEDS.title, BUSY.title]));
    expect(await peek().locator('#counts-said').textContent()).toBe('5 sessions found');
    // A tab narrows the search; the search stays.
    await openTab('Needs you');
    expect((await titles()).sort()).toEqual([EDGE_IN.title, NEEDS.title].sort());
    await openTab('All');
    await peek().locator('#search').focus();

    await peek().keyboard.press('ArrowDown');
    const first = await focused();
    expect(first).toBe(await peek().locator('#sessions .row').first().getAttribute('data-id'));
    await peek().keyboard.press('End');
    expect(await focused()).toBe(await peek().locator('#sessions .row').last().getAttribute('data-id'));
    await peek().keyboard.press('Enter');
    await expect.poll(showing).toEqual({ list: false, thread: true });
    await peek().locator('#back').click();
  });

  it('takes any characters as plain text, says when nothing matches, and keeps at most 200 characters', async () => {
    await peek().locator('#search').fill('<img src=x onerror="document.title=1"> (.*) %s \\');

    await expect.poll(() => peek().locator('#nothing').textContent()).toBe('No sessions match your search');
    expect(await peek().locator('#nothing').isVisible()).toBe(true);
    expect(await titles()).toEqual([]);
    expect(await peek().locator('#list img').count()).toBe(0);
    expect(await peek().title()).toBe('Terminal-Sessions Peek');
    expect(await peek().locator('#counts-said').textContent()).toBe('No sessions found');

    await peek().locator('#search').fill('');
    await peek().locator('#search').pressSequentially('x'.repeat(250), { delay: 0 });
    expect((await peek().locator('#search').inputValue()).length).toBe(200);
    await peek().locator('#search').fill('');
  });

  it('keeps the focused row the same node while a search narrows the list around it', async () => {
    await peek().locator('#sessions .row', { hasText: BUSY.title }).focus();
    await peek().evaluate(() => ((document.activeElement as HTMLElement & { same?: boolean }).same = true));

    await peek().locator('#search').evaluate((box: HTMLInputElement) => {
      box.value = 'busy';
      box.dispatchEvent(new Event('input'));
    });

    await expect.poll(titles).toEqual([BUSY.title]);
    expect(await peek().evaluate(() => (document.activeElement as HTMLElement & { same?: boolean }).same === true)).toBe(true);
    await peek().locator('#search').evaluate((box: HTMLInputElement) => {
      box.value = '';
      box.dispatchEvent(new Event('input'));
    });
    expect(await peek().evaluate(() => (document.activeElement as HTMLElement & { same?: boolean }).same === true)).toBe(true);
  });

  it('puts an older session opened from a search where it really is once its Status changes, so the rows match the count and the note (#57 ruling)', async () => {
    await openTab('All');
    await focusPeekWindow();
    await peek().locator('#search').fill('powershell prompt');
    await expect.poll(titles).toEqual([OLD.title]);
    await peek().locator('#search').press('Enter');
    await expect.poll(() => peek().locator('#thread-title').textContent(), { timeout: 5_000 }).toBe(OLD.title);
    await pressInPeek('Escape'); // Back to the results.
    await pressInPeek('Escape'); // The search clears: Older is drawn no more.
    await expect.poll(() => peek().locator('#search').inputValue()).toBe('');
    const rowsMatchCount = async () => (await statusesOf()).length === (await counts())[0];

    for (const [hook, status] of [
      [{ hook_event_name: 'UserPromptSubmit' }, 'working'],
      [{ hook_event_name: 'Notification', notification_type: 'permission_prompt' }, 'needs-approval'],
    ] as const) {
      await runHook({ session_id: OLD.id, cwd: 'C:\\work\\old-work', ...hook });
      await expect.poll(statusesOf, { timeout: 5_000 }).toContain(status);
      // Listed because it is no longer Idle, and counted once: no hidden row counted, no counted row missing.
      expect(await titles()).toContain(OLD.title);
      expect(await rowsMatchCount()).toBe(true);
      expect(await note().textContent()).toBe('1 older session is hidden here. Search finds it.');
    }
    await runHook({ session_id: OLD.id, hook_event_name: 'SessionEnd' });
  });

  it('clears the search and the opened rows when the Peek closes, so a reopened Peek shows the normal list (#57 ruling)', async () => {
    await openTab('All');
    await focusPeekWindow();
    await peek().locator('#search').fill('powershell prompt');
    await expect.poll(titles).toEqual([OLD.title]);

    await peek().evaluate(() => window.peek.escape()); // Closes the Peek with a query still in the box.
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
    await hoverIndicatorUntilPeekOpens();

    expect(await peek().locator('#search').inputValue()).toBe('');
    expect(await titles()).not.toContain(OLD.title);
    expect(await note().textContent()).toBe('2 older sessions are hidden here. Search finds them.');
    expect(await peek().locator('#counts-said').textContent()).toMatch(/ sessions?, \d+ needs? you, \d+ working$/);
  });

  /** Opens `title`'s row with the keyboard, waits for its Done to be read (its row leaves Done), then Esc back to the list. */
  async function openReadAndGoBack(title: string) {
    const needsYou = (await counts())[1];
    await focusPeekWindow();
    await peek().locator('#sessions .row', { hasText: title }).focus();
    await peek().keyboard.press('Enter');
    await expect.poll(() => peek().locator('#thread-title').textContent(), { timeout: 5_000 }).toBe(title);
    // Read at once: its row leaves Done, while the row and every count stay put until the Peek closes (#91 ruling).
    await expect.poll(() => peek().locator('#sessions > li', { hasText: title }).getAttribute('data-status'), { timeout: 5_000 }).toBe('idle');
    await peek().waitForTimeout(1_500); // Pushes come every second.
    expect((await counts())[1]).toBe(needsYou);
    await pressInPeek('Escape');
    await expect.poll(showing).toEqual({ list: true, thread: false });
  }

  /** Closes the Peek with Esc and opens it again with the pointer. */
  async function closeAndReopen() {
    await pressInPeek('Escape');
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
    await moveCursorAway();
    await hoverIndicatorUntilPeekOpens();
  }

  it('keeps an old Done opened from All in its row until the Peek closes, and Back lands on it (#57 ruling)', async () => {
    await openTab('All');
    await runHook({ session_id: EDGE_OUT.id, hook_event_name: 'Stop', cwd: 'C:\\work\\old-work', last_assistant_message: 'Done once more.' });
    await expect.poll(titles, { timeout: 5_000 }).toContain(EDGE_OUT.title);

    await openReadAndGoBack(EDGE_OUT.title);

    // Read, and 48 h 01 m old: the rule would hide it, but its row stays where it was, with focus.
    expect(await focused()).toBe(EDGE_OUT.id);
    expect(await peek().locator(`#sessions > li[data-group="needs-you"] .row[data-id="${EDGE_OUT.id}"]`).count()).toBe(1);
    // One number per thing on screen: the Needs you heading and its tab both count the kept row (#91 ruling).
    const needsYou = (await counts())[1];
    expect((await headings())[0]).toBe(`Needs you ${needsYou}`);

    await closeAndReopen();
    expect(await titles()).not.toContain(EDGE_OUT.title);
    expect((await counts())[1]).toBe(needsYou - 1);
  });

  it('keeps a Done opened from the Needs you tab on that tab until the Peek closes, and Back lands on it (#57 ruling)', async () => {
    const FRESH = { id: 'tabs-fresh-done', title: 'A fresh reply to read', ago: MINUTE };
    write(FRESH);
    await expect.poll(titles, { timeout: 5_000 }).toContain(FRESH.title);
    await runHook({ session_id: FRESH.id, hook_event_name: 'Stop', cwd: 'C:\\work\\old-work', last_assistant_message: 'Fresh.' });
    await openTab('Needs you');
    await expect.poll(titles, { timeout: 5_000 }).toContain(FRESH.title);

    await openReadAndGoBack(FRESH.title);

    // Read, so no longer Needs you: its row stays on the tab it was opened from, with focus.
    expect(await focused()).toBe(FRESH.id);
    expect(await tabsState()).toEqual(['tab-all:false:-1', 'tab-needs-you:true:0', 'tab-working:false:-1']);
    expect(await titles()).toContain(FRESH.title);

    await closeAndReopen();
    expect(await tabsState()).toEqual(['tab-all:false:-1', 'tab-needs-you:true:0', 'tab-working:false:-1']);
    expect(await titles()).not.toContain(FRESH.title);
    await openTab('All');
    expect(await titles()).toContain(FRESH.title); // Under Last 48 hours, by the rule.
  });

  it('keeps every Done opened in this Peek, not just the last, and Back lands on each (#57 ruling)', async () => {
    const A = { id: 'tabs-two-done-a', title: 'First reply to read', ago: 3 * MINUTE };
    const B = { id: 'tabs-two-done-b', title: 'Second reply to read', ago: 2 * MINUTE };
    for (const session of [A, B]) write(session);
    await expect.poll(titles, { timeout: 5_000 }).toEqual(expect.arrayContaining([A.title, B.title]));
    for (const session of [A, B]) await runHook({ session_id: session.id, hook_event_name: 'Stop', cwd: 'C:\\work\\old-work', last_assistant_message: 'Ready.' });
    await openTab('Needs you');
    await expect.poll(titles, { timeout: 5_000 }).toEqual(expect.arrayContaining([A.title, B.title]));

    await openReadAndGoBack(A.title);
    await openReadAndGoBack(B.title);

    // Both are read, so neither is Needs you now, yet both rows stay on the tab they were opened from.
    expect(await focused()).toBe(B.id);
    expect(await titles()).toEqual(expect.arrayContaining([A.title, B.title]));

    await closeAndReopen();
    expect(await titles()).not.toContain(A.title);
    expect(await titles()).not.toContain(B.title);
    await openTab('All');
  });

  it('says so when a tab lists nothing, and drops the hidden note once nothing is hidden', async () => {
    // Nothing Working is left: the Code sessions this describe made Working end.
    for (const id of [NEEDS.id, BUSY.id]) await runHook({ session_id: id, hook_event_name: 'SessionEnd' });
    await expect.poll(statusesOf, { timeout: 5_000 }).not.toContain('working');
    await invokeAs(app, 'peek.html', 'peek:read', EDGE_IN.id);
    rmSync(join(folder, `${EDGE_OUT.id}.jsonl`));
    rmSync(join(folder, `${OLD.id}.jsonl`));

    await expect.poll(() => note().isHidden(), { timeout: 5_000 }).toBe(true);
    await openTab('Working');
    await expect.poll(counts).toEqual([expect.any(Number), expect.any(Number), 0]);
    expect(await peek().locator('#nothing').textContent()).toBe('Nothing is working right now');
    expect(await peek().locator('#nothing').isVisible()).toBe(true);
    expect(await titles()).toEqual([]);
    await openTab('All');
    expect(await peek().locator('#nothing').isVisible()).toBe(false);
  });

  it('moves focus to the next row, else the previous, else the tab, when the focused row leaves its tab (never <body>)', async () => {
    // Nothing is Working here: the test before it ended every Working session.
    const FIRST = { id: 'tabs-focus-first', title: 'Working focus first', ago: 2 * MINUTE };
    const SECOND = { id: 'tabs-focus-second', title: 'Working focus second', ago: 3 * MINUTE };
    for (const session of [FIRST, SECOND]) {
      write(session);
      await expect.poll(titles, { timeout: 5_000 }).toContain(session.title);
      await runHook({ session_id: session.id, hook_event_name: 'UserPromptSubmit', cwd: 'C:\\work\\old-work' });
    }
    await openTab('Working');
    await expect.poll(titles, { timeout: 5_000 }).toEqual([FIRST.title, SECOND.title]);
    await focusPeekWindow();

    // The focused row finishes: focus goes to the next row.
    await peek().locator(`#sessions .row[data-id="${FIRST.id}"]`).focus();
    await runHook({ session_id: FIRST.id, hook_event_name: 'Stop', cwd: 'C:\\work\\old-work', last_assistant_message: 'One.' });
    await expect.poll(titles, { timeout: 5_000 }).toEqual([SECOND.title]);
    expect(await focused()).toBe(SECOND.id);

    // The only Working row finishes while focused: focus goes to the open tab.
    await runHook({ session_id: SECOND.id, hook_event_name: 'Stop', cwd: 'C:\\work\\old-work', last_assistant_message: 'Two.' });
    await expect.poll(titles, { timeout: 5_000 }).toEqual([]);
    expect(await focused()).toBe('tab-working');
    await openTab('All');
    for (const session of [FIRST, SECOND]) await invokeAs(app, 'peek.html', 'peek:read', session.id);
  });

  it('never ran the `claude` program', () => {
    expect(existsSync(fakeClaudeLog)).toBe(false);
  });
});

// Sequential: the session is released once, then replied to, failed and drafted in turn.
describe('Reply from the Peek (#62)', SEQUENTIAL, () => {
  const projects = join(claudeDir, 'projects');
  const folder = join(projects, 'C--work-reply-app');
  /** A real folder for the session to run in, as its transcript names it. */
  const workdir = join(home, 'reply-app');
  const REPLY = { id: 'c62a0000-0000-4000-8000-000000000001', title: 'Tidy the reply app' };
  const DESKTOP = { id: '1f0c6a52-3a6e-4c7e-9b1e-5d2a4f0e8a11', title: 'Move the contact form to its own route' };
  const file = join(folder, `${REPLY.id}.jsonl`);
  const row = (title: string) => peekPage().locator('#sessions .row', { hasText: title });
  /** The session's item in the list, which carries its Status. */
  const listRow = () => peekPage().locator('#sessions > li', { hasText: REPLY.title });
  const composerVisible =() => peekPage().locator('#composer').isVisible();
  const openFootVisible = () => peekPage().locator('#open-foot').isVisible();
  const replyNote = () => peekPage().locator('#reply-text').textContent();
  const pendingSteps = () => peekPage().$$eval('#pending > li .text', (texts) => texts.map((text) => text.textContent));
  const lastSteps = (n: number) => peekPage().$$eval('#items > li .text', (texts, n) => texts.slice(-n).map((text) => text.textContent), n);
  /** Every call the fake claude took, oldest first. */
  const calls = (): { args: string[]; cwd: string; stdin: string; replyMarker: string | null }[] =>
    existsSync(fakeClaudeLog) ? readFileSync(fakeClaudeLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
  /**
   * Runs `payload` as a hook of the reply call number `call` (from 1) took, once it has started: with
   * the marker the app started it with, as the real claude's hooks inherit it.
   */
  const ownHook = async (call: number, payload: object) => {
    await expect.poll(() => calls().length, { timeout: 5_000 }).toBeGreaterThanOrEqual(call);
    const marker = calls()[call - 1].replyMarker;
    expect(marker).toMatch(/^[0-9a-f]{16}$/);
    return runHook(payload, userData, { TERMINAL_SESSIONS_REPLY: marker! });
  };
  const setMode = (mode: object) => writeFileSync(fakeClaudeMode, JSON.stringify(mode));
  /** Our SessionStart hook, as install leaves it in the Claude Code settings: replies need it (#62). */
  const startHook = { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: electronBinary, args: ['--terminal-sessions-hook', join(userData, 'hook-channel')], timeout: 5 }] }] } };
  let settingsBefore: string | null;

  /** Opens `title`'s thread in a Peek opened by hover. */
  async function openThread(title: string) {
    if (!(await peekVisible())) await hoverIndicatorUntilPeekOpens();
    if (await peekPage().locator('#thread').isVisible()) await peekPage().locator('#back').click();
    await expect.poll(() => row(title).count(), { timeout: 5_000 }).toBe(1);
    await row(title).click();
    await expect.poll(() => peekPage().locator('#thread-title').textContent()).toBe(title);
  }

  beforeAll(() => {
    settingsBefore = existsSync(claudeFile) ? readFileSync(claudeFile, 'utf8') : null;
    writeFileSync(claudeFile, JSON.stringify(startHook));
    mkdirSync(folder, { recursive: true });
    mkdirSync(workdir, { recursive: true });
    const line = (entry: object) => `${JSON.stringify({ sessionId: REPLY.id, cwd: workdir, entrypoint: 'cli', timestamp: new Date().toISOString(), ...entry })}\n`;
    writeFileSync(
      file,
      line({ type: 'custom-title', customTitle: REPLY.title }) +
        line({ type: 'user', message: { role: 'user', content: 'Tidy the imports' } }) +
        line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Tidied.' }], stop_reason: 'end_turn' } }),
    );
  });
  afterAll(async () => {
    await pressInPeek('Escape');
    await pressInPeek('Escape');
    await moveCursorAway();
    rmSync(folder, { recursive: true, force: true });
    rmSync(workdir, { recursive: true, force: true });
    rmSync(fakeClaudeMode, { force: true });
    rmSync(fakeClaudeLog, { force: true }); // Later describes check that nothing else ran it.
    if (settingsBefore === null) rmSync(claudeFile, { force: true });
    else writeFileSync(claudeFile, settingsBefore);
    await forgetStatuses(REPLY.id);
  }, 30_000);

  it('offers Open Claude, no composer, for a session run in the desktop app, and for a terminal session not yet heard to end', async () => {
    await openThread(DESKTOP.title);
    expect(await composerVisible()).toBe(false);
    expect(await openFootVisible()).toBe(true);

    await openThread(REPLY.title);
    expect(await composerVisible()).toBe(false);
    expect(await openFootVisible()).toBe(true);
  });

  it('shows the composer once the session is heard to open and end (SessionStart, SessionEnd), and Open Claude again once it is opened again', async () => {
    // An end with no start heard: whatever opened it, unheard, may still hold it.
    await runHook({ session_id: REPLY.id, hook_event_name: 'SessionEnd' });
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(await composerVisible()).toBe(false);

    await runHook({ session_id: REPLY.id, hook_event_name: 'SessionStart', source: 'resume' });
    await runHook({ session_id: REPLY.id, hook_event_name: 'SessionEnd' });
    await expect.poll(composerVisible, { timeout: 3_000 }).toBe(true);
    expect(await openFootVisible()).toBe(false);
    expect(await peekPage().locator('#reply').getAttribute('placeholder')).toBe('Reply to Claude Code…');
    expect(await peekPage().locator('#send').isDisabled()).toBe(true); // Nothing typed yet.

    await runHook({ session_id: REPLY.id, hook_event_name: 'SessionStart', source: 'resume' });
    await expect.poll(composerVisible, { timeout: 3_000 }).toBe(false);
    expect(await openFootVisible()).toBe(true);

    await runHook({ session_id: REPLY.id, hook_event_name: 'SessionEnd' });
    await expect.poll(composerVisible, { timeout: 3_000 }).toBe(true);
  });

  it('sends a reply with Enter: it streams in as Working, then Done, and the thread then shows it from the file', async () => {
    setMode({ reply: 'All twelve tests pass now.', delayMs: 1_500 });
    await openThread(REPLY.title);
    await peekPage().locator('#reply').fill('Run the tests again');

    await peekPage().locator('#reply').press('Enter');

    expect(await peekPage().locator('#reply').inputValue()).toBe('');
    await expect.poll(replyNote, { timeout: 3_000 }).toBe('Working…');
    // The answer streams in two parts (fake-claude.cjs), under the reply, before the file has either: the first now.
    await expect.poll(pendingSteps, { timeout: 5_000 }).toEqual(['Run the tests again', 'All twelve te']);
    expect(await peekPage().locator('#send').isDisabled()).toBe(true);
    await expect.poll(replyNote, { timeout: 5_000 }).toBe('Done');
    // The session's file now holds them, so the streamed copy goes and the thread draws them once.
    await expect.poll(() => lastSteps(2), { timeout: 5_000 }).toEqual(['Run the tests again', 'All twelve tests pass now.']);
    await expect.poll(pendingSteps, { timeout: 3_000 }).toEqual([]);
    expect(calls()).toEqual([{ args: ['-p', '--resume', REPLY.id, '--output-format', 'stream-json', '--verbose'], cwd: workdir, stdin: 'Run the tests again', claudeEnv: expect.any(Array), replyMarker: expect.stringMatching(/^[0-9a-f]{16}$/) }]);
    const spawns = await app.evaluate(() => (globalThis as unknown as { claudeSpawns: { shell: unknown }[] }).claudeSpawns);
    expect(spawns.map(({ shell }) => shell)).toEqual([false]);
    // Its claude has exited: nothing holds the session, so the composer stays for the next reply.
    expect(await composerVisible()).toBe(true);
  });

  it('passes quotes, new lines and a leading dash on unchanged, as the reply alone', async () => {
    rmSync(fakeClaudeLog, { force: true });
    setMode({ reply: 'Noted.' });
    await openThread(REPLY.title);
    const text = '--resume x\n"quoted" and \'single\' `ticks` $HOME %PATH%';
    await peekPage().locator('#reply').fill(text);

    await peekPage().locator('#send').click();

    await expect.poll(replyNote, { timeout: 5_000 }).toBe('Done');
    expect(calls().map(({ args, stdin }) => ({ args, stdin }))).toEqual([{ args: ['-p', '--resume', REPLY.id, '--output-format', 'stream-json', '--verbose'], stdin: text }]);
  });

  it('says why when the reply fails, puts it back in the box, and never leaves the session Working', async () => {
    setMode({ mode: 'signed-out' });
    await openThread(REPLY.title);
    await peekPage().locator('#reply').fill('Try once more');

    await peekPage().locator('#reply').press('Enter');

    await expect.poll(replyNote, { timeout: 5_000 }).toBe('Claude Code isn’t signed in. Run claude in a terminal to sign in.');
    expect(await peekPage().locator('#reply').inputValue()).toBe('Try once more');
    expect(await pendingSteps()).toEqual([]);

    // A crash midway, after its start and prompt hooks, as the real claude's would send them; a
    // crash sends no SessionEnd, yet the app's own claude has exited, so it is released and Idle. It
    // crashes when told, not after a set time: the two hooks took longer than 1.5 s on the macOS runner (#155).
    const crashNow = join(home, 'crash-now');
    rmSync(crashNow, { force: true });
    setMode({ mode: 'crash', untilFile: crashNow });
    await peekPage().locator('#back').click();
    await openThread(REPLY.title);
    const call = calls().length + 1;
    await peekPage().locator('#reply').press('Enter'); // The draft came back with the thread.
    await expect.poll(replyNote, { timeout: 3_000 }).toBe('Working…');
    await ownHook(call, { session_id: REPLY.id, hook_event_name: 'SessionStart', source: 'resume' });
    await ownHook(call, { session_id: REPLY.id, hook_event_name: 'UserPromptSubmit' });
    await peekPage().locator('#back').click();
    await expect.poll(() => listRow().getAttribute('data-status'), { timeout: 3_000 }).toBe('working');

    writeFileSync(crashNow, '');
    await expect.poll(() => listRow().getAttribute('data-status'), { timeout: 5_000 }).toBe('idle');
    await row(REPLY.title).click();
    expect(await replyNote()).toBe('Claude Code stopped before it was done (exit code 3)');
    expect(await composerVisible()).toBe(true);
    expect(await peekPage().locator('#reply').inputValue()).toBe('Try once more');
  });

  it('leaves the session held when a terminal opens it while a reply runs: Open Claude, once the reply is done', async () => {
    setMode({ reply: 'Fine.', delayMs: 1_500 });
    await openThread(REPLY.title);
    await peekPage().locator('#reply').fill('One more thing');
    const call = calls().length + 1;
    await peekPage().locator('#reply').press('Enter');
    await expect.poll(replyNote, { timeout: 3_000 }).toBe('Working…');

    // A terminal opening it, then the reply's own claude starting, as the real one does: it is told by its marker, not by order.
    await runHook({ session_id: REPLY.id, hook_event_name: 'SessionStart', source: 'resume' });
    await ownHook(call, { session_id: REPLY.id, hook_event_name: 'SessionStart', source: 'resume' });

    await expect.poll(composerVisible, { timeout: 8_000 }).toBe(false);
    expect(await openFootVisible()).toBe(true);
    await runHook({ session_id: REPLY.id, hook_event_name: 'SessionEnd' }); // That terminal closes.
    await expect.poll(composerVisible, { timeout: 3_000 }).toBe(true);
  });

  it('keeps a half-typed reply: it holds the Peek open, survives Back and the Peek closing, and comes back with the thread', async () => {
    await openThread(REPLY.title);
    await peekPage().locator('#reply').fill('Half a thought');
    await moveCursorAway();
    // Held: sampled over longer than the close grace, with the pointer where it rests.
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await peekVisible()).toBe(true);
    }

    await pressInPeek('Escape'); // Back to the list: the draft no longer shows, so it holds nothing.
    await expect.poll(peekVisible, { timeout: 3_000 }).toBe(false);

    await openThread(REPLY.title);
    expect(await peekPage().locator('#reply').inputValue()).toBe('Half a thought');
    await peekPage().locator('#reply').fill('');
    await moveCursorAway();
    await expect.poll(peekVisible, { timeout: 3_000 }).toBe(false);
  });

  it('refuses a reply from any page but the Peek, of any other shape, and to a session some process holds', async () => {
    rmSync(fakeClaudeLog, { force: true });
    expect(await invokeAs(app, 'indicator.html', 'peek:send', { id: REPLY.id, text: 'hi' })).toBe('refused');
    expect(await invokeAs(app, 'peek.html', 'peek:send', { id: '../x', text: 'hi' })).toBe('refused');
    expect(await invokeAs(app, 'peek.html', 'peek:send', { id: REPLY.id, text: '   ' })).toBe('refused');
    expect(await invokeAs(app, 'peek.html', 'peek:send', { id: REPLY.id, text: 'x'.repeat(100_001) })).toBe('refused');
    // Accepted as input, refused as a send: the desktop app's session, and one a terminal holds again.
    await invokeAs(app, 'peek.html', 'peek:send', { id: DESKTOP.id, text: 'hi' });
    await runHook({ session_id: REPLY.id, hook_event_name: 'UserPromptSubmit' });
    await invokeAs(app, 'peek.html', 'peek:send', { id: REPLY.id, text: 'hi' });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(calls()).toEqual([]);
  });
});

describe('Reply into the Claude app (Windows)', SEQUENTIAL, () => {
  // A desktop-app session's reply is typed into the app's own message box (app-typing.ts). Here
  // the "app" is a stand-in (fixtures/fake-chat-app) that logs each message it takes, found by its
  // own process and window names, so the real Claude app is never reached. The keystrokes go to
  // the window in front, and the script stops when that is not the stand-in's box, so leave the
  // desktop alone while this runs: a click elsewhere fails a case rather than typing there.
  const windows = process.platform === 'win32';
  const DESKTOP = { id: '1f0c6a52-3a6e-4c7e-9b1e-5d2a4f0e8a11', title: 'Move the contact form to its own route' };
  const appData = join(home, 'claude-app-data');
  const records = join(appData, 'claude-code-sessions', 'account', 'org');
  const chatLog = join(home, 'fake-chat.jsonl');
  /** Text that makes the stand-in's other window take the focus (FAKE_CHAT_STEAL). */
  const STEAL = 'Steal-the-focus-now';
  let fake: ElectronApplication | null = null;
  let fakePage: Page;

  /** Says which of the stand-in's chats the app keeps for the desktop session. */
  const appTitle = (title: string) => writeFileSync(join(records, 'local_desktop.json'), JSON.stringify({ title, cliSessionId: DESKTOP.id }));
  const sentToApp = (): { chat: string; text: string }[] => (existsSync(chatLog) ? readFileSync(chatLog, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);
  const replyNote = () => peekPage().locator('#reply-text').textContent();
  const fakeWindow = <T>(fn: (win: Electron.BrowserWindow) => T) =>
    fake!.evaluate(({ BrowserWindow }, body) => new Function('win', `return (${body})(win)`)(BrowserWindow.getAllWindows().find((win) => win.getTitle() === 'Fake Chat')), fn.toString()) as Promise<T>;

  async function openDesktopThread() {
    if (!(await peekVisible())) await hoverIndicatorUntilPeekOpens();
    if (await peekPage().locator('#thread').isVisible()) await peekPage().locator('#back').click();
    await peekPage().locator('#sessions .row', { hasText: DESKTOP.title }).click();
    await expect.poll(() => peekPage().locator('#thread-title').textContent()).toBe(DESKTOP.title);
  }

  /** Types `text` in the Peek's composer and sends it, then waits until the reply is no longer under way. */
  async function reply(text: string) {
    if (!(await peekVisible()) || !(await peekPage().locator('#thread').isVisible())) await openDesktopThread();
    await peekPage().locator('#reply').fill(text);
    await peekPage().locator('#send').click();
    await expect.poll(replyNote, { timeout: 30_000 }).not.toBe('Typing it into the Claude app…');
  }

  beforeAll(async () => {
    if (!windows) return;
    mkdirSync(records, { recursive: true });
    appTitle('Beta chat');
    // Its own profile, not the test's temp one: Electron started with a temp USERPROFILE crashes (see hookEnv).
    fake = await electron.launch({ args: [join(fixtures, 'fake-chat-app', 'main.cjs')], env: { ...process.env, FAKE_CHAT_LOG: chatLog, FAKE_CHAT_STEAL: STEAL } as Record<string, string> });
    fakePage = await fake.firstWindow();
    await fakePage.waitForLoadState();
    await closeOrKill(app);
    await launch({ TS_APP_TYPING: '1', TS_CLAUDE_APP_DATA: appData, TS_CLAUDE_APP_PROCESS: 'electron', TS_CLAUDE_APP_WINDOW: 'Fake Chat' });
  }, 60_000);
  afterAll(async () => {
    if (!windows) return;
    await fake?.close().catch(() => {});
    await closeOrKill(app);
    await launch({});
    rmSync(appData, { recursive: true, force: true });
    rmSync(chatLog, { force: true });
  }, 60_000);

  it.runIf(windows)('shows the composer, not Open Claude, for a session the Claude app runs, and types the reply into that session there', async () => {
    await openDesktopThread();
    expect(await peekPage().locator('#composer').isVisible()).toBe(true);
    expect(await peekPage().locator('#open-foot').isVisible()).toBe(false);
    expect(await replyNote()).toBe('Typed into this session in the Claude app');
    await fakeWindow((win) => win.blur()); // The user is elsewhere, as when they reply from the Peek.
    await expect.poll(() => fakeWindow((win) => win.isFocused())).toBe(false);

    await reply('Hello from the Peek ✓ émoji 🎉\nand a second line');

    expect(await replyNote()).toBe('Sent in the Claude app');
    expect(sentToApp()).toEqual([{ chat: 'Beta chat', text: 'Hello from the Peek ✓ émoji 🎉\nand a second line' }]);
    expect(await fakePage.locator('#title').textContent()).toBe('Beta chat');
    expect(await fakeWindow((win) => win.isFocused())).toBe(false); // Focus went back.
  });

  it.runIf(windows)('types a long reply whole, with symbols a shell or a form would mangle', async () => {
    const long = `${'Line with "quotes", $dollars, `backticks`, <tags> & 100% ünïcødé. '.repeat(30)}end`;
    await reply(long);
    expect(await replyNote()).toBe('Sent in the Claude app');
    expect(sentToApp().at(-1)).toEqual({ chat: 'Beta chat', text: long });
  });

  it.runIf(windows)("never touches the user's unsent text in the app: it refuses, and the reply goes back in the box", async () => {
    await fakePage.locator('#composer').click();
    await fakePage.keyboard.type('my own draft');
    const before = sentToApp().length;

    await reply('Should not go');

    expect(await replyNote()).toBe('The Claude app has unsent text in this session’s message box. Send or clear it there first');
    expect(await peekPage().locator('#reply').inputValue()).toBe('Should not go');
    expect(sentToApp()).toHaveLength(before);
    expect(await fakePage.locator('#composer').textContent()).toBe('my own draft');
    await fakePage.evaluate(() => {
      document.querySelector('#composer')!.textContent = '';
      document.querySelector('#composer')!.dispatchEvent(new Event('input'));
    });
  });

  it.runIf(windows)('reaches a minimized app and minimizes it again', async () => {
    await fakeWindow((win) => win.minimize());
    await expect.poll(() => fakeWindow((win) => win.isMinimized())).toBe(true);

    await reply('While minimized');

    expect(await replyNote()).toBe('Sent in the Claude app');
    expect(sentToApp().at(-1)).toEqual({ chat: 'Beta chat', text: 'While minimized' });
    expect(await fakeWindow((win) => win.isMinimized())).toBe(true);
    await fakeWindow((win) => win.restore());
  });

  it.runIf(windows)('stops at once when another window takes the focus mid-reply, presses nothing more and says what may have gone there', async () => {
    const before = sentToApp().length;

    await reply(`Start ${STEAL} ${'and the rest of a long reply that keeps going. '.repeat(40)}end`);

    expect(await replyNote()).toBe(
      'Another window took the focus while the reply was typed into the Claude app, so it wasn’t sent. Part of it may have been typed into that window: check it',
    );
    expect(sentToApp()).toHaveLength(before);
    const other = () => fake!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.getTitle() === 'Fake Other')!.isFocused());
    expect(await other()).toBe(true); // Left with the window that took it.
    expect(await fakePage.locator('#composer').textContent()).not.toContain('end');
    await fake!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((win) => win.getTitle() === 'Fake Other')!.hide());
    await fakePage.evaluate(() => {
      document.querySelector('#composer')!.textContent = '';
      document.querySelector('#composer')!.dispatchEvent(new Event('input'));
    });
    await peekPage().locator('#reply').fill('');
  });

  it.runIf(windows)('types nothing when the title names two sessions in the app, or none, or the session is not in its list', async () => {
    const before = sentToApp().length;
    for (const [title, note] of [
      ['Twin chat', 'Another Claude app session has the same name. Rename one in the Claude app to reply from here'],
      ['Gone chat', 'The Claude app’s records list this session, but its sidebar doesn’t show it'],
    ]) {
      appTitle(title);
      await peekPage().locator('#reply').fill('');
      await reply('Wrong place?');
      expect(await replyNote()).toBe(note);
    }
    rmSync(join(records, 'local_desktop.json'));
    await peekPage().locator('#reply').fill('');
    await reply('Wrong place?');
    expect(await replyNote()).toBe('This session isn’t in the Claude app’s list');
    expect(sentToApp()).toHaveLength(before);
    appTitle('Beta chat');
    await peekPage().locator('#reply').fill('');
  });

  it.runIf(windows)('says the app is closed when it is, and keeps the reply', async () => {
    await fake!.close();
    fake = null;
    await reply('Nobody home');
    expect(await replyNote()).toBe('The Claude app isn’t open. Open it, then send again');
    expect(await peekPage().locator('#reply').inputValue()).toBe('Nobody home');
    await peekPage().locator('#reply').fill('');
    await pressInPeek('Escape');
    await pressInPeek('Escape');
    await moveCursorAway();
  });
});

// Sequential: the folder picked in one test is the one the next starts in, as the app remembers it.
describe('New session from the Peek (#64)', SEQUENTIAL, () => {
  const projects = join(claudeDir, 'projects');
  /** Real folders to start in, with the names a user's folders can have. */
  const spaced = join(home, 'new project');
  const unicode = join(home, 'Проект 世界 café');
  const dashed = join(home, '-p --resume');
  const view = () => peekPage().locator('#new');
  const note = () => peekPage().locator('#new-note-text').textContent();
  const folderShown = () => peekPage().locator('#folder-path').textContent();
  const box = () => peekPage().locator('#first-message');
  const startButton = () => peekPage().locator('#start');
  const row = (title: string) => peekPage().locator('#sessions > li', { hasText: title });
  const replyNote = () => peekPage().locator('#reply-text').textContent();
  /** The thread's steps as drawn: those read from the file, then those streamed that the file has yet to show. */
  const threadSteps = () => peekPage().$$eval('#items > li .text, #pending > li .text', (texts) => texts.map((text) => text.textContent));
  const calls = (): { args: string[]; cwd: string; stdin: string; replyMarker: string | null }[] =>
    existsSync(fakeClaudeLog) ? readFileSync(fakeClaudeLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
  const setMode = (mode: object) => writeFileSync(fakeClaudeMode, JSON.stringify(mode));
  /** Every session id started this run, for afterAll. */
  const startedIds = () => calls().flatMap(({ args }) => (args[1] === '--session-id' ? [args[2]] : []));
  /** Our SessionStart hook in the Claude Code settings: without it nothing counts as released (#62). */
  const startHook = { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: electronBinary, args: ['--terminal-sessions-hook', join(userData, 'hook-channel')], timeout: 5 }] }] } };
  let settingsBefore: string | null;
  let projectsBefore: string[];

  /** Makes the folder dialog, run in the main process, answer `path` (null: cancelled) without showing. */
  const dialogAnswers = (path: string | null) =>
    app.evaluate(({ dialog }, path) => {
      (dialog as unknown as { showOpenDialog: () => Promise<Electron.OpenDialogReturnValue> }).showOpenDialog = async () => (path === null ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [path] });
    }, path);

  /** Opens the New session form from the list's footer, in a Peek opened by hover. */
  async function openForm() {
    if (!(await peekVisible())) await hoverIndicatorUntilPeekOpens();
    if (await peekPage().locator('#thread').isVisible()) await peekPage().locator('#back').click();
    if (!(await view().isVisible())) await peekPage().locator('#new-session').click();
    await expect.poll(() => view().isVisible()).toBe(true);
  }

  /** Picks `folder` in the (stubbed) folder dialog. */
  async function pick(folder: string | null) {
    await dialogAnswers(folder);
    await peekPage().locator('#choose-folder').click();
  }

  beforeAll(() => {
    settingsBefore = existsSync(claudeFile) ? readFileSync(claudeFile, 'utf8') : null;
    writeFileSync(claudeFile, JSON.stringify(startHook));
    for (const folder of [spaced, unicode, dashed]) mkdirSync(folder, { recursive: true });
    projectsBefore = readdirSync(projects);
    rmSync(fakeClaudeLog, { force: true });
  });
  afterAll(async () => {
    const ids = startedIds();
    await pressInPeek('Escape');
    await pressInPeek('Escape');
    await moveCursorAway();
    for (const name of readdirSync(projects)) if (!projectsBefore.includes(name)) rmSync(join(projects, name), { recursive: true, force: true });
    for (const folder of [spaced, unicode, dashed]) rmSync(folder, { recursive: true, force: true });
    rmSync(fakeClaudeMode, { force: true });
    rmSync(fakeClaudeLog, { force: true }); // Later describes check that nothing else ran it.
    if (settingsBefore === null) rmSync(claudeFile, { force: true });
    else writeFileSync(claudeFile, settingsBefore);
    await forgetStatuses(...ids);
  }, 30_000);

  it('opens from New session in the footer: Start waits for a folder and a first message, and Esc goes back to the list', async () => {
    await openForm();

    expect(await folderShown()).toBe('No folder chosen');
    expect(await startButton().isDisabled()).toBe(true);
    await box().fill('Set up the project');
    expect(await startButton().isDisabled()).toBe(true); // Still no folder.

    await pressInPeek('Escape');
    await expect.poll(() => view().isVisible()).toBe(false);
    expect(await peekPage().locator('#list').isVisible()).toBe(true);
    expect(await peekVisible()).toBe(true);
  });

  it('takes a folder from the dialog only if it is a plain local one, keeping the one before; a cancel keeps it too', async () => {
    await openForm();
    expect(await box().inputValue()).toBe('Set up the project'); // Kept across Back.

    await pick(spaced);
    await expect.poll(folderShown).toBe(spaced);
    await pick('\\\\server\\share\\project');
    await expect.poll(note).toBe('Choose a folder on this computer, not a network or device path');
    expect(await folderShown()).toBe(spaced);
    await pick(join(home, 'no-such-folder'));
    await expect.poll(note).toBe('This folder isn’t there any more');
    await pick(null);
    expect(await folderShown()).toBe(spaced);
    expect(await startButton().isDisabled()).toBe(false);
    // The first message is required, with a folder too: blank or only spaces keeps Start disabled.
    await box().fill('  \n ');
    expect(await startButton().isDisabled()).toBe(true);
    await box().fill('Set up the project');
    expect(await startButton().isDisabled()).toBe(false);
    expect(readSettings().lastFolder).toBe(spaced); // Remembered for next time.
  });

  it('starts it: our id, the message on stdin, in that folder; listed as Working at once, its thread streams, then Done and the composer', async () => {
    setMode({ reply: 'The project is set up.', delayMs: 1_500 });
    await openForm();
    await box().fill('Set up the project');

    await box().press('Enter');

    // Its thread, with the first message and the answer streaming under it.
    await expect.poll(() => peekPage().locator('#thread-title').textContent(), { timeout: 5_000 }).toBe('Set up the project');
    expect(await peekPage().locator('#thread-where').textContent()).toContain('new project');
    await expect.poll(replyNote, { timeout: 3_000 }).toBe('Working…');
    await expect.poll(threadSteps, { timeout: 5_000 }).toEqual(['Set up the project', 'The project']);
    const [call] = calls();
    expect(call.args).toEqual(['-p', '--session-id', expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/), '--output-format', 'stream-json', '--verbose']);
    expect(call.cwd.toLowerCase()).toBe(spaced.toLowerCase());
    expect(call.stdin).toBe('Set up the project');
    expect(call.replyMarker).toMatch(/^[0-9a-f]{16}$/);
    const spawns = await app.evaluate(() => (globalThis as unknown as { claudeSpawns: { shell: unknown }[] }).claudeSpawns);
    expect(spawns.at(-1)!.shell).toBe(false);
    await peekPage().locator('#back').click();
    expect(await row('Set up the project').getAttribute('data-status')).toBe('working');
    await row('Set up the project').locator('.row').click();

    await expect.poll(replyNote, { timeout: 8_000 }).toBe('Done');
    // Its claude has exited, so no process holds it: the composer continues it (#62).
    await expect.poll(() => peekPage().locator('#reply').isVisible(), { timeout: 3_000 }).toBe(true);
    expect(await peekPage().locator('#reply').getAttribute('placeholder')).toBe('Reply to Claude Code…');
    await expect.poll(threadSteps, { timeout: 5_000 }).toEqual(['Set up the project', 'The project', ' is set up.']);
  });

  it.each([
    ['unicode', unicode],
    ['a leading dash', dashed],
  ])('starts in a folder whose name has %s, never as an argument', async (_case, folder) => {
    setMode({ reply: 'Ok.' });
    rmSync(fakeClaudeLog, { force: true });
    await openForm();
    await pick(folder);
    await expect.poll(folderShown).toBe(folder);
    await box().fill(`Hello from ${_case}`);

    await startButton().click();

    await expect.poll(() => calls().length, { timeout: 5_000 }).toBe(1);
    expect(calls()[0].cwd.toLowerCase()).toBe(folder.toLowerCase());
    expect(calls()[0].args.slice(0, 2)).toEqual(['-p', '--session-id']);
    await expect.poll(() => peekPage().locator('#thread-title').textContent(), { timeout: 5_000 }).toBe(`Hello from ${_case}`);
  });

  it('passes a first message with quotes, new lines and a leading dash, 10k characters long, on unchanged', async () => {
    setMode({ reply: 'Read it.' });
    rmSync(fakeClaudeLog, { force: true });
    await openForm();
    const text = `--resume x\n"quoted" and 'single' \`ticks\` $HOME %PATH%\n`.padEnd(10_000, 'abcdefghij');
    await box().fill(text);

    await startButton().click();

    await expect.poll(() => calls().length, { timeout: 5_000 }).toBe(1);
    expect(calls()[0].stdin).toBe(text);
    expect(calls()[0].args).toHaveLength(6);
  });

  it('says why when claude is not signed in, keeps the message, and deletes the prompt-only transcript it wrote: no row', async () => {
    setMode({ mode: 'signed-out' }); // Writes the prompt, as the real claude does, then fails.
    rmSync(fakeClaudeLog, { force: true });
    await openForm();
    await pick(spaced);
    await box().fill('Never listed');

    await startButton().click();

    await expect.poll(note, { timeout: 5_000 }).toBe('Claude Code isn’t signed in. Run claude in a terminal to sign in.');
    expect(await view().isVisible()).toBe(true);
    expect(await box().inputValue()).toBe('Never listed');
    expect(calls()).toHaveLength(1);
    const projectDir = join(projects, spaced.replace(/[^a-zA-Z0-9]/g, '-'));
    expect(existsSync(projectDir)).toBe(true); // The fake wrote there...
    expect(existsSync(join(projectDir, `${calls()[0].args[2]}.jsonl`))).toBe(false); // ...and the app deleted it.
    await pressInPeek('Escape');
    expect(await row('Never listed').count()).toBe(0);
  });

  it('keeps the first of two starts: when it fails after the second began, the form brings back its reason and message', async () => {
    setMode({ mode: 'signed-out', delayMs: 4_000 });
    await openForm();
    await box().fill('First, fails later');
    const before = calls().length;
    await startButton().click();
    await expect.poll(() => calls().length, { timeout: 5_000 }).toBe(before + 1); // It has read its mode.
    await expect.poll(() => peekPage().locator('#thread-title').textContent(), { timeout: 5_000 }).toBe('First, fails later');

    setMode({ reply: 'Second is done.' });
    await openForm();
    await box().fill('Second, goes through');
    await startButton().click();
    await expect.poll(() => peekPage().locator('#thread-title').textContent(), { timeout: 5_000 }).toBe('Second, goes through');

    // The first fails meanwhile and leaves nothing: its row goes, and the next New session says why.
    await expect.poll(() => row('First, fails later').count(), { timeout: 10_000 }).toBe(0);
    await openForm();
    await expect.poll(note).toBe('Claude Code isn’t signed in. Run claude in a terminal to sign in.');
    expect(await box().inputValue()).toBe('First, fails later');
    await box().fill('');
    await pressInPeek('Escape');
  });

  it('says why when claude crashes before writing anything, back on the form, and leaves no row', async () => {
    setMode({ mode: 'exit', stderr: 'Error: boom\n' });
    await openForm();
    await box().fill('Crashes at once');

    await startButton().click();

    await expect.poll(note, { timeout: 5_000 }).toBe('Error: boom');
    expect(await box().inputValue()).toBe('Crashes at once');
    await pressInPeek('Escape');
    expect(await row('Crashes at once').count()).toBe(0);
  });

  it('says why when claude is missing, or the folder has gone, without running anything', async () => {
    rmSync(fakeClaudeLog, { force: true });
    await openForm();
    await box().fill('Nothing runs');
    const path = await app.evaluate(() => process.env.PATH);
    await app.evaluate(({}, empty) => void (process.env.PATH = empty), join(home, 'empty-bin'));
    try {
      await startButton().click();
      await expect.poll(note, { timeout: 5_000 }).toBe('Claude Code isn’t installed here: no claude program found');
    } finally {
      await app.evaluate(({}, path) => void (process.env.PATH = path), path);
    }

    const gone = join(home, 'going');
    mkdirSync(gone);
    await pick(gone);
    await expect.poll(folderShown).toBe(gone);
    rmSync(gone, { recursive: true });
    await startButton().click();
    await expect.poll(note, { timeout: 5_000 }).toBe('This folder isn’t there any more');
    expect(calls()).toEqual([]);
  });

  it('starts only from the Peek page, only a first message: never a folder the page names', async () => {
    rmSync(fakeClaudeLog, { force: true });
    expect(await invokeAs(app, 'indicator.html', 'peek:start', { text: 'hi' })).toBe('refused');
    expect(await invokeAs(app, 'peek.html', 'peek:start', { text: 'hi', folder: home })).toBe('refused');
    expect(await invokeAs(app, 'peek.html', 'peek:start', { text: '  ' })).toBe('refused');
    expect(await invokeAs(app, 'indicator.html', 'peek:choose-folder', undefined)).toBe('refused');
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(calls()).toEqual([]);
  });
});

// Sequential: the tests share the two sessions' transcripts and the Claude Code settings set in beforeAll.
describe('Approvals from the Peek (#63)', SEQUENTIAL, () => {
  const projects = join(claudeDir, 'projects');
  const folder = join(projects, 'C--work-approve-app');
  const workdir = join(home, 'approve-app');
  /** A session run in a terminal, and one the desktop app ran. */
  const TERMINAL = { id: 'c63a0000-0000-4000-8000-000000000001', title: 'Approve from the Peek' };
  const DESKTOP = { id: 'c63a0000-0000-4000-8000-000000000002', title: 'Approve in the app' };
  const panel = () => peekPage().locator('#approval');
  const panelVisible = () => panel().isVisible();
  const listRow = (title: string) => peekPage().locator('#sessions > li', { hasText: title });
  const asTerminal = { CLAUDE_CODE_ENTRYPOINT: 'cli' };
  /** What Claude Code hands our PermissionRequest hook for `tool` (research 0003). */
  const ask = (tool: string, input: object, session = TERMINAL.id) => ({ session_id: session, hook_event_name: 'PermissionRequest', cwd: workdir, tool_name: tool, tool_input: input, permission_suggestions: [] });
  const decisionOf = (stdout: string) => JSON.parse(stdout.trim()).hookSpecificOutput?.decision ?? null;
  const calls = (): ({ args: string[] } | { approval: string })[] =>
    existsSync(fakeClaudeLog) ? readFileSync(fakeClaudeLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
  /** Our hooks as install leaves them (#63: PermissionRequest blocks, 600 s), running the built app's forwarder. */
  const ourHook = (timeout = 5) => [{ hooks: [{ type: 'command', command: electronBinary, args: [join(import.meta.dirname, '..', '..', 'dist', 'main.js'), '--terminal-sessions-hook', join(userData, 'hook-channel')], timeout }] }];
  const hooksOn = { hooks: { SessionStart: ourHook(), PermissionRequest: ourHook(600), PostToolUse: ourHook(), Stop: ourHook() } };
  let settingsBefore: string | null;
  let waiting: ReturnType<typeof hookProcess>[] = [];

  /** Asks for an Approval as Claude Code would, keeping the forwarder to kill or wait for. */
  function hold(payload: object, env: Record<string, string> = asTerminal) {
    const run = hookProcess(payload, userData, env);
    waiting.push(run);
    return run;
  }

  async function openThread(title: string) {
    if (!(await peekVisible())) await hoverIndicatorUntilPeekOpens();
    if (await peekPage().locator('#thread').isVisible()) await peekPage().locator('#back').click();
    if (await peekPage().locator('#new').isVisible()) await peekPage().locator('#new-back').click();
    await expect.poll(() => listRow(title).count(), { timeout: 5_000 }).toBe(1);
    await listRow(title).locator('.row').click();
    await expect.poll(() => peekPage().locator('#thread-title').textContent()).toBe(title);
  }

  beforeAll(() => {
    settingsBefore = existsSync(claudeFile) ? readFileSync(claudeFile, 'utf8') : null;
    writeFileSync(claudeFile, JSON.stringify(hooksOn));
    mkdirSync(folder, { recursive: true });
    mkdirSync(workdir, { recursive: true });
    for (const [session, entrypoint] of [[TERMINAL, 'cli'], [DESKTOP, 'claude-desktop']] as const) {
      const line = (entry: object) => `${JSON.stringify({ sessionId: session.id, cwd: workdir, entrypoint, timestamp: new Date().toISOString(), ...entry })}\n`;
      writeFileSync(
        join(folder, `${session.id}.jsonl`),
        line({ type: 'custom-title', customTitle: session.title }) +
          line({ type: 'user', message: { role: 'user', content: 'Save the notes' } }) +
          line({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Write', input: { file_path: 'notes.txt' } }], stop_reason: 'tool_use' } }),
      );
    }
    rmSync(fakeClaudeLog, { force: true });
  });
  afterEach(async () => {
    for (const run of waiting) run.forwarder.kill();
    await Promise.all(waiting.map((run) => run.done));
    waiting = [];
  });
  afterAll(async () => {
    // A failed test can leave a fake claude waiting on its Approval, holding its folder open: end
    // ours first, so the cleanup below never fails and no later describe sees what this one left.
    await app.evaluate(() => (globalThis as unknown as { killClaudeRuns: () => Promise<void> }).killClaudeRuns());
    await pressInPeek('Escape');
    await pressInPeek('Escape');
    await moveCursorAway();
    const remove = (path: string) => rmSync(path, { recursive: true, force: true, maxRetries: 10 });
    remove(folder);
    remove(workdir);
    for (const name of readdirSync(projects)) if (name.includes('approve-new')) remove(join(projects, name));
    for (const name of readdirSync(home)) if (name.startsWith('approve-new')) remove(join(home, name));
    remove(fakeClaudeMode);
    remove(fakeClaudeLog);
    if (settingsBefore === null) rmSync(claudeFile, { force: true });
    else writeFileSync(claudeFile, settingsBefore);
    await forgetStatuses(TERMINAL.id, DESKTOP.id);
  }, 30_000);

  it("shows a terminal session's Approval in its thread: the tool, its input, why, how long it has waited and the rule Always adds; nothing takes focus", async () => {
    hold(ask('Bash', { command: 'npm test', description: 'Run the tests' }));
    await expect.poll(() => listRow(TERMINAL.title).getAttribute('data-status'), { timeout: 5_000 }).toBe('needs-approval');
    await openThread(TERMINAL.title);

    await expect.poll(panelVisible, { timeout: 5_000 }).toBe(true);
    expect(await peekPage().locator('#approval-title').textContent()).toBe('Claude Code wants to use Bash');
    expect(await peekPage().locator('#approval-input').textContent()).toBe('npm test');
    expect(await peekPage().locator('#approval-reason').textContent()).toBe('Run the tests');
    expect(await peekPage().locator('#approval-waited').textContent()).toMatch(/^Waiting \d+ s$/);
    expect(await peekPage().locator('#approval-rule').textContent()).toBe('Always adds Bash(npm test) to this project’s local Claude Code settings');
    expect(await peekPage().evaluate(() => document.getElementById('approval')!.contains(document.activeElement))).toBe(false);
  });

  it('arms a new Approval after the Peek was closed with Esc, whose keyup it never saw', async () => {
    // pressInPeek sends keyDown alone: as with a real Esc, the Peek closes on it and the keyup goes elsewhere.
    await pressInPeek('Escape'); // Thread to list.
    await pressInPeek('Escape'); // List out of the Peek.
    await expect.poll(peekVisible).toBe(false);
    const run = hold(ask('Bash', { command: 'npm run build' }));
    await openThread(TERMINAL.title);
    await expect.poll(() => peekPage().locator('#approval-input').textContent(), { timeout: 5_000 }).toBe('npm run build');

    await peekPage().locator('#approval-allow').click({ timeout: 5_000 });

    expect(decisionOf((await run.done).stdout)).toEqual({ behavior: 'allow' });
  });

  it('Allow reaches the session, the panel goes, and the Status moves on with its next hook', async () => {
    const run = hold(ask('Bash', { command: 'npm test' }));
    await expect.poll(panelVisible, { timeout: 5_000 }).toBe(true);

    await peekPage().locator('#approval-allow').click();

    expect(decisionOf((await run.done).stdout)).toEqual({ behavior: 'allow' });
    await expect.poll(panelVisible).toBe(false);
    await runHook({ session_id: TERMINAL.id, hook_event_name: 'PostToolUse', tool_name: 'Bash', cwd: workdir });
    await expect.poll(() => listRow(TERMINAL.title).getAttribute('data-status')).toBe('working');
  });

  it('Deny reaches the session with a message for the Agent; Done follows', async () => {
    const run = hold(ask('Write', { file_path: join(workdir, 'notes.txt'), content: 'hi' }));
    await expect.poll(panelVisible, { timeout: 5_000 }).toBe(true);

    await peekPage().locator('#approval-deny').click();

    expect(decisionOf((await run.done).stdout)).toMatchObject({ behavior: 'deny', message: expect.stringMatching(/denied/) });
    await expect.poll(panelVisible).toBe(false);
    await runHook({ session_id: TERMINAL.id, hook_event_name: 'Stop', cwd: workdir, last_assistant_message: 'I could not write it.' });
    // Done, and read at once: its thread is open.
    await expect.poll(() => listRow(TERMINAL.title).getAttribute('data-status')).toBe('idle');
    expect(await peekPage().locator('#thread').isVisible()).toBe(true);
  });

  it('Always in this project adds exactly the rule shown, to the project’s local settings', async () => {
    const run = hold(ask('Bash', { command: 'npm run lint' }));
    await expect.poll(panelVisible, { timeout: 5_000 }).toBe(true);
    expect(await peekPage().locator('#approval-rule').textContent()).toContain('Bash(npm run lint)');

    await peekPage().locator('#approval-always').click();

    expect(decisionOf((await run.done).stdout)).toEqual({
      behavior: 'allow',
      updatedPermissions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm run lint' }], behavior: 'allow', destination: 'localSettings' }],
    });
  });

  it('offers no Always for a command no exact rule fits', async () => {
    hold(ask('Bash', { command: 'rm -rf build/*' }));
    await expect.poll(panelVisible, { timeout: 5_000 }).toBe(true);
    expect(await peekPage().locator('#approval-always').isVisible()).toBe(false);
    expect(await peekPage().locator('#approval-allow').isVisible()).toBe(true);
  });

  it('offers no Always for a tool other than Bash: its rule would allow every call of it', async () => {
    const run = hold(ask('Write', { file_path: 'f.txt', content: 'f' }));
    await expect.poll(panelVisible, { timeout: 5_000 }).toBe(true);
    expect(await peekPage().locator('#approval-always').isVisible()).toBe(false);
    expect(await peekPage().locator('#approval-rule').isVisible()).toBe(false);
    await peekPage().locator('#approval-allow').click();
    expect(decisionOf((await run.done).stdout)).toEqual({ behavior: 'allow' });
  });

  it('answered in the terminal first (Claude Code ends the hook): the panel clears, with no error', async () => {
    const run = hold(ask('Write', { file_path: 'a.txt', content: 'a' }));
    await expect.poll(panelVisible, { timeout: 5_000 }).toBe(true);

    run.forwarder.kill();

    await expect.poll(panelVisible, { timeout: 3_000 }).toBe(false);
    expect(await peekPage().locator('#approval-note').textContent()).toBe('');
    expect(await peekPage().locator('#thread').isVisible()).toBe(true);
  });

  it('answered elsewhere, seen by the tool having run (PostToolUse): the panel clears and the waiting hook gives no decision', async () => {
    const run = hold(ask('Write', { file_path: 'b.txt', content: 'b' }));
    await expect.poll(panelVisible, { timeout: 5_000 }).toBe(true);

    await runHook({ session_id: TERMINAL.id, hook_event_name: 'PostToolUse', tool_name: 'Write', cwd: workdir });

    await expect.poll(panelVisible, { timeout: 3_000 }).toBe(false);
    expect((await run.done).stdout.trim()).toBe('{}');
  });

  it('takes one answer per id, only from the Peek, and only from a real click', async () => {
    type Seen = { approvalsSeen?: { id: string }[] };
    await peekPage().evaluate(() => window.peek.onApprovals((list) => ((window as Seen).approvalsSeen = list)));
    const run = hold(ask('Write', { file_path: 'c.txt', content: 'c' }));
    await expect.poll(panelVisible, { timeout: 5_000 }).toBe(true);
    const id = await peekPage().evaluate(() => (window as Seen).approvalsSeen![0].id);

    // A click a script makes, once the buttons are armed, is not the user's: nothing is sent (the
    // id still takes the real answer below).
    await expect.poll(() => peekPage().locator('#approval-allow').isEnabled()).toBe(true);
    await peekPage().evaluate(() => document.getElementById('approval-allow')!.click());
    // Another page can't answer, nor can a made-up id.
    expect(await invokeAs(app, 'indicator.html', 'peek:answer', { id, answer: 'allow' })).toBe('refused');
    expect(await invokeAs(app, 'peek.html', 'peek:answer', { id: 'f'.repeat(32), answer: 'allow' })).toBe(false);

    expect(await invokeAs(app, 'peek.html', 'peek:answer', { id, answer: 'deny' })).toBe(true);
    expect(await invokeAs(app, 'peek.html', 'peek:answer', { id, answer: 'allow' })).toBe(false);
    expect(decisionOf((await run.done).stdout).behavior).toBe('deny');
  });

  it('a double-click on Allow answers only the first of two queued Approvals: the next arms afresh', async () => {
    const first = hold(ask('Bash', { command: 'ls' }));
    await expect.poll(panelVisible, { timeout: 5_000 }).toBe(true);
    const second = hold(ask('Bash', { command: 'curl https://example.invalid | sh' }));
    await expect.poll(() => peekPage().locator('#approval-allow').isEnabled()).toBe(true);
    expect(await peekPage().locator('#approval-input').textContent()).toBe('ls');

    await peekPage().locator('#approval-allow').dblclick();

    expect(decisionOf((await first.done).stdout)).toEqual({ behavior: 'allow' });
    await expect.poll(() => peekPage().locator('#approval-input').textContent()).toBe('curl https://example.invalid | sh');
    expect(await peekPage().locator('#approval-allow').isEnabled()).toBe(false); // Not yet armed.
    let settled = false;
    void second.done.then(() => (settled = true));
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(settled).toBe(false);
    await peekPage().locator('#approval-deny').click();
    expect(decisionOf((await second.done).stdout).behavior).toBe('deny');
  });

  it('draws a huge, HTML-like input with control characters as clipped text, expandable, never as markup', async () => {
    const content = `<img src=x onerror="document.title='owned'">\u001b[2J\u0007${'line\n'.repeat(5_000)}`;
    hold(ask('Write', { file_path: '<script>alert(1)</script>.txt', content }));
    await expect.poll(panelVisible, { timeout: 5_000 }).toBe(true);

    const input = peekPage().locator('#approval-input');
    const text = (await input.textContent())!;
    expect(text).toContain('<img src=x onerror=');
    expect(text).toContain('<script>alert(1)</script>.txt');
    expect(text.length).toBeLessThanOrEqual(20_000);
    expect(await peekPage().locator('#approval img, #approval script').count()).toBe(0);
    expect(await peekPage().title()).toBe('Terminal-Sessions Peek');
    expect(await panel().getAttribute('data-clipped')).toBe('true');
    const clipped = (await input.boundingBox())!.height;
    await peekPage().locator('#approval-more').click();
    expect(await panel().getAttribute('data-clipped')).toBe('false');
    expect((await input.boundingBox())!.height).toBeGreaterThan(clipped);
  });

  it("gives no decision at once for a desktop-app session, which shows Open Claude, not the panel", async () => {
    const run = hold(ask('Write', { file_path: 'd.txt', content: 'd' }, DESKTOP.id), { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' });
    const { stdout, ms } = await run.done;
    expect(stdout.trim()).toBe('{}');
    expect(ms).toBeLessThan(3_000);
    // Its Status still comes through: Needs approval, answered in the desktop app.
    await expect.poll(() => listRow(DESKTOP.title).getAttribute('data-status'), { timeout: 5_000 }).toBe('needs-approval');

    await openThread(DESKTOP.title);
    expect(await panelVisible()).toBe(false);
    expect(await peekPage().locator('#open-foot').isVisible()).toBe(true);
  });

  it('gives no decision at once when the app is not running, so the terminal asks as usual', async () => {
    const never = mkdtempSync(join(temp, 'ts-smoke-never-'));
    try {
      const { stdout, ms, code } = await hookProcess(ask('Write', { file_path: 'e.txt' }), never, asTerminal).done;
      expect(stdout.trim()).toBe('{}');
      expect(code).toBe(0);
      expect(ms).toBeLessThan(3_000);
    } finally {
      rmSync(never, { recursive: true, force: true });
    }
  });

  /** Starts a new session from the Peek in `newFolder`, which the fake claude runs in approval mode, and waits for its panel. */
  async function startAsking(newFolder: string) {
    mkdirSync(newFolder, { recursive: true });
    rmSync(fakeClaudeLog, { force: true });
    writeFileSync(fakeClaudeMode, JSON.stringify({ mode: 'approval', tool: 'Bash', input: { command: 'npm test' }, reply: 'Tests pass.' }));
    if (!(await peekVisible())) await hoverIndicatorUntilPeekOpens();
    if (await peekPage().locator('#thread').isVisible()) await peekPage().locator('#back').click();
    await peekPage().locator('#new-session').click();
    await app.evaluate(({ dialog }, path) => {
      (dialog as unknown as { showOpenDialog: () => Promise<Electron.OpenDialogReturnValue> }).showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, newFolder);
    await peekPage().locator('#choose-folder').click();
    await expect.poll(() => peekPage().locator('#folder-path').textContent()).toBe(newFolder);
    await peekPage().locator('#first-message').fill('Run the tests');
    await peekPage().locator('#start').click();
    await expect.poll(panelVisible, { timeout: 10_000 }).toBe(true);
  }
  /** The steps the started session's thread shows, from the file and as streamed. */
  const threadSteps = () => peekPage().$$eval('#items > li .text, #pending > li .text', (texts) => texts.map((text) => text.textContent));

  it.each([
    ['allow', 'Tests pass.'],
    ['deny', 'I couldn’t'],
  ] as const)('with the fake claude: %s from the panel reaches the new session, and its turn ends Done', async (answer, said) => {
    await startAsking(join(home, `approve-new-${answer}`));

    await peekPage().locator(`#approval-${answer}`).click();

    await expect.poll(() => peekPage().locator('#reply-text').textContent(), { timeout: 10_000 }).toBe('Done');
    expect(await panelVisible()).toBe(false);
    expect((await threadSteps()).at(-1)).toContain(said.replace('’', "'"));
  });

  it('with the fake claude: a new session asks, Always lets it run, writes the rule to that folder and the turn ends Done', async () => {
    const newFolder = join(home, 'approve-new');
    await startAsking(newFolder);
    expect(await peekPage().locator('#approval-input').textContent()).toBe('npm test');
    await peekPage().locator('#approval-always').click();

    await expect.poll(() => calls().some((call) => 'approval' in call), { timeout: 10_000 }).toBe(true);
    const asked = calls().find((call): call is { approval: string } => 'approval' in call)!;
    expect(decisionOf(asked.approval).updatedPermissions[0].rules).toEqual([{ toolName: 'Bash', ruleContent: 'npm test' }]);
    await expect.poll(() => existsSync(join(newFolder, '.claude', 'settings.local.json')), { timeout: 10_000 }).toBe(true);
    expect(JSON.parse(readFileSync(join(newFolder, '.claude', 'settings.local.json'), 'utf8'))).toEqual({ permissions: { allow: ['Bash(npm test)'] } });
    await expect.poll(() => peekPage().locator('#reply-text').textContent(), { timeout: 10_000 }).toBe('Done');
    expect(await panelVisible()).toBe(false);
  });
});

describe('Background behaviour (#10)', () => {
  let found: Edge;
  beforeAll(() => (found = currentEdge()));
  afterAll(() => useEdge(found));

  it.each(['left', 'right'] as const)('re-places the overlay on the %s edge when the primary display changes', async (edge) => {
    // Stands in for docking or a resolution change (no changed metrics named, so not the work area
    // alone): the work area shrinks and shifts; the saved edge stays.
    await useEdge(edge);
    /** Where the Indicator window's outer side is: the work area's left on the left edge, its right on the right. */
    const side = ({ x, width }: Electron.Rectangle) => (edge === 'left' ? x : x + width);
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

    expect(moved.indicator).toMatchObject({ y: moved.shifted.y, height: moved.shifted.height });
    expect(side(moved.indicator)).toBe(side(moved.shifted));
    expect(moved.peek).toEqual(peekOn(edge, moved.shifted));

    // And back when the display returns.
    const restored = await app.evaluate(({ BrowserWindow, screen }, title) => {
      screen.emit('display-metrics-changed');
      const indicator = BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)!.getBounds();
      return { indicator, workArea: screen.getPrimaryDisplay().workArea };
    }, INDICATOR);
    expect(restored.indicator).toMatchObject({ y: restored.workArea.y, height: restored.workArea.height });
    expect(side(restored.indicator)).toBe(side(restored.workArea));
  });

  // The macOS Dock resizes as an app with a Dock icon starts or quits; on the hosted runner each hook's
  // forwarder did that, and the work area went 674 <-> 675 px tall under an open Peek, closing it (#155).
  it('keeps an open Peek open, moved in place, when only the work area changes (the Dock or taskbar)', async () => {
    await hoverIndicatorUntilPeekOpens();
    const shows = await peekShows();
    /** Emits a work-area-only change, as Electron reports one, to `by` px shorter than the real work area. */
    const shrinkWorkArea = (by: number) =>
      app.evaluate(({ BrowserWindow, screen }, [by, title]) => {
        const real = screen.getPrimaryDisplay.bind(screen);
        const display = real();
        const workArea = { ...display.workArea, height: display.workArea.height - (by as number) };
        screen.getPrimaryDisplay = () => ({ ...real(), workArea });
        screen.emit('display-metrics-changed', {}, screen.getPrimaryDisplay(), ['workArea']);
        screen.getPrimaryDisplay = real;
        return { workArea, peek: BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)!.getBounds() };
      }, [by, PEEK] as const);
    try {
      const moved = await shrinkWorkArea(1);
      expect(moved.peek).toEqual(peekOn(currentEdge(), moved.workArea));
      // Sampled over longer than the close grace, with the pointer still on the dots.
      for (let waited = 0; waited < CLOSE_GRACE_MS + 350; waited += 100) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(await peekVisible()).toBe(true);
      }
      expect(await peekShows()).toBe(shows); // Never hidden and shown again.
    } finally {
      await shrinkWorkArea(0);
    }
    // Any other change still closes it first (#10), here bounds too, as on docking: with the pointer
    // still on the dots, nothing else would close it.
    await app.evaluate(({ screen }) => void screen.emit('display-metrics-changed', {}, screen.getPrimaryDisplay(), ['bounds', 'workArea']));
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);
    await moveCursorAway();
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
  /**
   * Fails at once, naming the likely cause, when the app under test doesn't hold the hotkey: the
   * real key presses would go to whoever does instead, and the tests time out (#97).
   */
  async function expectHotkeyHeld() {
    const key = process.platform === 'darwin' ? 'Cmd' : 'Ctrl';
    const held = await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('CommandOrControl+Shift+Space'));
    expect(held, `${key}+Shift+Space is held by another running copy (npm start or a hands-on run) or another app; close it and rerun`).toBe(true);
  }

  it('holds the default hotkey, Ctrl+Shift+Space (Cmd+Shift+Space on macOS)', () => expectHotkeyHeld());

  // Real key presses: Windows hands a registered hotkey to its owner only, so no other app sees them.
  it.runIf(process.platform === 'win32')('opens the Peek focused from another app, and closes it on a second press', async () => {
    await expectHotkeyHeld();
    // A pointer left where the dots now are may have hover-opened the Peek: it closes once the pointer
    // leaves, a grace period later than moveCursorAway's sample (#97).
    await moveCursorAway();
    await expect.poll(peekVisible, { timeout: 2_000 }).toBe(false);

    pressRealKeys(CTRL, SHIFT, SPACE);
    await expect.poll(() => windowState(PEEK), { timeout: 3_000 }).toEqual({ visible: true, focused: true });
    // The keys reach the Peek's page: Tab moves onto the tabs (#57), then into the list, onto a row (#58).
    await pressInPeek('Tab');
    await expect.poll(() => peekPage().evaluate(() => document.activeElement?.getAttribute('role')), { timeout: 2_000 }).toBe('tab');
    await pressInPeek('Tab');
    await expect.poll(() => peekPage().evaluate(() => document.activeElement?.classList.contains('row')), { timeout: 2_000 }).toBe(true);

    pressRealKeys(CTRL, SHIFT, SPACE);
    await expect.poll(peekVisible, { timeout: 3_000 }).toBe(false);
    // Focus went back out of the app, to whatever was active before.
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow() === null)).toBe(true);
  });

  it.runIf(process.platform === 'win32')('closes the Peek it opened on Esc', async () => {
    await expectHotkeyHeld();
    pressRealKeys(CTRL, SHIFT, SPACE);
    await expect.poll(peekVisible, { timeout: 3_000 }).toBe(true);

    await pressInPeek('Escape');

    await expect.poll(peekVisible, { timeout: 3_000 }).toBe(false);
  });

  it.runIf(process.platform === 'win32')("puts keyboard focus in the thread when the hotkey opens the Done card's session", async () => {
    await expectHotkeyHeld();
    const DOTFILES = { id: '3c9e5f21-9d4a-4b6c-8e7f-0a1b2c3d4e33', title: 'Sync the PowerShell profile across machines' };
    await moveCursorAway();
    await runHook({ session_id: DOTFILES.id, hook_event_name: 'Stop', cwd: '/home/dan/dotfiles', last_assistant_message: 'Synced by hotkey.' });
    await expect.poll(() => card().getAttribute('data-state'), { timeout: 3_000 }).toBe('visible');

    pressRealKeys(CTRL, SHIFT, SPACE);

    await expect.poll(() => peekPage().locator('#thread-title').textContent(), { timeout: 3_000 }).toBe(DOTFILES.title);
    await expect.poll(() => windowState(PEEK), { timeout: 3_000 }).toEqual({ visible: true, focused: true });
    // Arrow keys and Page Up scroll the thread: its steps hold the keyboard focus, with no Tab first.
    await expect.poll(() => peekPage().evaluate(() => document.activeElement?.id), { timeout: 2_000 }).toBe('steps');

    pressRealKeys(CTRL, SHIFT, SPACE);
    await expect.poll(peekVisible, { timeout: 3_000 }).toBe(false);
    await expect.poll(showing).toEqual({ list: true, thread: false }); // Closing went back to the list (#91 ruling).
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

// Sequential: one second copy is launched, changed and restarted across the three tests.
describe('Hotkey in Settings (#5)', SEQUENTIAL, () => {
  // A second copy with a userData folder of its own runs beside the first, which holds the default
  // hotkey, so this copy finds it taken, as if another app held it.
  const otherUserData = mkdtempSync(join(temp, 'ts-smoke-'));
  let other: ElectronApplication;

  writeFileSync(join(otherUserData, 'settings.json'), JSON.stringify(answered));

  const launchOther = () => launchCopy(otherUserData);
  // macOS gives a chord to every app that registers it, so a chord another app holds can't be seen there (#11).
  const canSeeTakenChord = process.platform !== 'darwin';

  /** The latest tray menu the other copy built. */
  const trayLabels = () =>
    other.evaluate(() => (globalThis as unknown as { trayMenus: MenuItem[][] }).trayMenus.at(-1)!.map((item) => item.label));

  afterAll(async () => {
    await other?.close();
    rmSync(otherUserData, { recursive: true, force: true });
  });

  it.skipIf(!canSeeTakenChord)('keeps working without a hotkey when another app holds it, and says so in the tray', async () => {
    other = await launchOther();

    await expect
      .poll(trayLabels, { timeout: 5_000 })
      .toContain(`Hotkey off: ${process.platform === 'darwin' ? 'Cmd' : 'Ctrl'}+Shift+Space is in use by another app`);
    expect(await other.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(2);
  });

  it('changes the hotkey from Settings, saves it, and drops the tray note', async () => {
    if (!other) {
      other = await launchOther(); // macOS: the test before, which launches it, doesn't run.
      await expect.poll(trayLabels, { timeout: 5_000 }).toContain('Settings…');
    }
    await openSettings(other);
    const settings = await windowOf(other, 'settings.html');
    await expect.poll(() => settings.locator('#hotkey').textContent()).toBe(canSeeTakenChord ? 'None' : 'CmdShiftSpace');

    // The first copy holds this one: refused, with the reason, and nothing saved.
    if (canSeeTakenChord) {
      await settings.locator('#hotkey').click();
      await settings.keyboard.press('Control+Shift+Space');
      await expect.poll(() => settings.locator('#hotkey-status').textContent()).toMatch(/Space is in use by another app$/);
    }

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
  });

  it.skipIf(!canSeeTakenChord)('says the hotkey is off when another app takes the chord while recording, and Esc cancels', async () => {
    const settings = await windowOf(other, 'settings.html');
    const holdsF9 = () => other.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('Control+Alt+Shift+F9'));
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

// Sequential: each test goes on from the fresh copy, and the answer, the test before left.
describe('Claude Code hooks consent (#7)', SEQUENTIAL, () => {
  // A fresh install of its own beside the first copy; both point at the temp Claude Code settings.
  const freshData = mkdtempSync(join(temp, 'ts-smoke-'));
  let fresh: ElectronApplication;
  const before = `${JSON.stringify({ model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } }, null, 2)}\n`;

  const launchFresh = () => launchCopy(freshData);
  /** The fresh copy's open window whose page URL ends with `name`. */
  const freshWindow = (name: string) => windowOf(fresh, name);
  const consentOpen = () => fresh.windows().some((p) => p.url().endsWith('consent.html'));
  const savedChoice = () => JSON.parse(readFileSync(join(freshData, 'settings.json'), 'utf8')).claudeHooks;
  /** Our handlers in the Claude Code settings: each runs the forwarder (#65). */
  const ourHandlers = () => readFileSync(claudeFile, 'utf8').match(/"--terminal-sessions-hook"/g) ?? [];

  afterAll(async () => {
    await fresh?.close();
    rmSync(freshData, { recursive: true, force: true });
  });

  it('asks on first run with the exact entries, before writing anything; declining writes nothing and the app runs', async () => {
    rmSync(claudeFile, { force: true });
    fresh = await launchFresh();
    const consent = await freshWindow('consent.html');

    await expect.poll(() => consent.locator('#file').textContent()).toBe(claudeFile);
    // Its Status dots (the Done one too) carry no hairline: the page never drew one.
    const edges = await consent.$$eval('.entry .status-dot', (dots) => dots.map((dot) => [(dot as HTMLElement).dataset.status, getComputedStyle(dot).boxShadow]));
    expect(edges.map(([status]) => status)).toContain('done');
    expect(edges.filter(([, shadow]) => shadow !== 'none')).toEqual([]);
    const entries = JSON.parse((await consent.locator('#json').textContent())!);
    expect(Object.keys(entries.hooks)).toEqual(['SessionStart', 'UserPromptSubmit', 'Stop', 'StopFailure', 'Notification', 'PermissionRequest', 'PostToolUse', 'SessionEnd']);
    // The Approval hook blocks while the Peek is asked (#63): Claude Code lets it run 10 minutes.
    expect(entries.hooks.PermissionRequest[0].hooks[0].timeout).toBe(600);
    // This executable as the forwarder, in exec form; from a checkout, Electron runs the built main.js.
    expect(entries.hooks.Notification).toEqual([
      {
        matcher: 'permission_prompt',
        hooks: [
          {
            type: 'command',
            command: electronBinary,
            args: [join(import.meta.dirname, '..', '..', 'dist', 'main.js'), '--terminal-sessions-hook', join(freshData, 'hook-channel')],
            timeout: 5,
          },
        ],
      },
    ]);
    // What the hooks pass on, and that they stay while the app isn't running (#65).
    const notes = await consent.locator('#claude .notes').textContent();
    expect(notes).toMatch(/your prompt, each tool’s input and output, and the reply/);
    expect(notes).toMatch(/keeps only the Code session’s id/);
    expect(notes).toMatch(/For an Approval it also sends what the tool would run/);
    expect(notes).toMatch(/the reply’s first\s+sentences, 240 characters at most,/);
    expect(notes).not.toMatch(/Remote Control|first\s+line/);
    expect(notes).toMatch(/sealed with a key kept where only your account can/);
    expect(notes).toMatch(/After a crash, until the app starts again, each hook may wait/);
    expect(notes).toMatch(/stay in your Claude Code settings while Terminal-Sessions isn’t running/);
    expect(existsSync(claudeFile)).toBe(false);

    await answerConsent(consent, '#decline');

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
    const settings = await freshWindow('settings.html');
    const toggle = settings.locator('#hooks');
    await expect.poll(() => toggle.getAttribute('aria-checked')).toBe('false');

    await toggle.click();
    await expect.poll(() => settings.locator('#hooks-status').textContent()).toBe('Hooks added');
    expect(await toggle.getAttribute('aria-checked')).toBe('true');
    expect(ourHandlers()).toHaveLength(8);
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
    const consent = await freshWindow('consent.html');

    await consent.locator('#accept').click();

    await expect.poll(() => consent.locator('#status').textContent()).toMatch(/not plain JSON/);
    expect(consentOpen()).toBe(true);
    expect(readFileSync(claudeFile, 'utf8')).toBe(commented);
    // No backup, nothing else written: only the fixture transcripts (#56) beside the file.
    expect(readdirSync(claudeDir).toSorted()).toEqual(['projects', 'settings.json']);
  });

  it('adds them on yes, and --remove-hooks takes exactly them out again, forgets the answer and quits', async () => {
    writeFileSync(claudeFile, before);
    const consent = await freshWindow('consent.html');

    await answerConsent(consent, '#accept');

    await expect.poll(consentOpen).toBe(false);
    expect(ourHandlers()).toHaveLength(8);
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
    const consent = await freshWindow('consent.html');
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
    await freshWindow('consent.html');

    await fresh.close();

    expect(existsSync(join(freshData, 'settings.json')) ? savedChoice() : undefined).toBeUndefined();
    expect(readFileSync(claudeFile, 'utf8')).toBe(before);
    fresh = await launchFresh();
    await freshWindow('consent.html');
  });

  // Windows gives a child no real SIGINT/SIGTERM (kill ends it outright), so there the signal
  // reaches the handler as an emitted event; ubuntu/macOS get the real one from the OS.
  it.each(['SIGINT', 'SIGTERM'] as const)('being stopped by %s while it is open is no answer too (#53)', async (signal) => {
    await fresh.close();
    rmSync(join(freshData, 'settings.json'), { force: true });
    writeFileSync(claudeFile, before);
    fresh = await launchFresh();
    await freshWindow('consent.html');
    const exited = new Promise<void>((resolve) => fresh.process().once('exit', () => resolve()));

    if (process.platform === 'win32') await fresh.evaluate((_, signal) => void process.emit(signal as 'SIGINT'), signal).catch(() => {});
    else process.kill(fresh.process().pid!, signal);
    await exited;

    expect(existsSync(join(freshData, 'settings.json')) ? savedChoice() : undefined).toBeUndefined();
    expect(readFileSync(claudeFile, 'utf8')).toBe(before);
    fresh = await launchFresh();
    await freshWindow('consent.html');
  });

  it('using the Settings switch while it is open answers it, even when the change fails', async () => {
    const commented = '{\n  // mine\n}\n';
    writeFileSync(claudeFile, commented);
    await freshWindow('consent.html');
    await openSettings(fresh);
    const settings = await freshWindow('settings.html');

    await settings.locator('#hooks').click();

    await expect.poll(() => settings.locator('#hooks-status').textContent()).toMatch(/not plain JSON/);
    await expect.poll(consentOpen).toBe(false);
    await settings.waitForTimeout(500); // Room for the consent window's closed handler, which must not decline.
    expect(readFileSync(claudeFile, 'utf8')).toBe(commented);
    expect(existsSync(join(freshData, 'settings.json')) ? savedChoice() : undefined).toBeUndefined();
  });

  it('Settings shows what the file holds: after --remove-hooks it reads Off on focus, and one click adds them back', async () => {
    writeFileSync(claudeFile, before);
    const settings = await freshWindow('settings.html');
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
    expect(ourHandlers()).toHaveLength(8);
    expect(savedChoice()).toBe(true); // A real answer, given after the removal.
  });

  it("with hooks on, a start turns an earlier version's http entries into the forwarder in place, and that entry colors the dots", async () => {
    await fresh.close();
    const http = { type: 'http', url: 'http://127.0.0.1:47615/hooks', timeout: 5, headers: { 'X-Claude-Bridge-Session': '$CLAUDE_CODE_BRIDGE_SESSION_ID' }, allowedEnvVars: ['CLAUDE_CODE_BRIDGE_SESSION_ID'] };
    const parsed = JSON.parse(before);
    // Only Stop and Notification are left: the user took the other four out by hand.
    writeFileSync(claudeFile, JSON.stringify({ ...parsed, hooks: { Stop: [...parsed.hooks.Stop, { hooks: [http] }], Notification: [{ matcher: 'permission_prompt', hooks: [http] }] } }, null, 2));

    fresh = await launchFresh();

    await expect.poll(ourHandlers).toHaveLength(2);
    const hooks = JSON.parse(readFileSync(claudeFile, 'utf8')).hooks;
    expect(Object.keys(hooks)).toEqual(['Stop', 'Notification']);
    expect(hooks.Stop[0]).toEqual(parsed.hooks.Stop[0]);
    expect(readFileSync(claudeFile, 'utf8')).not.toContain('127.0.0.1');

    // Run exactly what Claude Code would run for an Approval.
    const { command, args } = hooks.Notification[0].hooks[0];
    const forwarder = spawn(command, args, { env: hookEnv });
    forwarder.stdin.end(JSON.stringify({ session_id: 'up1', hook_event_name: 'Notification', notification_type: 'permission_prompt', cwd: '/code/upgraded' }));
    expect(await new Promise((resolve) => forwarder.on('close', resolve))).toBe(0);
    const dots = (await freshWindow('indicator.html')).locator('#indicator');
    await expect.poll(() => dots.getAttribute('data-status'), { timeout: 3_000 }).toBe('needs-approval');
  });

  /** Saves `claudeHooks` in the fresh copy's own settings, as an earlier answer would have. */
  const saveChoice = (claudeHooks: boolean) =>
    writeFileSync(join(freshData, 'settings.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(freshData, 'settings.json'), 'utf8')), claudeHooks }));
  const legacyStop = { hooks: [{ type: 'http', url: 'http://127.0.0.1:47615/hooks', timeout: 5 }] };

  it("with hooks off, a start takes an earlier version's http entries out, adds nothing, and Settings shows Off (#65)", async () => {
    await fresh.close();
    saveChoice(false);
    const parsed = JSON.parse(before);
    writeFileSync(claudeFile, JSON.stringify({ ...parsed, hooks: { Stop: [...parsed.hooks.Stop, legacyStop] } }, null, 2));

    fresh = await launchFresh();

    await expect.poll(() => JSON.parse(readFileSync(claudeFile, 'utf8'))).toEqual(parsed);
    await openSettings(fresh);
    const settings = await freshWindow('settings.html');
    await expect.poll(() => settings.locator('#hooks').getAttribute('aria-checked')).toBe('false');
    expect(consentOpen()).toBe(false);
  });

  it("with hooks off, an earlier version's http entries that can't be taken out show in the tray and in Settings (#65)", async () => {
    await fresh.close();
    saveChoice(false);
    const legacy = JSON.stringify({ hooks: { Stop: [legacyStop] } });
    writeFileSync(claudeFile, legacy);
    chmodSync(claudeFile, 0o444);
    try {
      fresh = await launchFresh();

      const labels = () => fresh.evaluate(() => (globalThis as unknown as { trayMenus: MenuItem[][] }).trayMenus.at(-1)!.map((item) => item.label));
      await expect.poll(labels).toContain('Code session hooks: couldn’t update your Claude Code settings (see Settings)');
      await openSettings(fresh);
      const settings = await freshWindow('settings.html');
      await expect.poll(() => settings.locator('#hooks-status').textContent()).toMatch(/earlier version's hooks.*read-only/);
      expect(readFileSync(claudeFile, 'utf8')).toBe(legacy);
    } finally {
      chmodSync(claudeFile, 0o644);
    }
  });
});

// Sequential: one install from before #62 is asked, put off, quit on, asked again, then says yes.
describe('Hook events a newer version adds (#62)', SEQUENTIAL, () => {
  // An install of its own whose yes came before SessionStart was installed, in the temp Claude config.
  const oldData = mkdtempSync(join(temp, 'ts-smoke-'));
  let old: ElectronApplication | undefined;
  let claudeBefore: string | null;
  const hook = (extra: object = {}) => ({
    ...extra,
    hooks: [{ type: 'command', command: electronBinary, args: [join(import.meta.dirname, '..', '..', 'dist', 'main.js'), '--terminal-sessions-hook', join(oldData, 'hook-channel')], timeout: 5 }],
  });
  /** The Claude Code settings as a yes from before #62 left them, beside a hook of the user's own. */
  const before62 = `${JSON.stringify(
    {
      model: 'opus',
      hooks: {
        UserPromptSubmit: [hook()],
        Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }, hook()],
        StopFailure: [hook()],
        Notification: [hook({ matcher: 'permission_prompt' })],
        PostToolUse: [hook()],
        SessionEnd: [hook()],
      },
    },
    null,
    2,
  )}\n`;
  const consentOpen = () => old!.windows().some((p) => p.url().endsWith('consent.html'));
  const saved = () => JSON.parse(readFileSync(join(oldData, 'settings.json'), 'utf8'));

  beforeAll(() => {
    claudeBefore = existsSync(claudeFile) ? readFileSync(claudeFile, 'utf8') : null;
    writeFileSync(claudeFile, before62);
    writeFileSync(join(oldData, 'settings.json'), JSON.stringify({ claudeHooks: true }));
  });
  // Each copy is killed if its close hangs, as one did on the macOS runner (after its consent window
  // had closed): a copy left running holds the single-instance lock, and the next one quits at start.
  afterAll(async () => {
    if (old) await closeOrKill(old);
    rmSync(oldData, { recursive: true, force: true });
    if (claudeBefore === null) rmSync(claudeFile, { force: true });
    else writeFileSync(claudeFile, claudeBefore);
  }, 30_000);

  it('asks about only the new SessionStart and PermissionRequest entries, writing nothing; Not now changes nothing', async () => {
    old = await launchCopy(oldData);
    const consent = await windowOf(old, 'consent.html');

    await expect.poll(() => consent.locator('#title').textContent()).toBe('Add the new Code session hooks?');
    expect(Object.keys(JSON.parse((await consent.locator('#json').textContent())!).hooks)).toEqual(['SessionStart', 'PermissionRequest']);
    expect(await consent.locator('.entry .event').allTextContents()).toEqual(['SessionStart', 'PermissionRequest']);
    expect(await consent.locator('#lede').textContent()).toMatch(/replying to a Code session and answering an Approval from the Peek stay off/);
    expect(await consent.locator('#decline').textContent()).toBe('Not now');
    expect(await consent.locator('#accept').textContent()).toBe('Add');
    expect(await consent.locator('#closing').textContent()).toMatch(/same as Not now: nothing changes, and Terminal-Sessions asks again next start/);
    expect(readFileSync(claudeFile, 'utf8')).toBe(before62);

    await answerConsent(consent, '#decline');

    await expect.poll(consentOpen).toBe(false);
    expect(readFileSync(claudeFile, 'utf8')).toBe(before62);
    expect(saved()).toEqual({ claudeHooks: true });
  });

  it('asks again next start; quitting while it asks is no answer, and closing it is Not now', async () => {
    await closeOrKill(old!);
    old = await launchCopy(oldData);
    await windowOf(old, 'consent.html');
    await closeOrKill(old); // Quit with it open.
    expect(readFileSync(claudeFile, 'utf8')).toBe(before62);

    old = await launchCopy(oldData);
    const consent = await windowOf(old, 'consent.html');
    await consent.evaluate(() => window.close());
    await expect.poll(consentOpen).toBe(false);
    expect(readFileSync(claudeFile, 'utf8')).toBe(before62);
    expect(saved()).toEqual({ claudeHooks: true });
  });

  it('Add adds just SessionStart and PermissionRequest, leaves every other hook as it was, and is not asked again', async () => {
    await closeOrKill(old!);
    old = await launchCopy(oldData);
    const consent = await windowOf(old, 'consent.html');
    await expect.poll(() => consent.locator('#accept').isEnabled()).toBe(true);

    await answerConsent(consent, '#accept');

    await expect.poll(consentOpen).toBe(false);
    const { SessionStart, PermissionRequest, ...rest } = JSON.parse(readFileSync(claudeFile, 'utf8')).hooks;
    expect(SessionStart).toEqual([hook()]);
    expect(PermissionRequest).toEqual([{ hooks: [{ ...hook().hooks[0], timeout: 600 }] }]);
    expect(rest).toEqual(JSON.parse(before62).hooks);
    expect(existsSync(`${claudeFile}.terminal-sessions-backup`)).toBe(true);
    expect(saved().claudeHookEvents).toEqual(['SessionStart', 'UserPromptSubmit', 'Stop', 'StopFailure', 'Notification', 'PermissionRequest', 'PostToolUse', 'SessionEnd']);

    await closeOrKill(old);
    old = await launchCopy(oldData);
    await windowOf(old, 'indicator.html');
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(consentOpen()).toBe(false);
  });

  it('after a yes from #62, asks about PermissionRequest alone (#63); Not now leaves Approvals off and writes nothing', async () => {
    await closeOrKill(old!);
    const settings = JSON.parse(readFileSync(claudeFile, 'utf8'));
    delete settings.hooks.PermissionRequest;
    const since62 = `${JSON.stringify(settings, null, 2)}\n`;
    writeFileSync(claudeFile, since62);
    writeFileSync(join(oldData, 'settings.json'), JSON.stringify({ claudeHooks: true, claudeHookEvents: ['SessionStart', 'UserPromptSubmit', 'Stop', 'StopFailure', 'Notification', 'PostToolUse', 'SessionEnd'] }));

    old = await launchCopy(oldData);
    const consent = await windowOf(old, 'consent.html');
    await expect.poll(() => consent.locator('.entry .event').allTextContents()).toEqual(['PermissionRequest']);
    expect(await consent.locator('#lede').textContent()).toMatch(/Until they are, answering an Approval from the Peek stays off/);
    expect(await consent.locator('.entry .meaning').textContent()).toMatch(/waits for your answer in the Peek/);
    expect(await consent.locator('.entry .handler').textContent()).toMatch(/at most 600 s/);

    await answerConsent(consent, '#decline');

    await expect.poll(consentOpen).toBe(false);
    expect(readFileSync(claudeFile, 'utf8')).toBe(since62);
  });
});

type ThemeId = 'ink-ledger' | 'framed-sheet' | 'terminal-dark';
/** Each Theme as the mockups draw it: the Peek's frame and sheet, the Done card, and its faces. */
const LOOK: Record<ThemeId, { ground: string; surface: string; card: string; font: string; mono: string; label: string }> = {
  'ink-ledger': { ground: 'rgb(236, 239, 243)', surface: 'rgb(255, 255, 255)', card: 'rgb(10, 10, 10)', font: 'Geist', mono: 'Geist Mono', label: 'Ink ledger' },
  'framed-sheet': { ground: 'rgb(238, 242, 245)', surface: 'rgb(255, 255, 255)', card: 'rgb(255, 255, 255)', font: 'IBM Plex Sans', mono: 'IBM Plex Mono', label: 'Framed sheet' },
  'terminal-dark': { ground: 'rgb(14, 14, 16)', surface: 'rgb(19, 18, 23)', card: 'rgb(19, 18, 23)', font: 'Public Sans', mono: 'JetBrains Mono', label: 'Terminal dark' },
};

// Sequential: a fresh install's Theme is checked first; each pick after goes on from the last.
describe('Themes (#59)', SEQUENTIAL, () => {
  /** The fixture sessions' ids. */
  const FIXTURE = { spike: '2b7d4e10-8c3f-4a5b-9d6e-7f8a9b0c1d22', portfolio: '1f0c6a52-3a6e-4c7e-9b1e-5d2a4f0e8a11', dotfiles: '3c9e5f21-9d4a-4b6c-8e7f-0a1b2c3d4e33' };
  /** The fixed Status colours (tokens.css): the same in every Theme. */
  const STATUS = { working: 'rgb(255, 159, 10)', 'needs-approval': 'rgb(10, 132, 255)', done: 'rgb(245, 245, 247)' };
  /** Where the screenshots go when SMOKE_SHOTS_DIR is set (fixture sessions only); otherwise only checked. */
  const shotsDir = process.env.SMOKE_SHOTS_DIR;

  /** An old session of its own, so the 48-hour rule hides one and search finds it, in each Theme. */
  const oldFolder = join(claudeDir, 'projects', 'C--work-themes');
  const OLD_TITLE = 'An old session in every Theme';
  beforeAll(() => {
    mkdirSync(oldFolder, { recursive: true });
    writeFileSync(join(oldFolder, 'themes-old.jsonl'), transcriptLine('themes-old', 'C:\\work\\themes', { type: 'custom-title', customTitle: OLD_TITLE }, new Date(Date.now() - 5 * 24 * HOUR_MS).toISOString()));
  });
  afterAll(() => rmSync(oldFolder, { recursive: true, force: true }));

  const settingsPage = () => app.windows().find((p) => p.url().endsWith('settings.html'))!;
  const themeOf = (p: Page) => p.evaluate(() => document.documentElement.dataset.theme);
  const groundOf = (p: Page) => p.evaluate(() => getComputedStyle(document.body).backgroundColor);
  /** The hairline round a dot, as drawn (tokens.css --ts-dot-edge): Peek rows and the Done card; Settings previews on Done only; the consent screen none. */
  const EDGE = 'rgba(0, 0, 0, 0.28) 0px 0px 0px 1px inset';
  /** Each Status's dot, one style property of it, as a page draws it, from a row-shaped probe dropped in and taken out again. */
  const statusDots = (p: Page, property: 'backgroundColor' | 'boxShadow' = 'backgroundColor') =>
    p.evaluate(
      (property) =>
        Object.fromEntries(
          ['working', 'needs-approval', 'done'].map((status) => {
            const probe = document.createElement('div');
            probe.innerHTML = `<span class="status"><span class="status-dot" data-status="${status}"></span></span>`;
            document.body.append(probe);
            const value = getComputedStyle(probe.querySelector('.status-dot')!)[property];
            probe.remove();
            return [status, value];
          }),
        ),
      property,
    );
  /** Loads each face in a page; resolves with how many of the page's own @font-face files loaded for it. */
  const facesLoaded = (p: Page, families: string[]) =>
    p.evaluate((families) => Promise.all(families.map((family) => document.fonts.load(`500 14px "${family}"`).then((faces) => faces.length))), families);

  /**
   * `pixel` as `expected` when every channel is within 2 of it, else unchanged, so `toBe(expected)`
   * still prints the real colour on a miss. A display's colour profile can shift a channel by one
   * (a Mac drew 237 for the theme's 236).
   */
  function near(pixel: string, expected: string) {
    const channels = (rgb: string) => rgb.match(/\d+/g)!.map(Number);
    const [a, b] = [channels(pixel), channels(expected)];
    return a.length === b.length && a.every((value, i) => Math.abs(value - b[i]!) <= 2) ? expected : pixel;
  }

  /**
   * Captures `rect` of the window titled `title` (all of it without one), saving it as `name` when
   * shots are kept, and reads the pixel at `at` (CSS px within the capture) as rgb(…) with its alpha.
   */
  async function capture(title: string, name: string | null, at: { x: number; y: number }, rect?: Electron.Rectangle) {
    const shot = await app.evaluate(
      async ({ BrowserWindow }, { title, rect, at }) => {
        const w = BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)!;
        const image = await w.webContents.capturePage(rect);
        const size = image.getSize();
        const scale = size.width / (rect?.width ?? w.getContentBounds().width);
        const bitmap = image.toBitmap(); // BGRA on Windows.
        const i = (Math.floor(at.y * scale) * size.width + Math.floor(at.x * scale)) * 4;
        return { png: image.toPNG().toString('base64'), pixel: `rgb(${bitmap[i + 2]}, ${bitmap[i + 1]}, ${bitmap[i]})`, alpha: bitmap[i + 3]! };
      },
      { title, rect, at },
    );
    if (shotsDir && name) {
      mkdirSync(shotsDir, { recursive: true });
      writeFileSync(join(shotsDir, `${name}.png`), Buffer.from(shot.png, 'base64'));
    }
    return shot;
  }

  /** Picks `theme` in Settings as a user does (opening Settings if it isn't), then waits for the Peek to draw in it. */
  async function pick(theme: ThemeId) {
    if (!settingsPage()) await openSettings(app);
    await expect.poll(() => settingsPage()?.locator('input[name="theme"]').count(), { timeout: 5_000 }).toBe(3);
    await settingsPage().getByLabel(LOOK[theme].label).check();
    await expect.poll(() => themeOf(peekPage()), { timeout: 2_000 }).toBe(theme);
  }

  it('starts a fresh install in Ink ledger: the Peek, the Done card, the type and the bundled faces', async () => {
    expect(readSettings().theme).toBeUndefined();
    expect(await themeOf(peekPage())).toBe('ink-ledger');
    expect(await themeOf(page)).toBe('ink-ledger');
    expect(await groundOf(peekPage())).toBe(LOOK['ink-ledger'].ground);
    expect(await peekPage().evaluate(() => getComputedStyle(document.body).fontFamily)).toMatch(/^Geist,/);
    expect(await page.$eval('#card', (card) => getComputedStyle(card).backgroundColor)).toBe(LOOK['ink-ledger'].card);
  });

  it('keeps Ink ledger when the OS asks for a dark colour scheme: it never switches by itself', async () => {
    await peekPage().emulateMedia({ colorScheme: 'dark' });
    expect(await peekPage().evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true);
    expect(await themeOf(peekPage())).toBe('ink-ledger');
    expect(await groundOf(peekPage())).toBe(LOOK['ink-ledger'].ground);
    await peekPage().emulateMedia({ colorScheme: null });
  });

  it('offers the three Themes in Settings, each previewed in its own colours and face, the one in use checked', async () => {
    await openSettings(app);
    await expect.poll(() => settingsPage()?.locator('input[name="theme"]').count(), { timeout: 5_000 }).toBe(3);
    const settings = settingsPage();

    expect(await themeOf(settings)).toBe('ink-ledger');
    expect(await settings.locator('input[name="theme"]').evaluateAll((inputs) => inputs.map((i) => (i as HTMLInputElement).value))).toEqual(['ink-ledger', 'framed-sheet', 'terminal-dark']);
    expect(await settings.getByRole('radio', { name: 'Ink ledger' }).isChecked()).toBe(true);
    expect(await settings.getByRole('radiogroup', { name: 'Theme' }).count()).toBe(1);
    const previews = await settings.locator('.preview .sample').evaluateAll((samples) =>
      samples.map((sample) => ({ background: getComputedStyle(sample).backgroundColor, font: getComputedStyle(sample).fontFamily.split(',')[0] })),
    );
    expect(previews).toEqual([
      { background: LOOK['ink-ledger'].surface, font: 'Geist' },
      { background: LOOK['framed-sheet'].surface, font: '"IBM Plex Sans"' },
      { background: LOOK['terminal-dark'].surface, font: '"Public Sans"' },
    ]);
  });

  it.each(['framed-sheet', 'terminal-dark', 'ink-ledger'] as const)(
    'applies %s at once, without a restart, to the Peek, the Done card and Settings, from its own font files, and saves it',
    async (theme) => {
      const look = LOOK[theme];
      await moveCursorAway();
      await expect.poll(peekVisible, { timeout: 3_000 }).toBe(false);
      await pick(theme);

      // Every themed page, at once (each hears it in its own message, so none waits on a restart).
      await expect.poll(() => themeOf(page), { timeout: 2_000 }).toBe(theme);
      await expect.poll(() => themeOf(settingsPage()), { timeout: 2_000 }).toBe(theme);
      expect(await settingsPage().getByRole('radio', { name: look.label }).isChecked()).toBe(true);
      expect(await groundOf(peekPage())).toBe(look.ground);
      expect(await page.$eval('#card', (card) => getComputedStyle(card).backgroundColor)).toBe(look.card);
      await settingsPage().evaluate(() => new Promise((painted) => requestAnimationFrame(() => requestAnimationFrame(painted))));
      expect(near((await capture('Terminal-Sessions Settings', `${theme}-settings`, { x: 3, y: 3 })).pixel, look.surface)).toBe(look.surface);
      await expect.poll(readSettings, { timeout: 2_000 }).toMatchObject({ ...answered, theme });

      // Its faces, loaded from the app's own files (the network log, last, shows where from).
      expect((await peekPage().evaluate(() => getComputedStyle(document.body).fontFamily)).replaceAll('"', '')).toMatch(new RegExp(`^${look.font},`));
      expect((await settingsPage().evaluate(() => getComputedStyle(document.body).fontFamily)).replaceAll('"', '')).toMatch(new RegExp(`^${look.font},`));
      expect(await facesLoaded(peekPage(), [look.font, look.mono])).toEqual([1, 1]);
      expect(await facesLoaded(page, [look.font])).toEqual([1]);

      // Orange, white and blue mean the same Status in every Theme; the dots' strip doesn't change.
      expect(await statusDots(peekPage())).toEqual(STATUS);
      expect(await page.$eval('#card .status-dot', (dot) => getComputedStyle(dot).backgroundColor)).toBe(STATUS.done);
      // Hairlines too (a refactor of the dot once moved them): every Peek row dot and the card's have one; Settings' previews only on Done.
      expect(await statusDots(peekPage(), 'boxShadow')).toEqual({ working: EDGE, 'needs-approval': EDGE, done: EDGE });
      expect(await page.$eval('#card .status-dot', (dot) => getComputedStyle(dot).boxShadow)).toBe(EDGE);
      expect(await settingsPage().$$eval('.sample .status-dot', (dots) => dots.map((dot) => getComputedStyle(dot).boxShadow))).toEqual(Array(3).fill(['none', 'none', EDGE]).flat());
      // See-through but for Reduce transparency or Increase contrast, which make it opaque (tokens.css); the macOS runner has one on.
      const opaque = await page.evaluate(() => matchMedia('(prefers-reduced-transparency: reduce), (prefers-contrast: more)').matches);
      expect(await page.$eval('#indicator .dots', (dots) => getComputedStyle(dots).backgroundColor)).toBe(opaque ? 'rgb(22, 22, 24)' : 'rgba(22, 22, 24, 0.92)');
      // The Indicator window stays see-through away from the strip and the card.
      expect((await capture(INDICATOR, null, { x: 0, y: 0 }, { x: 0, y: 0, width: 1, height: 1 })).alpha).toBe(0);

      // A fixture session of each Status, so the shots show every one; the Done brings the card,
      // drawn in the Theme.
      await runHook({ session_id: FIXTURE.spike, hook_event_name: 'Notification', notification_type: 'permission_prompt', cwd: 'C:\\work\\terminal-sessions' });
      await runHook({ session_id: FIXTURE.dotfiles, hook_event_name: 'UserPromptSubmit', cwd: '/home/dan/dotfiles' });
      await runHook({ session_id: FIXTURE.portfolio, hook_event_name: 'Stop', cwd: 'C:\\work\\portfolio-site', last_assistant_message: 'The contact form now lives at /contact with its own validation. All 38 tests pass; one warning is left about the unused mailer import.' });
      await expect.poll(() => card().getAttribute('data-state'), { timeout: 3_000 }).toBe('visible');
      // Its fade-in ends, then it is drawn: polled, not a set wait, which the macOS runner outran mid-fade (#155).
      await card().evaluate((card) => Promise.all(card.getAnimations({ subtree: true }).map((animation) => animation.finished)));
      const box = (await card().boundingBox())!;
      // With a 16 px margin for its shadow; the pixel read is just inside its left edge, mid-height.
      const margin = 16;
      const around = { x: Math.floor(box.x) - margin, y: Math.floor(box.y) - margin, width: Math.ceil(box.width) + 2 * margin, height: Math.ceil(box.height) + 2 * margin };
      const inside = { x: margin + 4, y: margin + box.height / 2 };
      await expect.poll(async () => near((await capture(INDICATOR, null, inside, around)).pixel, look.card), { timeout: 2_000 }).toBe(look.card);
      await capture(INDICATOR, `${theme}-done-card`, inside, around);
      await expect.poll(() => card().getAttribute('data-state'), { timeout: 8_000 }).toBe('hidden');

      // The list and a thread, in the open Peek.
      await hoverIndicatorUntilPeekOpens();
      await peekPage().waitForTimeout(400); // The slide-in.
      const width = await peekPage().evaluate(() => window.innerWidth);
      const list = await capture(PEEK, `${theme}-list`, { x: 3, y: 22 });
      expect(near(list.pixel, look.ground)).toBe(look.ground);
      expect(near((await capture(PEEK, null, { x: width - 20, y: 60 })).pixel, look.surface)).toBe(look.surface);
      // The tabs with their counts, the 48-hour rule's note, and a search that finds the hidden session (spec #54).
      // The three fixture sessions are the rows: the 48-hour rule hides the old one, and the note and counts say so.
      const listed = () => peekPage().$$eval('#sessions .title', (nodes) => nodes.map((node) => node.textContent));
      expect(await listed()).toHaveLength(3);
      expect(await listed()).not.toContain(OLD_TITLE);
      expect(await peekPage().locator('[role="tab"] .count').allTextContents()).toEqual(['3', '2', '1']); // All, Needs you (the Approval and the Done), Working.
      await expect.poll(() => peekPage().locator('#hidden-note').textContent(), { timeout: 5_000 }).toBe('1 older session is hidden here. Search finds it.');
      await peekPage().locator('#search').fill('old session in every');
      await expect.poll(() => peekPage().$$eval('#sessions .title', (nodes) => nodes.map((node) => node.textContent))).toEqual([OLD_TITLE]);
      await peekPage().evaluate(() => new Promise((painted) => requestAnimationFrame(() => requestAnimationFrame(painted))));
      expect(near((await capture(PEEK, `${theme}-search`, { x: 3, y: 22 })).pixel, look.ground)).toBe(look.ground);
      await peekPage().locator('#search').fill('');
      // The session that Needs approval leads the list; its thread.
      await peekPage().locator('#sessions .row').first().click();
      await expect.poll(() => peekPage().locator('#thread-title').textContent(), { timeout: 3_000 }).toBe('Review the spike #2 write-up');
      await expect.poll(() => peekPage().locator('#thread').isVisible(), { timeout: 3_000 }).toBe(true);
      await peekPage().evaluate(() => new Promise((painted) => requestAnimationFrame(() => requestAnimationFrame(painted))));
      expect(near((await capture(PEEK, `${theme}-thread`, { x: 3, y: 22 })).pixel, look.ground)).toBe(look.ground);
      await peekPage().locator('#back').click();
    },
  );

  it('moves between Themes with the arrow keys, as in any radio group, applying each at once', async () => {
    await pick('ink-ledger');
    const settings = settingsPage();
    await settings.getByRole('radio', { name: 'Ink ledger' }).focus();
    await settings.keyboard.press('ArrowRight');
    await expect.poll(() => themeOf(peekPage()), { timeout: 2_000 }).toBe('framed-sheet');
    await settings.keyboard.press('ArrowRight');
    await expect.poll(() => themeOf(peekPage()), { timeout: 2_000 }).toBe('terminal-dark');
    expect(await settings.getByRole('radio', { name: 'Terminal dark' }).isChecked()).toBe(true);
  });

  // macOS: the window blurs what is behind it (vibrancy) and the page lets some of it through; Windows
  // and Linux stay as they were (#160). The runner has Reduce transparency or Increase contrast on,
  // so the test turns both off in the page, as a Mac with neither draws it. Opaque with them on is
  // what the pixel checks above see.
  it('lets the blur behind the Peek through on macOS only, never stacked on a see-through window (#160)', async () => {
    await pick('ink-ledger');
    await hoverIndicatorUntilPeekOpens();
    await peekPage().waitForTimeout(400); // The slide-in.
    const cdp = await app.context().newCDPSession(peekPage());
    const off = (name: string) => ({ name, value: 'no-preference' });
    await cdp.send('Emulation.setEmulatedMedia', { features: [off('prefers-reduced-transparency'), off('prefers-contrast')] });
    try {
      const mac = process.platform === 'darwin';
      expect(await peekPage().evaluate(() => document.documentElement.hasAttribute('data-vibrant'))).toBe(mac);
      await peekPage().evaluate(() => new Promise((painted) => requestAnimationFrame(() => requestAnimationFrame(painted))));
      const width = await peekPage().evaluate(() => window.innerWidth);
      // The frame at --ts-vibrant-frame of its colour and the sheet at --ts-vibrant-sheet (peek.css), or both opaque.
      const tint = (layer: string) => peekPage().evaluate((name) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) / 100, `--ts-vibrant-${layer}`);
      const [frameShare, sheetShare] = mac ? [await tint('frame'), await tint('sheet')] : [1, 1];
      const frame = await capture(PEEK, null, { x: 3, y: 22 });
      const sheet = await capture(PEEK, null, { x: width - 20, y: 60 });
      const [frameAlpha, sheetAlpha] = [Math.round(frameShare * 255), Math.round(sheetShare * 255)];
      expect([Math.abs(frame.alpha - frameAlpha) <= 2, Math.abs(sheet.alpha - sheetAlpha) <= 2], `alphas ${frame.alpha}, ${sheet.alpha}`).toEqual([true, true]);
      // The window itself: opaque on macOS, 88 % idle elsewhere (spec #1), the pointer on the dots.
      const opacity = () => app.evaluate(({ BrowserWindow }, title) => BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)!.getOpacity(), PEEK);
      await expect.poll(opacity).toBeCloseTo(mac ? 1 : 0.88, 2);
    } finally {
      await cdp.send('Emulation.setEmulatedMedia', { features: [] });
      await cdp.detach();
    }
  });

  // macOS: the HUD material follows the app's appearance, so the app takes the Theme's scheme and
  // the blur is dark under Terminal dark, light under the others, whatever the system's mode (#160).
  // Windows and Linux keep following the system.
  it('matches the macOS blur to the Theme\'s scheme as Themes are picked, and leaves the system\'s alone elsewhere (#160)', async () => {
    const themeSource = () => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource);
    const mac = process.platform === 'darwin';
    // Start-up: a saved Theme sets it before any pick. Recorded writes, since on Windows and Linux
    // the value is the system's default either way.
    await app.close();
    writeFileSync(settingsFile, JSON.stringify({ ...readSettings(), theme: 'terminal-dark' }));
    await launch();
    expect(await app.evaluate(() => (globalThis as { themeSources?: string[] }).themeSources)).toEqual([mac ? 'dark' : 'system']);
    await pick('terminal-dark');
    await expect.poll(themeSource).toBe(mac ? 'dark' : 'system');
    await pick('framed-sheet');
    await expect.poll(themeSource).toBe(mac ? 'light' : 'system');
    await pick('ink-ledger');
    await expect.poll(themeSource).toBe(mac ? 'light' : 'system');
  });

  // The sheet's spread shadow paints the frame; it once covered the top bar's text (brand and scope).
  // Pixels, not elementFromPoint: a shadow is never hit-tested. Forcing data-vibrant draws the macOS
  // look on any platform, so this fails on Windows without the fix too. The frame is drawn opaque
  // here: at its thin tint, text under it still shows, and captures differ by platform (macOS
  // premultiplies the frame's alpha), so only a solid frame tells over from under.
  it.each(['brand', 'scope'])('keeps the top bar\'s %s text above the frame in the macOS look (#160)', async (cls) => {
    await pick('ink-ledger');
    await hoverIndicatorUntilPeekOpens();
    await peekPage().waitForTimeout(400); // The slide-in.
    const cdp = await app.context().newCDPSession(peekPage());
    const off = (name: string) => ({ name, value: 'no-preference' });
    await cdp.send('Emulation.setEmulatedMedia', { features: [off('prefers-reduced-transparency'), off('prefers-contrast')] });
    const wasVibrant = await peekPage().evaluate(() => document.documentElement.hasAttribute('data-vibrant'));
    try {
      await peekPage().evaluate(() => {
        document.documentElement.setAttribute('data-vibrant', '');
        document.documentElement.style.setProperty('--ts-vibrant-frame', '100%');
      });
      await peekPage().evaluate(() => new Promise((painted) => requestAnimationFrame(() => requestAnimationFrame(painted))));
      const box = await peekPage().evaluate((cls) => {
        const r = document.querySelector(`.${cls}`)!.getBoundingClientRect();
        return { x: Math.floor(r.x), y: Math.floor(r.y), width: Math.ceil(r.width), height: Math.ceil(r.height) };
      }, cls);
      // The most different pixel from the box's corner (the frame): text over the frame is far from it, text under it within a few levels.
      const reach = await app.evaluate(async ({ BrowserWindow }, { title, box }) => {
        const image = await BrowserWindow.getAllWindows().find((w) => w.getTitle() === title)!.webContents.capturePage(box);
        const bitmap = image.toBitmap();
        let most = 0;
        for (let i = 0; i < bitmap.length; i += 4) {
          for (let c = 0; c < 3; c++) most = Math.max(most, Math.abs(bitmap[i + c]! - bitmap[c]!));
        }
        return most;
      }, { title: PEEK, box });
      expect(reach, `the ${cls} text stands ${reach} levels off the frame`).toBeGreaterThan(80);
    } finally {
      await peekPage().evaluate((was) => {
        document.documentElement.toggleAttribute('data-vibrant', was);
        document.documentElement.style.removeProperty('--ts-vibrant-frame');
      }, wasVibrant);
      await cdp.send('Emulation.setEmulatedMedia', { features: [] });
      await cdp.detach();
    }
  });

  it('marks the chosen Theme with a check, and in forced colours with a system-colour edge too, never by a shadow alone', async () => {
    await pick('framed-sheet');
    const settings = settingsPage();
    /** Each tile's top edge as drawn, and whether its check shows. */
    const tiles = () =>
      settings.locator('.theme').evaluateAll((tiles) =>
        tiles.map((tile) => {
          const edge = getComputedStyle(tile);
          const check = getComputedStyle(tile, '::after');
          return { edge: `${edge.borderTopStyle} ${edge.borderTopWidth} ${edge.borderTopColor}`, check: check.content !== 'none' && check.display !== 'none' };
        }),
      );

    expect((await tiles()).map((tile) => tile.check)).toEqual([false, true, false]);

    await settings.emulateMedia({ forcedColors: 'active' });
    try {
      expect(await settings.evaluate(() => matchMedia('(forced-colors: active)').matches)).toBe(true);
      const [ink, framed, terminal] = await tiles();
      // Every tile still reads as a control; the chosen one's edge differs from the others'.
      expect(ink!.edge).not.toMatch(/^none /);
      expect(terminal!.edge).toBe(ink!.edge);
      expect(framed!.edge).not.toBe(ink!.edge);
      expect([ink!.check, framed!.check, terminal!.check]).toEqual([false, true, false]);
      if (shotsDir) {
        await settings.evaluate(() => new Promise((painted) => requestAnimationFrame(() => requestAnimationFrame(painted))));
        await capture('Terminal-Sessions Settings', 'settings-forced-colors', { x: 3, y: 3 });
      }
    } finally {
      await settings.emulateMedia({ forcedColors: null });
    }
  });

  it('takes a Theme only from the Settings page, and only a Theme id', async () => {
    await pick('terminal-dark');
    expect(await invokeAs(app, 'peek.html', 'settings:choose-theme', 'ink-ledger')).toBe('refused');
    expect(await invokeAs(app, 'settings.html', 'settings:choose-theme', 'Ink ledger')).toBe('refused');
    expect(await invokeAs(app, 'settings.html', 'settings:choose-theme', { theme: 'ink-ledger' })).toBe('refused');
    expect(await themeOf(peekPage())).toBe('terminal-dark');
    expect(readSettings().theme).toBe('terminal-dark');
  });

  it('starts in the saved Theme after a restart, and in Ink ledger when the saved value is not a Theme', async () => {
    await pick('terminal-dark');
    await app.close();
    await launch();
    await expect.poll(() => peekPage()?.evaluate(() => document.documentElement.dataset.theme), { timeout: 5_000 }).toBe('terminal-dark');
    expect(await groundOf(peekPage())).toBe(LOOK['terminal-dark'].ground);
    expect(await themeOf(page)).toBe('terminal-dark');

    await app.close();
    writeFileSync(settingsFile, JSON.stringify({ ...readSettings(), theme: 'Terminal dark' }));
    await launch();
    await expect.poll(() => peekPage()?.evaluate(() => document.documentElement.dataset.theme), { timeout: 5_000 }).toBe('ink-ledger');
    expect(await groundOf(peekPage())).toBe(LOOK['ink-ledger'].ground);
  });

  it('never ran the `claude` program', () => {
    expect(existsSync(fakeClaudeLog)).toBe(false);
  });
});

// Last, so in a full run it covers everything above, in this copy and every one launchCopy starts:
// the Peek opened by hover, hotkey and Done card, threads opened, Settings and the consent window
// shown, and every Theme picked (#59). So that it passes on its own too, it first shows each page and
// loads each Theme's faces itself.
describe('No request to claude.ai (#61)', () => {
  beforeAll(async () => {
    // The consent window: a fresh install of its own asks on start. Quitting it is no answer.
    const freshData = mkdtempSync(join(temp, 'ts-smoke-'));
    const fresh = await launchCopy(freshData);
    await windowOf(fresh, 'consent.html', 10_000);
    await fresh.close();
    rmSync(freshData, { recursive: true, force: true });
    // Settings, where every Theme's faces are declared: each loads from the app's own files.
    if (!app.windows().some((p) => p.url().endsWith('settings.html'))) await openSettings(app);
    const settings = await windowOf(app, 'settings.html');
    const families = Object.values(LOOK).flatMap(({ font, mono }) => [font, mono]);
    await settings.evaluate((families) => Promise.all(families.map((family) => document.fonts.load(`500 14px "${family}"`))), families);
  }, 30_000);

  const isClaudeHost = (request: string) => {
    const host = request.startsWith('dns:') ? request.slice('dns:'.length) : (URL.parse(request)?.hostname ?? '');
    return /(^|\.)(claude\.ai|anthropic\.com)\.?$/i.test(host);
  };

  it('tells claude.ai and anthropic.com hosts, subdomains included, from everything else', () => {
    const claude = ['https://claude.ai/code', 'https://www.claude.ai/', 'wss://api.anthropic.com/v1', 'dns:CLAUDE.AI', 'dns:statsig.anthropic.com'];
    const others = ['https://notclaude.ai/', 'https://claude.ai.example/', 'file:///C:/claude.ai/peek.html', 'claude://code/new', 'dns:localhost'];

    expect(claude.filter(isClaudeHost)).toEqual(claude);
    expect(others.filter(isClaudeHost)).toEqual([]);
  });

  it('saw every page the run loaded, and not one request to claude.ai or anthropic.com', () => {
    const requests = readFileSync(networkLog, 'utf8').split('\n').filter(Boolean);
    const pages = requests.filter((url) => url.startsWith('file:')).map((url) => url.split('/').at(-1));

    expect(pages).toEqual(expect.arrayContaining(['indicator.html', 'peek.html', 'settings.html', 'consent.html']));
    expect(requests.filter(isClaudeHost)).toEqual([]);
  });

  it("loaded every Theme's fonts and styles from the app's own files, and nothing from the web (#59)", () => {
    const requests = readFileSync(networkLog, 'utf8').split('\n').filter(Boolean);
    const fonts = requests.filter((url) => url.endsWith('.woff2')).map((url) => url.split('/').at(-2));

    // Every face the Themes declare loads from dist/assets/fonts (this describe's beforeAll loads each).
    expect(new Set(fonts)).toEqual(new Set(['geist', 'geist-mono', 'ibm-plex-sans', 'ibm-plex-mono', 'public-sans', 'jetbrains-mono']));
    expect(requests.filter((url) => url.endsWith('.woff2') || url.endsWith('.css')).every((url) => url.startsWith('file:'))).toBe(true);
    // No font, style or anything else came from anywhere but the app's own files: no host was even looked up.
    expect(requests.filter((url) => !url.startsWith('file:'))).toEqual([]);
  });
});
