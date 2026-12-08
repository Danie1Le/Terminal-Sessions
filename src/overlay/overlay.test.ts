import { describe, expect, it } from 'vitest';
import { AUTO_HIDE_MS, PEEK_CLOSE_GRACE_MS, PEEK_OPEN_DELAY_MS, createOverlay, type Clock } from './overlay';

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

describe('Peek hover-to-open', () => {
  it('does not open the Peek on a hover shorter than the open delay', () => {
    const { clock, overlay } = hiddenOverlay();

    overlay.dispatch({ type: 'indicatorEntered' });
    clock.advance(PEEK_OPEN_DELAY_MS - 1);
    overlay.dispatch({ type: 'tick' });
    overlay.dispatch({ type: 'indicatorLeft' });
    clock.advance(1_000);
    overlay.dispatch({ type: 'tick' });

    expect(overlay.view().peek).toBe('closed');
  });

  it('opens the Peek, without keyboard focus, after the open delay', () => {
    const { clock, overlay } = hiddenOverlay();

    overlay.dispatch({ type: 'indicatorEntered' });
    clock.advance(PEEK_OPEN_DELAY_MS);
    overlay.dispatch({ type: 'tick' });

    expect(overlay.view().peek).toBe('open-unfocused');
  });

  it('asks for a tick when the hover delay runs out', () => {
    const { clock, overlay } = hiddenOverlay();

    overlay.dispatch({ type: 'indicatorEntered' });

    expect(overlay.nextWakeAt()).toBe(clock.now() + PEEK_OPEN_DELAY_MS);
  });

  it('starts the delay over when the pointer leaves and comes back', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch({ type: 'indicatorEntered' });
    clock.advance(200);
    overlay.dispatch({ type: 'indicatorLeft' });
    overlay.dispatch({ type: 'indicatorEntered' });

    clock.advance(200);
    overlay.dispatch({ type: 'tick' });

    expect(overlay.view().peek).toBe('closed');
  });
});

/** An overlay whose Peek was just opened by hovering the Indicator; the pointer is still on it. */
function openPeek() {
  const { clock, overlay } = hiddenOverlay();
  overlay.dispatch({ type: 'hotZoneEntered' });
  overlay.dispatch({ type: 'indicatorEntered' });
  clock.advance(PEEK_OPEN_DELAY_MS);
  overlay.dispatch({ type: 'tick' });
  return { clock, overlay };
}

/** Lets every pending timed change run out. */
function settle(clock: ReturnType<typeof fakeClock>, overlay: ReturnType<typeof createOverlay>) {
  clock.advance(10_000);
  overlay.dispatch({ type: 'tick' });
}

