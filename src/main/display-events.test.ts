import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { DISPLAY_EVENTS, isWorkAreaOnly, watchDisplays } from './display-events';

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

  // The macOS Dock resizing as an app starts or quits: the hosted runner's work area went 674 <-> 675 px tall (#155).
  it('says when only the work area changed, as Electron reports a Dock or taskbar change', () => {
    const screen = new EventEmitter();
    const seen: boolean[] = [];
    watchDisplays(screen, (workAreaOnly) => seen.push(workAreaOnly));

    screen.emit('display-metrics-changed', {}, {}, ['workArea']);
    screen.emit('display-metrics-changed', {}, {}, ['bounds', 'workArea']);
    screen.emit('display-added', {}, {});

    expect(seen).toEqual([true, false, false]);
  });
});

describe('a work-area-only change', () => {
  it.each([
    ['display-metrics-changed', ['workArea'], true],
    ['display-metrics-changed', ['workArea', 'workArea'], true],
    ['display-metrics-changed', ['bounds', 'workArea'], false],
    ['display-metrics-changed', ['scaleFactor'], false],
    ['display-metrics-changed', ['rotation'], false],
    // Nothing said: treat it as the whole display changing.
    ['display-metrics-changed', [], false],
    ['display-metrics-changed', undefined, false],
    ['display-metrics-changed', 'workArea', false],
    ['display-added', ['workArea'], false],
    ['display-removed', ['workArea'], false],
  ] as const)('%s with %j is %s', (event, changed, expected) => {
    expect(isWorkAreaOnly(event, changed)).toBe(expected);
  });
});
