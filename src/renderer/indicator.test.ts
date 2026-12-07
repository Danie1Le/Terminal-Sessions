import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (name: string) => readFileSync(join(__dirname, name), 'utf8');

describe('Indicator page', () => {
  it('starts hidden so the first reveal animates like every later one', () => {
    expect(read('indicator.html')).toContain('id="indicator" data-state="hidden"');
  });
});

describe('design tokens', () => {
  const tokens = read('tokens.css');

  it('names every Status color in one --ts-status-* family', () => {
    for (const status of ['idle', 'done', 'working', 'needs-approval']) {
      expect(tokens).toContain(`--ts-status-${status}:`);
    }
  });

  it('keeps Idle distinct from Done under prefers-contrast: more', () => {
    const block = tokens.slice(tokens.indexOf('prefers-contrast: more'));
    const idle = /--ts-status-idle:\s*([^;]+);/.exec(block.slice(0, block.indexOf('}')))?.[1];
    expect(idle).toBeDefined();
    expect(idle).not.toContain('--ts-status-done');
  });
});