describe('Peek close-on-leave', () => {
  it('stays open while the pointer moves from the Indicator into the Peek', () => {
    const { clock, overlay } = openPeek();

    overlay.dispatch({ type: 'indicatorLeft' });
    // A literal, not the constant: the grace must really bridge a hand-off of a couple of 50 ms
    // cursor polls, and the shell may wake inside that gap.
    clock.advance(100);
    overlay.dispatch({ type: 'tick' });
    overlay.dispatch({ type: 'peekEntered' });
    settle(clock, overlay);

    expect(overlay.view().peek).toBe('open-unfocused');
  });

  it('closes exactly one close grace after the pointer leaves the Peek when there is no draft', () => {
    const { clock, overlay } = openPeek();
    overlay.dispatch({ type: 'peekEntered' });
    overlay.dispatch({ type: 'indicatorLeft' });

    overlay.dispatch({ type: 'peekLeft' });
    clock.advance(PEEK_CLOSE_GRACE_MS - 1);
    overlay.dispatch({ type: 'tick' });
    expect(overlay.view().peek).toBe('open-unfocused');

    clock.advance(1);
    overlay.dispatch({ type: 'tick' });
    expect(overlay.view().peek).toBe('closed');
  });

  it('asks the shell for a tick when the close grace runs out', () => {
    // Main sleeps until nextWakeAt(), so without this the Peek would never close on leave.
    const { clock, overlay } = openPeek();
    overlay.dispatch({ type: 'hotZoneLeft' });
    overlay.dispatch({ type: 'indicatorLeft' });

    expect(overlay.nextWakeAt()).toBe(clock.now() + PEEK_CLOSE_GRACE_MS);
  });

  it('closes when the pointer leaves the Indicator without ever entering the Peek', () => {
    const { clock, overlay } = openPeek();

    overlay.dispatch({ type: 'indicatorLeft' });
    settle(clock, overlay);

    expect(overlay.view().peek).toBe('closed');
  });

  it('needs a fresh full hover to open again after closing', () => {
    const { clock, overlay } = openPeek();
    overlay.dispatch({ type: 'indicatorLeft' });
    settle(clock, overlay);

    overlay.dispatch({ type: 'indicatorEntered' });
    clock.advance(PEEK_OPEN_DELAY_MS - 1);
    overlay.dispatch({ type: 'tick' });
    expect(overlay.view().peek).toBe('closed');

    clock.advance(1);
    overlay.dispatch({ type: 'tick' });
    expect(overlay.view().peek).toBe('open-unfocused');
  });

  it('keeps the Indicator visible while the Peek is open, and auto-hides it after the Peek closes', () => {
    const { clock, overlay } = openPeek();
    overlay.dispatch({ type: 'peekEntered' });
    overlay.dispatch({ type: 'indicatorLeft' });
    overlay.dispatch({ type: 'hotZoneLeft' });
    settle(clock, overlay);
    expect(overlay.view().indicator).toBe('visible');

    overlay.dispatch({ type: 'peekLeft' });
    clock.advance(PEEK_CLOSE_GRACE_MS);
    overlay.dispatch({ type: 'tick' });
    expect(overlay.view().indicator).toBe('visible');

    clock.advance(AUTO_HIDE_MS);
    overlay.dispatch({ type: 'tick' });
    expect(overlay.view().indicator).toBe('hidden');
  });

  it('keeps the Peek open after the pointer leaves while there is an unsent draft', () => {
    const { clock, overlay } = openPeek();
    overlay.dispatch({ type: 'peekEntered' });
    overlay.dispatch({ type: 'indicatorLeft' });
    overlay.dispatch({ type: 'draftChanged', empty: false });

    overlay.dispatch({ type: 'peekLeft' });
    settle(clock, overlay);

    expect(overlay.view().peek).toBe('open-unfocused');
  });

  it('closes once the draft is sent while the pointer is away', () => {
    const { clock, overlay } = openPeek();
    overlay.dispatch({ type: 'indicatorLeft' });
    overlay.dispatch({ type: 'draftChanged', empty: false });
    settle(clock, overlay);

    overlay.dispatch({ type: 'draftChanged', empty: true });
    clock.advance(PEEK_CLOSE_GRACE_MS);
    overlay.dispatch({ type: 'tick' });

    expect(overlay.view().peek).toBe('closed');
  });

  it('stays open when the draft empties while the pointer is still in the Peek', () => {
    const { clock, overlay } = openPeek();
    overlay.dispatch({ type: 'peekEntered' });
    overlay.dispatch({ type: 'indicatorLeft' });
    overlay.dispatch({ type: 'draftChanged', empty: false });

    overlay.dispatch({ type: 'draftChanged', empty: true });
    settle(clock, overlay);

    expect(overlay.view().peek).toBe('open-unfocused');
  });

  it('lets the next Peek close on leave after Esc dismissed a draft (#4: a draft holds until send or Esc)', () => {
    const { clock, overlay } = openPeek();
    overlay.dispatch({ type: 'draftChanged', empty: false });
    overlay.dispatch({ type: 'escPressed' });

    overlay.dispatch({ type: 'indicatorEntered' });
    clock.advance(PEEK_OPEN_DELAY_MS);
    overlay.dispatch({ type: 'tick' });
    overlay.dispatch({ type: 'indicatorLeft' });
    settle(clock, overlay);

    expect(overlay.view().peek).toBe('closed');
  });

  it('holds the Peek again once the draft changes after Esc', () => {
    const { clock, overlay } = openPeek();
    overlay.dispatch({ type: 'draftChanged', empty: false });
    overlay.dispatch({ type: 'escPressed' });
    overlay.dispatch({ type: 'indicatorEntered' });
    clock.advance(PEEK_OPEN_DELAY_MS);
    overlay.dispatch({ type: 'tick' });

    overlay.dispatch({ type: 'draftChanged', empty: true });
    overlay.dispatch({ type: 'draftChanged', empty: false });
    overlay.dispatch({ type: 'indicatorLeft' });
    settle(clock, overlay);

    expect(overlay.view().peek).toBe('open-unfocused');
  });

  it('holds a focused Peek with a draft after the pointer leaves, closes once it is cleared, and opens again on hover', () => {
    // #4 hands-on test: click into the composer, type, move far away; later hover the Indicator again.
    const { clock, overlay } = openPeek();
    overlay.dispatch({ type: 'peekEntered' });
    overlay.dispatch({ type: 'hotZoneLeft' });
    overlay.dispatch({ type: 'indicatorLeft' });
    overlay.dispatch({ type: 'peekFocused' });
    overlay.dispatch({ type: 'draftChanged', empty: false });

    overlay.dispatch({ type: 'peekLeft' });
    settle(clock, overlay);
    expect(overlay.view().peek).toBe('open-focused');

    overlay.dispatch({ type: 'draftChanged', empty: true });
    clock.advance(PEEK_CLOSE_GRACE_MS);
    overlay.dispatch({ type: 'tick' });
    overlay.dispatch({ type: 'peekBlurred' }); // Hiding the focused Peek takes its focus away.
    settle(clock, overlay);
    expect(overlay.view()).toEqual({ indicator: 'hidden', peek: 'closed', peekOpacity: 'idle' });

    overlay.dispatch({ type: 'hotZoneEntered' });
    overlay.dispatch({ type: 'indicatorEntered' });
    clock.advance(PEEK_OPEN_DELAY_MS);
    overlay.dispatch({ type: 'tick' });
    expect(overlay.view().peek).toBe('open-unfocused');
  });

  it('opens again on hover after a focused Peek with no draft closes on leave', () => {
    const { clock, overlay } = openPeek();
    overlay.dispatch({ type: 'peekEntered' });
    overlay.dispatch({ type: 'hotZoneLeft' });
    overlay.dispatch({ type: 'indicatorLeft' });
    overlay.dispatch({ type: 'peekFocused' });
    overlay.dispatch({ type: 'peekLeft' });
    settle(clock, overlay);
    overlay.dispatch({ type: 'peekBlurred' });
    expect(overlay.view().peek).toBe('closed');

    overlay.dispatch({ type: 'hotZoneEntered' });
    overlay.dispatch({ type: 'indicatorEntered' });
    clock.advance(PEEK_OPEN_DELAY_MS);
    overlay.dispatch({ type: 'tick' });
    expect(overlay.view().peek).toBe('open-unfocused');
  });

  it('ignores Peek pointer events while the Peek is closed', () => {
    const { clock, overlay } = hiddenOverlay();

    overlay.dispatch({ type: 'peekEntered' });
    overlay.dispatch({ type: 'peekLeft' });
    settle(clock, overlay);

    expect(overlay.view().peek).toBe('closed');
    expect(overlay.nextWakeAt()).toBeNull();
  });
});

