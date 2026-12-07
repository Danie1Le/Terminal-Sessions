import { describe, expect, it } from 'vitest';
import { createOverlay, type Clock } from './overlay';

/** A clock the test moves by hand, so timing is deterministic. */
function fakeClock(start = 1_000): Clock & { advance(ms: number): void } {
  let now = start;
  return {
    now: () => now,
    advance(ms) {
      now += ms;
    },
  };
}

/** Starts an overlay and lets the start-up auto-hide run out. */
function hiddenOverlay() {
  const clock = fakeClock();
  const overlay = createOverlay(clock);
  clock.advance(5_000);
  overlay.dispatch({ type: 'tick' });
  return { clock, overlay };
}

describe('Indicator auto-hide', () => {
  it('shows the Indicator when the app starts', () => {
    const overlay = createOverlay(fakeClock());

    expect(overlay.view().indicator).toBe('visible');
  });

  it('keeps the Indicator visible for at least 3 s after start', () => {
    const clock = fakeClock();
    const overlay = createOverlay(clock);

    clock.advance(2_999);
    overlay.dispatch({ type: 'tick' });

    expect(overlay.view().indicator).toBe('visible');
  });

  it('hides the Indicator by 5 s after start', () => {
    const clock = fakeClock();
    const overlay = createOverlay(clock);

    clock.advance(5_000);
    overlay.dispatch({ type: 'tick' });

    expect(overlay.view().indicator).toBe('hidden');
  });
});

describe('Waking the shell', () => {
  it('asks for a tick when the auto-hide is due, and hides on that tick', () => {
    const clock = fakeClock(1_000);
    const overlay = createOverlay(clock);

    const wakeAt = overlay.nextWakeAt();
    expect(wakeAt).not.toBeNull();
    clock.advance(wakeAt! - clock.now());
    overlay.dispatch({ type: 'tick' });

    expect(overlay.view().indicator).toBe('hidden');
  });

  it('asks for no tick while hidden or while the pointer is in the hot zone', () => {
    const { overlay } = hiddenOverlay();
    expect(overlay.nextWakeAt()).toBeNull();

    overlay.dispatch({ type: 'hotZoneEntered' });
    expect(overlay.nextWakeAt()).toBeNull();
  });
});

describe('Hot-zone reveal', () => {
  it('brings the hidden Indicator back when the pointer enters the hot zone', () => {
    const { overlay } = hiddenOverlay();

    overlay.dispatch({ type: 'hotZoneEntered' });

    expect(overlay.view().indicator).toBe('visible');
  });

  it('keeps the Indicator visible while the pointer stays in the hot zone', () => {
    const clock = fakeClock();
    const overlay = createOverlay(clock);

    overlay.dispatch({ type: 'hotZoneEntered' });
    clock.advance(60_000);
    overlay.dispatch({ type: 'tick' });

    expect(overlay.view().indicator).toBe('visible');
  });

  it('hides the Indicator 3-5 s after the pointer leaves the hot zone', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch({ type: 'hotZoneEntered' });
    clock.advance(10_000);
    overlay.dispatch({ type: 'hotZoneLeft' });

    clock.advance(2_999);
    overlay.dispatch({ type: 'tick' });
    expect(overlay.view().indicator).toBe('visible');

    clock.advance(2_001);
    overlay.dispatch({ type: 'tick' });
    expect(overlay.view().indicator).toBe('hidden');
  });

  it('stays visible if the pointer comes back before the Indicator hides', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch({ type: 'hotZoneEntered' });
    overlay.dispatch({ type: 'hotZoneLeft' });
    clock.advance(1_000);
    overlay.dispatch({ type: 'hotZoneEntered' });

    clock.advance(10_000);
    overlay.dispatch({ type: 'tick' });

    expect(overlay.view().indicator).toBe('visible');
  });

  it('ignores a hot-zone leave without a matching enter', () => {
    const { overlay } = hiddenOverlay();

    overlay.dispatch({ type: 'hotZoneLeft' });

    expect(overlay.view().indicator).toBe('hidden');
  });
});
