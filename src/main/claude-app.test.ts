import { describe, expect, it, vi } from 'vitest';
import { openClaudeApp } from './claude-app';

describe('openClaudeApp', () => {
  it("opens the Claude desktop app's Claude Code through its documented link, and nothing else", async () => {
    const openExternal = vi.fn(async (_url: string) => {});

    expect(await openClaudeApp(openExternal)).toBe(true);
    expect(openExternal.mock.calls).toEqual([['claude://code/new']]);
  });

  it('answers false when the OS has no Claude app to open it with', async () => {
    const openExternal = vi.fn(async (_url: string) => {
      throw new Error('Failed to open: no application is associated');
    });

    expect(await openClaudeApp(openExternal)).toBe(false);
  });
});
