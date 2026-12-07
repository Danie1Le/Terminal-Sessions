import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      // Pure logic: fast, no display needed, runs in CI.
      { test: { name: 'unit', include: ['src/**/*.test.ts'] } },
      // Launches the built Electron app; needs a display, so it runs locally only.
      { test: { name: 'smoke', include: ['test/smoke/**/*.test.ts'], testTimeout: 30_000 } },
    ],
  },
});
