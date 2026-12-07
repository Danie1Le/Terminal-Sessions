// Bundles the Indicator page into dist/. Type checking is `npm run typecheck`.
import { cp, rm } from 'node:fs/promises';
import { build } from 'esbuild';

const common = { bundle: true, sourcemap: true, logLevel: 'warning' };

await rm('dist', { recursive: true, force: true });
await Promise.all([
  build({
    ...common,
    entryPoints: ['src/renderer/indicator.ts', 'src/renderer/indicator.css'],
    outdir: 'dist/renderer',
    platform: 'browser',
    format: 'iife',
    target: 'chrome130',
  }),
]);
await cp('src/renderer/indicator.html', 'dist/renderer/indicator.html');