describe('Peek Esc', () => {
  it('closes the Peek at once, even with an unsent draft and the pointer inside', () => {
    const { overlay } = openPeek();
    overlay.dispatch({ type: 'peekEntered' });
    overlay.dispatch({ type: 'peekFocused' });
    overlay.dispatch({ type: 'draftChanged', empty: false });

    overlay.dispatch({ type: 'escPressed' });

    expect(overlay.view().peek).toBe('closed');
  });

  it('does not reopen the Peek on its own when the pointer is still on the Indicator', () => {
    const { clock, overlay } = openPeek();

    overlay.dispatch({ type: 'escPressed' });
    settle(clock, overlay);

    expect(overlay.view().peek).toBe('closed');
  });

  it('does nothing while the Peek is closed', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch({ type: 'indicatorEntered' });

    overlay.dispatch({ type: 'escPressed' });
    clock.advance(PEEK_OPEN_DELAY_MS);
    overlay.dispatch({ type: 'tick' });

    expect(overlay.view().peek).toBe('open-unfocused');
  });
});

describe('Moving to the other edge (#18)', () => {
  it('closes the open Peek at once, even with an unsent draft and the pointer inside', () => {
    const { overlay } = openPeek();
    overlay.dispatch({ type: 'peekEntered' });
    overlay.dispatch({ type: 'peekFocused' });
    overlay.dispatch({ type: 'draftChanged', empty: false });

    overlay.dispatch({ type: 'edgeChanged' });

    expect(overlay.view()).toMatchObject({ peek: 'closed', peekOpacity: 'idle' });
  });

  it('keeps the unsent draft holding the Peek when it next opens: moving is not Esc', () => {
    const { clock, overlay } = openPeek();
    overlay.dispatch({ type: 'draftChanged', empty: false });
    overlay.dispatch({ type: 'edgeChanged' });
    overlay.dispatch({ type: 'indicatorLeft' });
    overlay.dispatch({ type: 'hotZoneLeft' });

    overlay.dispatch({ type: 'hotZoneEntered' });
    overlay.dispatch({ type: 'indicatorEntered' });
    clock.advance(PEEK_OPEN_DELAY_MS);
    overlay.dispatch({ type: 'tick' });
    overlay.dispatch({ type: 'indicatorLeft' });
    settle(clock, overlay);

    expect(overlay.view().peek).toBe('open-unfocused');
  });

  it('shows the hidden Indicator at its new edge, then hides it on the usual schedule', () => {
    const { clock, overlay } = hiddenOverlay();

    overlay.dispatch({ type: 'edgeChanged' });
    expect(overlay.view().indicator).toBe('visible');
    expect(overlay.nextWakeAt()).toBe(clock.now() + AUTO_HIDE_MS);

    clock.advance(AUTO_HIDE_MS - 1);
    overlay.dispatch({ type: 'tick' });
    expect(overlay.view().indicator).toBe('visible');

    clock.advance(1);
    overlay.dispatch({ type: 'tick' });
    expect(overlay.view().indicator).toBe('hidden');
  });

  it('cancels a hover that was about to open the Peek: the dots moved out from under the pointer', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch({ type: 'indicatorEntered' });

    overlay.dispatch({ type: 'edgeChanged' });
    clock.advance(PEEK_OPEN_DELAY_MS);
    overlay.dispatch({ type: 'tick' });

    expect(overlay.view().peek).toBe('closed');
  });

  it('keeps the Indicator up while the pointer is in the hot zone', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch({ type: 'hotZoneEntered' });

    overlay.dispatch({ type: 'edgeChanged' });
    settle(clock, overlay);

    expect(overlay.view().indicator).toBe('visible');
  });
});

