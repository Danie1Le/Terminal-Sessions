// Bundles the main process, preloads and overlay pages into dist/. Type checking is `npm run typecheck`.
import { cp, rm } from 'node:fs/promises';
import { build } from 'esbuild';

const common = { bundle: true, sourcemap: true, logLevel: 'warning' };

await rm('dist', { recursive: true, force: true });
await Promise.all([
  build({
    ...common,
    entryPoints: ['src/main/main.ts', 'src/main/preload.ts', 'src/main/peek-preload.ts', 'src/main/settings-preload.ts', 'src/main/consent-preload.ts'],
    outdir: 'dist',
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
  }),
  build({
    ...common,
    entryPoints: [
      'src/renderer/indicator.ts',
      'src/renderer/indicator.css',
      'src/renderer/peek.ts',
      'src/renderer/peek.css',
      'src/renderer/settings.ts',
      'src/renderer/settings.css',
      'src/renderer/consent.ts',
      'src/renderer/consent.css',
    ],
    outdir: 'dist/renderer',
    platform: 'browser',
    format: 'iife',
    target: 'chrome130',
    // The Themes' fonts stay files in dist/assets/fonts, beside their licences (fonts.css).
    external: ['*.woff2'],
  }),
]);
await cp('src/renderer/indicator.html', 'dist/renderer/indicator.html');
await cp('src/renderer/peek.html', 'dist/renderer/peek.html');
await cp('src/renderer/settings.html', 'dist/renderer/settings.html');
await cp('src/renderer/consent.html', 'dist/renderer/consent.html');
await cp('assets', 'dist/assets', { recursive: true });
