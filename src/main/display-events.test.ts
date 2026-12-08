import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { DISPLAY_EVENTS, watchDisplays } from './display-events';

describe('watching displays', () => {
  it.each(['display-added', 'display-removed', 'display-metrics-changed'])('runs the handler on %s', (event) => {
    const screen = new EventEmitter();
    let calls = 0;
    watchDisplays(screen, () => calls++);

    screen.emit(event);

    expect(calls).toBe(1);
  });

  it('watches exactly those three events', () => {
    expect([...DISPLAY_EVENTS].sort()).toEqual(['display-added', 'display-metrics-changed', 'display-removed']);
  });
});
