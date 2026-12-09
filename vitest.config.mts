import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      // Pure logic: fast, no display needed, runs in CI.
      { test: { name: 'unit', include: ['src/**/*.test.ts', 'test/smoke/one-run.test.ts'] } },
      // Launches the built Electron app; needs a display, so it runs locally only. One run per
      // computer at a time: the app holds a system-wide hotkey the tests press (one-run.ts, #97).
      { test: { name: 'smoke', include: ['test/smoke/**/*.test.ts'], exclude: ['test/smoke/one-run.test.ts'], testTimeout: 30_000, globalSetup: ['test/smoke/one-run.ts'] } },
    ],
  },
});
