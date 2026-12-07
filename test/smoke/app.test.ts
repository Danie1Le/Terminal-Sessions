import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';

// Launches the built app (run via `npm run test:smoke`, which builds first). Needs a display.
let app: ElectronApplication;
let page: Page;

beforeAll(async () => {
  app = await electron.launch({ args: ['.'] });
  page = await app.firstWindow();
  // The window is shown on ready-to-show; wait so it has painted before we inspect it.
  await vi.waitFor(async () => {
    const shown = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible());
    if (!shown) throw new Error('Indicator window not shown yet');
  });
});

afterAll(async () => {
  await app?.close();
});

describe('Indicator window', () => {
  it('is created always-on-top, frameless and transparent at the primary display left edge', async () => {
    const win = await app.evaluate(async ({ BrowserWindow, screen }) => {
      const windows = BrowserWindow.getAllWindows();
      const w = windows[0];
      // The window's top-right pixel is away from the Indicator: alpha 0 only if the window is transparent.
      const corner = await w.webContents.capturePage({ x: w.getContentBounds().width - 1, y: 0, width: 1, height: 1 });
      return {
        count: windows.length,
        alwaysOnTop: w.isAlwaysOnTop(),
        // A framed window's content area is smaller than its outer bounds (title bar, borders).
        bounds: w.getBounds(),
        contentBounds: w.getContentBounds(),
        cornerAlpha: corner.toBitmap()[3],
        focusable: w.isFocusable(),
        workArea: screen.getPrimaryDisplay().workArea,
      };
    });

    expect(win.count).toBe(1);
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

  // Playwright's mouse goes straight to the page, so this covers page -> main -> state machine -> page,
  // not the OS forwarding pointer moves to a click-through window (README manual checklist).
  it('auto-hides, then reappears when the pointer enters the hot zone', async () => {
    const indicator = page.locator('#indicator');
    await expect.poll(() => indicator.getAttribute('data-state'), { timeout: 8_000 }).toBe('hidden');

    await page.mouse.move(1, 100);

    await expect.poll(() => indicator.getAttribute('data-state'), { timeout: 2_000 }).toBe('visible');
  });
});