describe('Peek focus', () => {
  it('takes keyboard focus only when the user clicks into it', () => {
    const { overlay } = openPeek();
    overlay.dispatch({ type: 'peekEntered' });
    expect(overlay.view().peek).toBe('open-unfocused');

    overlay.dispatch({ type: 'peekFocused' });
    expect(overlay.view().peek).toBe('open-focused');

    overlay.dispatch({ type: 'peekBlurred' });
    expect(overlay.view().peek).toBe('open-unfocused');
  });

  it('ignores focus reported while the Peek is closed', () => {
    const { overlay } = hiddenOverlay();

    overlay.dispatch({ type: 'peekFocused' });

    expect(overlay.view().peek).toBe('closed');
  });

  it('forgets focus when the Peek closes', () => {
    const { clock, overlay } = openPeek();
    overlay.dispatch({ type: 'peekFocused' });
    overlay.dispatch({ type: 'escPressed' });

    overlay.dispatch({ type: 'indicatorLeft' });
    overlay.dispatch({ type: 'indicatorEntered' });
    clock.advance(PEEK_OPEN_DELAY_MS);
    overlay.dispatch({ type: 'tick' });

    expect(overlay.view().peek).toBe('open-unfocused');
  });
});

describe('Peek opacity', () => {
  it('is idle when the Peek opens under the pointer on the Indicator', () => {
    const { overlay } = openPeek();

    expect(overlay.view().peekOpacity).toBe('idle');
  });

  it('is active while the pointer is in the Peek', () => {
    const { overlay } = openPeek();

    overlay.dispatch({ type: 'peekEntered' });

    expect(overlay.view().peekOpacity).toBe('active');
  });

  it('stays active while typing after the pointer leaves, and goes idle when focus leaves', () => {
    const { overlay } = openPeek();
    overlay.dispatch({ type: 'peekEntered' });
    overlay.dispatch({ type: 'peekFocused' });
    overlay.dispatch({ type: 'draftChanged', empty: false });

    overlay.dispatch({ type: 'peekLeft' });
    expect(overlay.view().peekOpacity).toBe('active');

    overlay.dispatch({ type: 'peekBlurred' });
    expect(overlay.view().peekOpacity).toBe('idle');
  });
});
