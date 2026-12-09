import type { BrowserWindow, WebContents } from 'electron';
import { describe, expect, it } from 'vitest';
import { isPageOf } from './lock-down';

describe('isPageOf', () => {
  const page = {} as WebContents;
  const other = {} as WebContents;
  const window = (destroyed: boolean) => ({ webContents: page, isDestroyed: () => destroyed }) as unknown as BrowserWindow;

  it('accepts only the window’s own page', () => {
    expect(isPageOf(() => window(false))(page)).toBe(true);
    expect(isPageOf(() => window(false))(other)).toBe(false);
  });

  it('refuses everything while the window is closed or destroyed', () => {
    expect(isPageOf(() => null)(page)).toBe(false);
    expect(isPageOf(() => window(true))(page)).toBe(false);
  });
});
