import { describe, expect, it } from 'vitest';
import {
  AUTO_HIDE_MS,
  CARD_MS,
  LEAVE_HIDE_MS,
  PEEK_CLOSE_GRACE_MS,
  PEEK_OPEN_DELAY_MS,
  CODE_SESSION_EXPIRY_MS,
  MAX_CODE_SESSIONS,
  createOverlay,
  transcriptStatus,
  type Clock,
  type Overlay,
  type Status,
  type StatusEvent,
  type TranscriptStatus,
} from './overlay';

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

type FakeClock = ReturnType<typeof fakeClock>;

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

  it('hides the Indicator 1-2 s after the pointer leaves the hot zone', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch({ type: 'hotZoneEntered' });
    clock.advance(10_000);
    overlay.dispatch({ type: 'hotZoneLeft' });

    clock.advance(LEAVE_HIDE_MS - 1);
    overlay.dispatch({ type: 'tick' });
    expect(overlay.view().indicator).toBe('visible');
    expect(LEAVE_HIDE_MS).toBeGreaterThanOrEqual(1_000);
    expect(LEAVE_HIDE_MS).toBeLessThanOrEqual(2_000);

    clock.advance(1);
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
  hoverOpen(clock, overlay);
  return { clock, overlay };
}

/** Lets every pending timed change run out. */
function settle(clock: FakeClock, overlay: Overlay) {
  after(clock, overlay, 10_000);
}

describe('Peek close-on-leave', () => {
  it('hides the Indicator LEAVE_HIDE_MS after the Peek closes behind a pointer that left', () => {
    const { clock, overlay } = openPeek();
    overlay.dispatch({ type: 'indicatorLeft' });
    overlay.dispatch({ type: 'hotZoneLeft' });
    after(clock, overlay, PEEK_CLOSE_GRACE_MS);
    expect(overlay.view().peek).toBe('closed');

    after(clock, overlay, LEAVE_HIDE_MS - 1);
    expect(overlay.view().indicator).toBe('visible');
    after(clock, overlay, 1);
    expect(overlay.view().indicator).toBe('hidden');
  });

  it('hides the Indicator LEAVE_HIDE_MS after Esc closes the Peek with the pointer gone', () => {
    const { clock, overlay } = openPeek();
    overlay.dispatch({ type: 'peekEntered' });
    overlay.dispatch({ type: 'indicatorLeft' });
    overlay.dispatch({ type: 'hotZoneLeft' });
    overlay.dispatch({ type: 'escPressed' });
    expect(overlay.view().peek).toBe('closed');

    after(clock, overlay, LEAVE_HIDE_MS - 1);
    expect(overlay.view().indicator).toBe('visible');
    after(clock, overlay, 1);
    expect(overlay.view().indicator).toBe('hidden');
  });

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
    expect(overlay.view()).toMatchObject({ indicator: 'hidden', peek: 'closed', peekOpacity: 'idle' });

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

describe('Hotkey (#5)', () => {
  /** Presses the hotkey; the shell then focuses the Peek, which reports it as a click into it does. */
  function summon(overlay: Overlay) {
    overlay.dispatch({ type: 'hotkeyPressed' });
    overlay.dispatch({ type: 'peekFocused' });
  }

  it('opens the Peek at once, fully opaque, from a hidden Indicator, and it shows focused once focused', () => {
    const { overlay } = hiddenOverlay();

    overlay.dispatch({ type: 'hotkeyPressed' });
    expect(overlay.view()).toMatchObject({ indicator: 'visible', peek: 'open-unfocused', peekOpacity: 'active' });

    overlay.dispatch({ type: 'peekFocused' });
    expect(overlay.view()).toMatchObject({ peek: 'open-focused', peekOpacity: 'active' });
  });

  it('keeps the Peek it opened, though the pointer was never on it', () => {
    const { clock, overlay } = hiddenOverlay();

    summon(overlay);
    settle(clock, overlay);

    expect(overlay.view()).toMatchObject({ indicator: 'visible', peek: 'open-focused' });
  });

  it('closes on a second press even when the OS never gave the Peek focus', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch({ type: 'hotkeyPressed' });
    settle(clock, overlay);
    expect(overlay.view().peek).toBe('open-unfocused');

    overlay.dispatch({ type: 'hotkeyPressed' });

    expect(overlay.view().peek).toBe('closed');
  });

  it('closes the Peek when pressed again, and the Indicator hides soon after', () => {
    const { clock, overlay } = hiddenOverlay();
    summon(overlay);

    overlay.dispatch({ type: 'hotkeyPressed' });
    expect(overlay.view().peek).toBe('closed');

    clock.advance(LEAVE_HIDE_MS - 1);
    overlay.dispatch({ type: 'tick' });
    expect(overlay.view().indicator).toBe('visible');
    clock.advance(1);
    overlay.dispatch({ type: 'tick' });
    expect(overlay.view().indicator).toBe('hidden');
  });

  it('summons a Peek that hover opened rather than closing it, so it stays when the pointer leaves', () => {
    const { clock, overlay } = openPeek();

    summon(overlay);
    overlay.dispatch({ type: 'indicatorLeft' });
    overlay.dispatch({ type: 'hotZoneLeft' });
    settle(clock, overlay);

    expect(overlay.view().peek).toBe('open-focused');
  });

  it('closes the Peek it opened once the user clicks away, after the close grace', () => {
    const { clock, overlay } = hiddenOverlay();
    summon(overlay);

    overlay.dispatch({ type: 'peekBlurred' });
    clock.advance(PEEK_CLOSE_GRACE_MS - 1);
    overlay.dispatch({ type: 'tick' });
    expect(overlay.view().peek).toBe('open-unfocused');
    clock.advance(1);
    overlay.dispatch({ type: 'tick' });
    expect(overlay.view().peek).toBe('closed');
  });

  it('keeps the Peek it opened after the user clicks away while a draft is unsent', () => {
    const { clock, overlay } = hiddenOverlay();
    summon(overlay);
    overlay.dispatch({ type: 'draftChanged', empty: false });

    overlay.dispatch({ type: 'peekBlurred' });
    settle(clock, overlay);

    expect(overlay.view().peek).toBe('open-unfocused');
  });

  it('keeps the Peek it opened while the pointer passes through it', () => {
    const { clock, overlay } = hiddenOverlay();
    summon(overlay);

    overlay.dispatch({ type: 'peekEntered' });
    overlay.dispatch({ type: 'peekLeft' });
    settle(clock, overlay);

    expect(overlay.view().peek).toBe('open-focused');
  });

  it('closes on Esc, and hover opens it again without focus', () => {
    const { clock, overlay } = hiddenOverlay();
    summon(overlay);

    overlay.dispatch({ type: 'escPressed' });
    expect(overlay.view().peek).toBe('closed');

    overlay.dispatch({ type: 'hotZoneEntered' });
    overlay.dispatch({ type: 'indicatorEntered' });
    clock.advance(PEEK_OPEN_DELAY_MS);
    overlay.dispatch({ type: 'tick' });
    overlay.dispatch({ type: 'indicatorLeft' });
    overlay.dispatch({ type: 'hotZoneLeft' });
    settle(clock, overlay);
    expect(overlay.view().peek).toBe('closed');
  });

  it('closes a hover-opened Peek the user clicked into', () => {
    const { overlay } = openPeek();
    overlay.dispatch({ type: 'peekFocused' });

    overlay.dispatch({ type: 'hotkeyPressed' });

    expect(overlay.view().peek).toBe('closed');
  });

  it('summons a hover-opened Peek when pressed on the last moment of the close grace', () => {
    const { clock, overlay } = openPeek();
    overlay.dispatch({ type: 'indicatorLeft' });
    overlay.dispatch({ type: 'hotZoneLeft' });
    clock.advance(PEEK_CLOSE_GRACE_MS - 1);
    overlay.dispatch({ type: 'tick' });

    summon(overlay);
    clock.advance(1);
    overlay.dispatch({ type: 'tick' });
    expect(overlay.view().peek).toBe('open-focused');
    settle(clock, overlay);

    expect(overlay.view().peek).toBe('open-focused');
  });

  it('closes on a second press with a draft unsent, and the draft still holds it on the next hover-open', () => {
    const { clock, overlay } = hiddenOverlay();
    summon(overlay);
    overlay.dispatch({ type: 'draftChanged', empty: false });

    overlay.dispatch({ type: 'hotkeyPressed' });
    expect(overlay.view().peek).toBe('closed');

    overlay.dispatch({ type: 'hotZoneEntered' });
    overlay.dispatch({ type: 'indicatorEntered' });
    clock.advance(PEEK_OPEN_DELAY_MS);
    overlay.dispatch({ type: 'tick' });
    overlay.dispatch({ type: 'indicatorLeft' });
    overlay.dispatch({ type: 'hotZoneLeft' });
    settle(clock, overlay);
    expect(overlay.view().peek).toBe('open-unfocused');
  });

  it('takes over a pending hover-open and the Done card', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'done', 'Fixed it'));
    overlay.dispatch({ type: 'indicatorEntered' });

    overlay.dispatch({ type: 'hotkeyPressed' });
    expect(overlay.view().card).toBeNull();
    overlay.dispatch({ type: 'hotkeyPressed' });
    clock.advance(PEEK_OPEN_DELAY_MS);
    overlay.dispatch({ type: 'tick' });

    expect(overlay.view().peek).toBe('closed');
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

/** A Status event from a Code session's hooks, named after its id. */
function status(id: string, status: Status, preview: string | null = null): { type: 'status' } & StatusEvent {
  return { type: 'status', id, name: `Code session ${id}`, status, preview };
}

/** Moves the clock `ms` on and lets the overlay see it. */
function after(clock: FakeClock, overlay: Overlay, ms: number) {
  clock.advance(ms);
  overlay.dispatch({ type: 'tick' });
}

describe('Status', () => {
  it('starts Idle with no card', () => {
    const view = createOverlay(fakeClock()).view();

    expect(view.status).toBe('idle');
    expect(view.card).toBeNull();
  });

  it('keeps a discovered Code session Idle and hidden', () => {
    const { overlay } = hiddenOverlay();

    overlay.dispatch(status('a', 'idle'));

    expect(overlay.view()).toMatchObject({ indicator: 'hidden', status: 'idle', card: null });
  });

  it('does not show the Indicator on its own while an Agent is Working', () => {
    const { clock, overlay } = hiddenOverlay();

    overlay.dispatch(status('a', 'working'));

    expect(overlay.view()).toMatchObject({ indicator: 'hidden', status: 'working', card: null });
    // The only wake-up is the Code session's expiry.
    expect(overlay.nextWakeAt()).toBe(clock.now() + CODE_SESSION_EXPIRY_MS);
  });

  it('shows Working (orange) when the pointer enters the hot zone', () => {
    const { overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'working'));

    overlay.dispatch({ type: 'hotZoneEntered' });

    expect(overlay.view()).toMatchObject({ indicator: 'visible', status: 'working' });
  });

  it('does not keep the start-up Indicator up any longer for Working', () => {
    const clock = fakeClock();
    const overlay = createOverlay(clock);
    clock.advance(1_000);
    overlay.dispatch(status('a', 'working'));

    after(clock, overlay, AUTO_HIDE_MS - 1_000);

    expect(overlay.view().indicator).toBe('hidden');
  });

  it('shows the Indicator in Done with a card naming the Code session and previewing its reply', () => {
    const { overlay } = hiddenOverlay();

    overlay.dispatch(status('a', 'done', 'All tests pass.'));

    expect(overlay.view()).toMatchObject({
      indicator: 'visible',
      status: 'done',
      card: { name: 'Code session a', preview: 'All tests pass.' },
    });
  });

  it('shows a card with just the name when the reply has no preview', () => {
    const { overlay } = hiddenOverlay();

    overlay.dispatch(status('a', 'done'));

    expect(overlay.view().card).toEqual({ name: 'Code session a', preview: null });
  });

  it('keeps the card and the Indicator up for about 5 s, then hides both', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'done', 'All tests pass.'));

    expect(overlay.nextWakeAt()).toBe(clock.now() + CARD_MS);
    after(clock, overlay, CARD_MS - 1);
    expect(overlay.view()).toMatchObject({ indicator: 'visible', card: { name: 'Code session a' } });

    after(clock, overlay, 1);
    expect(overlay.view()).toMatchObject({ indicator: 'hidden', card: null, status: 'done' });
    expect(CARD_MS).toBeGreaterThanOrEqual(4_000);
    expect(CARD_MS).toBeLessThanOrEqual(6_000);
  });

  it('keeps the Indicator after the card while the pointer is in the hot zone', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch({ type: 'hotZoneEntered' });
    overlay.dispatch(status('a', 'done', 'All tests pass.'));

    after(clock, overlay, CARD_MS);

    expect(overlay.view()).toMatchObject({ indicator: 'visible', card: null, status: 'done' });
  });

  it('shows the latest reply when a second Code session finishes, for a fresh 5 s', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'done', 'First.'));
    clock.advance(3_000);

    overlay.dispatch(status('b', 'done', 'Second.'));
    after(clock, overlay, CARD_MS - 1);

    expect(overlay.view().card).toEqual({ name: 'Code session b', preview: 'Second.' });
  });

  it('shows the Indicator in Needs approval (blue), then hides it on the usual schedule', () => {
    const { clock, overlay } = hiddenOverlay();

    overlay.dispatch(status('a', 'needs-approval'));
    expect(overlay.view()).toMatchObject({ indicator: 'visible', status: 'needs-approval', card: null });

    after(clock, overlay, AUTO_HIDE_MS - 1);
    expect(overlay.view().indicator).toBe('visible');
    after(clock, overlay, 1);
    expect(overlay.view()).toMatchObject({ indicator: 'hidden', status: 'needs-approval' });
  });

  it('shows Needs approval for its full time even when the Indicator was about to hide', () => {
    const clock = fakeClock();
    const overlay = createOverlay(clock);
    clock.advance(AUTO_HIDE_MS - 1);

    overlay.dispatch(status('a', 'needs-approval'));
    after(clock, overlay, AUTO_HIDE_MS - 1);

    expect(overlay.view().indicator).toBe('visible');
  });

  it.each([
    [['working', 'idle'], 'working'],
    [['done', 'working'], 'done'],
    [['needs-approval', 'done'], 'needs-approval'],
    [['needs-approval', 'working', 'done', 'idle'], 'needs-approval'],
  ] as [Status[], Status][])('shows the most important Status across Code sessions: %j -> %s, in either order', (statuses, shown) => {
    for (const order of [statuses, [...statuses].reverse()]) {
      const { overlay } = hiddenOverlay();
      // One Code session per Status, each named after it.
      order.forEach((s) => overlay.dispatch(status(s, s)));

      expect(overlay.view().status).toBe(shown);
    }
  });

  it("follows a Code session's latest Status, not its most important one", () => {
    const { overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'needs-approval'));
    overlay.dispatch(status('a', 'done', 'Finished.'));
    expect(overlay.view().status).toBe('done');

    overlay.dispatch(status('a', 'working'));
    expect(overlay.view().status).toBe('working');
  });

  it('keeps the card for a finished Code session while another one Needs approval', () => {
    const { overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'done', 'Finished.'));

    overlay.dispatch(status('b', 'needs-approval'));

    expect(overlay.view()).toMatchObject({ status: 'needs-approval', card: { name: 'Code session a' } });
  });

  it('keeps the card when the same Code session starts Working again', () => {
    const { overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'done', 'Finished.'));

    overlay.dispatch(status('a', 'working'));

    expect(overlay.view()).toMatchObject({ indicator: 'visible', status: 'working', card: { name: 'Code session a' } });
  });

  it('dismisses the card when the Peek opens', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'done', 'Finished.'));
    overlay.dispatch({ type: 'hotZoneEntered' });
    overlay.dispatch({ type: 'indicatorEntered' });

    after(clock, overlay, PEEK_OPEN_DELAY_MS);

    // Opening the Peek reads nothing: only opening the session does (#60).
    expect(overlay.view()).toMatchObject({ peek: 'open-unfocused', card: null, status: 'done' });
  });

  it('forgets a Code session that ended, so its Status no longer colors the dots', () => {
    const { overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'needs-approval'));
    overlay.dispatch(status('b', 'working'));

    overlay.dispatch({ type: 'codeSessionEnded', id: 'a' });
    expect(overlay.view().status).toBe('working');

    overlay.dispatch({ type: 'codeSessionEnded', id: 'b' });
    expect(overlay.view().status).toBe('idle');
  });

  it('ignores the end of a Code session it never heard of', () => {
    const { overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'done', 'Finished.'));

    overlay.dispatch({ type: 'codeSessionEnded', id: 'unknown' });

    expect(overlay.view()).toMatchObject({ status: 'done', card: { name: 'Code session a' } });
  });

  it('keeps an unread Done when its session ends, until it is read', () => {
    const { overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'done', 'Finished.'));

    overlay.dispatch({ type: 'codeSessionEnded', id: 'a' });
    expect(overlay.view()).toMatchObject({ status: 'done', statuses: { a: 'done' } });

    overlay.dispatch({ type: 'sessionRead', id: 'a' });
    expect(overlay.view()).toMatchObject({ status: 'idle', statuses: {} });
  });

  it('tracks a Code session again when it reports after ending', () => {
    const { overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'working'));
    overlay.dispatch({ type: 'codeSessionEnded', id: 'a' });

    overlay.dispatch(status('a', 'working'));

    expect(overlay.view().status).toBe('working');
  });

  it('forgets a Code session after 30 minutes with no hook event, e.g. one closed while an Approval waits', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'needs-approval'));

    expect(overlay.nextWakeAt()).toBe(clock.now() + AUTO_HIDE_MS);
    after(clock, overlay, AUTO_HIDE_MS);
    expect(overlay.nextWakeAt()).toBe(clock.now() + 30 * 60_000 - AUTO_HIDE_MS);
    after(clock, overlay, 30 * 60_000 - AUTO_HIDE_MS - 1_000);
    expect(overlay.view().status).toBe('needs-approval');

    after(clock, overlay, 1_000);
    expect(overlay.view().status).toBe('idle');
    expect(overlay.nextWakeAt()).toBeNull();
    expect(CODE_SESSION_EXPIRY_MS).toBe(30 * 60_000);
  });

  it('restarts the 30 minutes on each hook event from that Code session', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'working'));
    clock.advance(20 * 60_000);
    overlay.dispatch(status('a', 'needs-approval'));

    after(clock, overlay, 30 * 60_000 - 1);
    expect(overlay.view().status).toBe('needs-approval');

    after(clock, overlay, 1);
    expect(overlay.view().status).toBe('idle');
  });

  it('forgets only the silent Code session, and the dots show the next most important Status', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'needs-approval'));
    clock.advance(10 * 60_000);
    overlay.dispatch(status('b', 'working'));
    clock.advance(10 * 60_000);
    overlay.dispatch(status('c', 'done', 'Finished.'));

    after(clock, overlay, 10 * 60_000);
    expect(overlay.view().status).toBe('done');
    expect(overlay.view().statuses).toEqual({ b: 'working', c: 'done' });

    after(clock, overlay, 10 * 60_000);
    expect(overlay.view().statuses).toEqual({ c: 'done' });
  });

  it('keeps a Done until it is read, however long: the reply is still there to read', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'done', 'Finished.'));

    after(clock, overlay, 3 * CODE_SESSION_EXPIRY_MS);

    expect(overlay.view()).toMatchObject({ status: 'done', statuses: { a: 'done' } });
    expect(overlay.nextWakeAt()).toBeNull();
  });

  it('shows no card for a reply that finishes while the Peek is open', () => {
    const { overlay } = openPeek();

    overlay.dispatch(status('a', 'done', 'Finished.'));

    expect(overlay.view()).toMatchObject({ card: null, status: 'done' });
  });

  describe('Code session cap', () => {
    it('keeps 64 Code sessions and evicts the one heard from least recently', () => {
      const { clock, overlay } = hiddenOverlay();
      overlay.dispatch(status('s0', 'needs-approval'));
      for (let i = 1; i <= MAX_CODE_SESSIONS; i++) {
        clock.advance(1);
        overlay.dispatch(status(`s${i}`, 'working'));
      }

      // s0 was the oldest of 65, so it is gone; the other 64 still count.
      expect(MAX_CODE_SESSIONS).toBe(64);
      expect(overlay.view().status).toBe('working');
      for (let i = 1; i <= MAX_CODE_SESSIONS; i++) overlay.dispatch({ type: 'codeSessionEnded', id: `s${i}` });
      expect(overlay.view().status).toBe('idle');
    });

    it('evicts the oldest entry that is not an unread Done, however old the Dones are (#91 ruling)', () => {
      const { clock, overlay } = hiddenOverlay();
      overlay.dispatch(status('done-0', 'done', 'Oldest reply.'));
      overlay.dispatch(status('done-1', 'done', 'Next reply.'));
      for (let i = 2; i < MAX_CODE_SESSIONS; i++) {
        clock.advance(1);
        overlay.dispatch(status(`s${i}`, 'working'));
      }

      overlay.dispatch(status('new', 'working')); // The 65th: s2, the oldest Working, goes.

      expect(overlay.view().statuses).toMatchObject({ 'done-0': 'done', 'done-1': 'done', new: 'working' });
      expect(overlay.view().statuses).not.toHaveProperty('s2');
      expect(Object.keys(overlay.view().statuses)).toHaveLength(MAX_CODE_SESSIONS);
    });

    it('keeps every unread Done when all are Done: the newest arrival goes instead, unless it is a Done too', () => {
      const { overlay } = hiddenOverlay();
      for (let i = 0; i < MAX_CODE_SESSIONS; i++) overlay.dispatch(status(`d${i}`, 'done', 'Reply.'));

      overlay.dispatch(status('new', 'working'));
      expect(overlay.view().statuses).not.toHaveProperty('new');
      expect(Object.keys(overlay.view().statuses)).toHaveLength(MAX_CODE_SESSIONS);

      overlay.dispatch(status('newer', 'done', 'Reply.')); // Only Dones can go: the oldest of them does.
      expect(overlay.view().statuses).toMatchObject({ newer: 'done' });
      expect(overlay.view().statuses).not.toHaveProperty('d0');
    });

    it('lets a Done the list does not hold go first: it is forgotten after 30 minutes anyway', () => {
      const { clock, overlay } = hiddenOverlay();
      overlay.dispatch(transcripts(file(clock, 'listed', false)));
      for (let i = 0; i < MAX_CODE_SESSIONS; i++) overlay.dispatch(status(`made-up-${i}`, 'done', 'Reply.'));

      overlay.dispatch(status('new', 'working'));

      expect(overlay.view().statuses).toMatchObject({ new: 'working' });
      expect(overlay.view().statuses).not.toHaveProperty('made-up-0');
    });

    it('counts a repeat event as recent, so the quiet session is the one evicted', () => {
      const { overlay } = hiddenOverlay();
      overlay.dispatch(status('s0', 'needs-approval'));
      for (let i = 1; i < MAX_CODE_SESSIONS; i++) overlay.dispatch(status(`s${i}`, 'working'));
      overlay.dispatch(status('s0', 'needs-approval'));

      overlay.dispatch(status('new', 'working'));

      expect(overlay.view().status).toBe('needs-approval');
      overlay.dispatch({ type: 'codeSessionEnded', id: 's0' });
      // s1 was evicted in s0's place, so 63 of the others remain.
      for (let i = 2; i < MAX_CODE_SESSIONS; i++) overlay.dispatch({ type: 'codeSessionEnded', id: `s${i}` });
      overlay.dispatch({ type: 'codeSessionEnded', id: 'new' });
      expect(overlay.view().status).toBe('idle');
    });

    it('survives a flood of distinct ids without a RangeError', () => {
      const { clock, overlay } = hiddenOverlay();

      for (let i = 0; i < 150_000; i++) overlay.dispatch(status(`flood-${i}`, 'working'));

      expect(overlay.view().status).toBe('working');
      expect(overlay.nextWakeAt()).not.toBeNull();
      after(clock, overlay, CODE_SESSION_EXPIRY_MS);
      expect(overlay.view().status).toBe('idle');
    });
  });
});

/** Hovers the Indicator until the Peek opens; the pointer stays on it. */
function hoverOpen(clock: FakeClock, overlay: Overlay) {
  overlay.dispatch({ type: 'hotZoneEntered' });
  overlay.dispatch({ type: 'indicatorEntered' });
  after(clock, overlay, PEEK_OPEN_DELAY_MS);
}

/** Moves the pointer off the overlay and lets the open Peek close. */
function leave(clock: FakeClock, overlay: Overlay) {
  overlay.dispatch({ type: 'indicatorLeft' });
  overlay.dispatch({ type: 'hotZoneLeft' });
  after(clock, overlay, PEEK_CLOSE_GRACE_MS);
}

const read = (id: string) => ({ type: 'sessionRead', id }) as const;

describe('Reading a Done (#60: opening a Done session reads it)', () => {
  it('reads a Done when its session is opened: the dots and its row go back to Idle', () => {
    const { overlay } = openPeek();
    overlay.dispatch(status('a', 'done', 'Finished.'));
    expect(overlay.view()).toMatchObject({ status: 'done', statuses: { a: 'done' } });

    overlay.dispatch(read('a'));

    expect(overlay.view()).toMatchObject({ status: 'idle', statuses: {} });
  });

  it('reads only the session opened', () => {
    const { overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'done', 'First.'));
    overlay.dispatch(status('b', 'done', 'Second.'));

    overlay.dispatch(read('a'));

    expect(overlay.view()).toMatchObject({ status: 'done', statuses: { b: 'done' } });
  });

  it.each(['working', 'needs-approval', 'idle'] as Status[])('changes nothing when the session opened is %s', (s) => {
    const { overlay } = hiddenOverlay();
    overlay.dispatch(status('a', s));

    overlay.dispatch(read('a'));

    expect(overlay.view().status).toBe(s);
  });

  it('ignores opening a session it never heard of', () => {
    const { overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'done'));

    overlay.dispatch(read('unknown'));

    expect(overlay.view().statuses).toEqual({ a: 'done' });
  });

  it('keeps a Done that arrives while the Peek shows the list, with no card, through the Peek closing, until it is opened', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch({ type: 'hotkeyPressed' });

    overlay.dispatch(status('b', 'done', 'Finished.'));
    expect(overlay.view()).toMatchObject({ status: 'done', card: null });
    overlay.dispatch({ type: 'escPressed' });
    after(clock, overlay, AUTO_HIDE_MS);
    expect(overlay.view()).toMatchObject({ peek: 'closed', status: 'done' });

    hoverOpen(clock, overlay);
    expect(overlay.view().status).toBe('done'); // Opening the Peek alone reads nothing: the list shows it.
    overlay.dispatch(read('b'));
    expect(overlay.view().status).toBe('idle');
  });

  it('keeps a Done after the Peek opens from its card and closes without the session being opened', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'done', 'Finished.'));

    hoverOpen(clock, overlay);
    overlay.dispatch({ type: 'escPressed' });

    expect(overlay.view()).toMatchObject({ peek: 'closed', status: 'done', card: null });
  });

  it('stays read after the Peek closes, and a new reply is Done again', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'done', 'First.'));
    hoverOpen(clock, overlay);
    overlay.dispatch(read('a'));
    leave(clock, overlay);
    expect(overlay.view()).toMatchObject({ peek: 'closed', status: 'idle' });

    overlay.dispatch(status('a', 'working'));
    overlay.dispatch(status('a', 'done', 'Second.'));

    expect(overlay.view()).toMatchObject({ status: 'done', card: { name: 'Code session a', preview: 'Second.' } });
  });

  it("forgets a read session 30 minutes after its last hook event, as any other that isn't Done", () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'done'));
    overlay.dispatch(read('a'));

    expect(overlay.nextWakeAt()).not.toBeNull();
    after(clock, overlay, CODE_SESSION_EXPIRY_MS);
    expect(overlay.nextWakeAt()).toBeNull();
  });
});

describe("Opening on the Done card's session (#60)", () => {
  it("opens the Peek on the card's session when the card is hovered", () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'done', 'Finished.'));

    hoverOpen(clock, overlay);

    expect(overlay.view()).toMatchObject({ peek: 'open-unfocused', peekSession: 'a', card: null });
  });

  it("opens the Peek at once on the card's session when the card is clicked, without taking focus", () => {
    const { overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'done', 'Finished.'));
    overlay.dispatch({ type: 'hotZoneEntered' });
    overlay.dispatch({ type: 'indicatorEntered' });

    overlay.dispatch({ type: 'cardClicked' });

    expect(overlay.view()).toMatchObject({ peek: 'open-unfocused', peekSession: 'a', card: null });
  });

  it('keeps the clicked-open Peek while the pointer is on the card, and closes it once the pointer leaves', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'done'));
    overlay.dispatch({ type: 'hotZoneEntered' });
    overlay.dispatch({ type: 'indicatorEntered' });
    overlay.dispatch({ type: 'cardClicked' });

    settle(clock, overlay);
    expect(overlay.view().peek).toBe('open-unfocused');
    leave(clock, overlay);
    expect(overlay.view()).toMatchObject({ peek: 'closed', peekSession: null });
  });

  it('ignores a click once the card has gone', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'done'));
    after(clock, overlay, CARD_MS);

    overlay.dispatch({ type: 'cardClicked' });

    expect(overlay.view()).toMatchObject({ peek: 'closed', peekSession: null });
  });

  it('opens on the Session list from the dots, once the card has gone', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'done'));
    after(clock, overlay, CARD_MS);

    hoverOpen(clock, overlay);

    expect(overlay.view()).toMatchObject({ peek: 'open-unfocused', peekSession: null, status: 'done' });
  });

  it("opens on the card's session from the hotkey too", () => {
    const { overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'done'));

    overlay.dispatch({ type: 'hotkeyPressed' });

    expect(overlay.view()).toMatchObject({ peekSession: 'a', card: null });
  });

  it('opens on the session of the newest card, even when another Needs approval', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(status('ask', 'needs-approval'));
    overlay.dispatch(status('a', 'done'));

    hoverOpen(clock, overlay);

    expect(overlay.view()).toMatchObject({ peekSession: 'a', status: 'needs-approval' });
  });

  it('does not move an open Peek: the hotkey on a hovered-open Peek keeps its session', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'done'));
    hoverOpen(clock, overlay);
    overlay.dispatch(status('b', 'done'));

    overlay.dispatch({ type: 'hotkeyPressed' });

    expect(overlay.view()).toMatchObject({ peekSession: 'a', card: null });
  });

  it('keeps an unsent draft: a held Peek reopens where it was, not on a newer card', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch({ type: 'draftChanged', empty: false });
    overlay.dispatch(status('a', 'done'));

    hoverOpen(clock, overlay);

    expect(overlay.view()).toMatchObject({ peek: 'open-unfocused', peekSession: null });
  });

  it.each([
    ['Esc', { type: 'escPressed' }],
    ['an edge move', { type: 'edgeChanged' }],
  ] as const)('forgets the session once the Peek closes on %s', (_name, event) => {
    const { overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'done'));
    overlay.dispatch({ type: 'hotkeyPressed' });

    overlay.dispatch(event);

    expect(overlay.view()).toMatchObject({ peek: 'closed', peekSession: null });
  });
});

/** What session `id`'s transcript file says, written `ago` ms before now on `clock`. */
function file(clock: FakeClock, id: string, replying: boolean | null, ago = 0, preview: string | null = null, interrupted = false): TranscriptStatus {
  return { id, name: `project-${id}`, replying, interrupted, preview, lastActivity: clock.now() - ago };
}

const transcripts = (...sessions: TranscriptStatus[]) => ({ type: 'transcripts', sessions }) as const;

describe('transcriptStatus: a listed session as the overlay reads it (#60)', () => {
  const WALL_NOW = 1_765_000_000_000;
  const summary = { id: 's', title: 'Fix the tabs', project: 'terminal-sessions', replying: true, interrupted: false, preview: 'Done.', lastActivity: WALL_NOW - 31 * 60_000 };

  it("moves its last activity from the wall clock to the overlay's, keeping how long ago it was", () => {
    expect(transcriptStatus(summary, WALL_NOW, 5_000_000)).toEqual({ id: 's', name: 'terminal-sessions', replying: true, interrupted: false, preview: 'Done.', lastActivity: 5_000_000 - 31 * 60_000 });
  });

  it('names it by its project, else its title', () => {
    expect(transcriptStatus({ ...summary, project: null }, WALL_NOW, 0).name).toBe('Fix the tabs');
  });

  it('reads a turn left mid-way 31 min ago as Idle, and one 29 min ago as Working, whatever the clocks read', () => {
    for (const clockNow of [0, 5_000_000, 1e12]) {
      const { clock, overlay } = hiddenOverlay();
      clock.advance(clockNow - clock.now());
      overlay.dispatch(transcripts(transcriptStatus(summary, WALL_NOW, clock.now())));
      expect(overlay.view().status).toBe('idle');

      overlay.dispatch(transcripts(transcriptStatus({ ...summary, lastActivity: WALL_NOW - 29 * 60_000 }, WALL_NOW, clock.now())));
      expect(overlay.view().status).toBe('working');
    }
  });
});

describe('Status from transcript files, for sessions no hook reports (#60)', () => {
  it('shows a session whose file is mid-turn as Working, without showing the Indicator', () => {
    const { clock, overlay } = hiddenOverlay();

    overlay.dispatch(transcripts(file(clock, 't', true)));

    expect(overlay.view()).toMatchObject({ indicator: 'hidden', status: 'working', statuses: { t: 'working' } });
  });

  it('turns Working into Done with a card previewing the reply once the file shows the turn ended', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(transcripts(file(clock, 't', true)));
    clock.advance(60_000);

    overlay.dispatch(transcripts(file(clock, 't', false, 0, 'All 38 tests pass.')));

    expect(overlay.view()).toMatchObject({
      indicator: 'visible',
      status: 'done',
      statuses: { t: 'done' },
      card: { name: 'project-t', preview: 'All 38 tests pass.' },
    });
  });

  it('lets a Working turn the user interrupted go Idle with no Done card: it ended with no reply (#133)', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(transcripts(file(clock, 't', true)));
    clock.advance(60_000);

    overlay.dispatch(transcripts(file(clock, 't', false, 0, null, true)));

    expect(overlay.view()).toMatchObject({ status: 'idle', card: null, indicator: 'hidden' });
    expect(overlay.view().statuses.t).not.toBe('done');
  });

  it('keeps a turn that ended before the app saw it Working Idle: old news, no card', () => {
    const { clock, overlay } = hiddenOverlay();

    overlay.dispatch(transcripts(file(clock, 'old', false, 0, 'Done long ago.')));

    expect(overlay.view()).toMatchObject({ status: 'idle', statuses: {}, card: null, indicator: 'hidden' });
  });

  it('counts a mid-turn file as Working until 30 minutes after its last write, then Idle', () => {
    const { clock, overlay } = hiddenOverlay();

    overlay.dispatch(transcripts(file(clock, 'stale', true, CODE_SESSION_EXPIRY_MS), file(clock, 'fresh', true, CODE_SESSION_EXPIRY_MS - 1)));

    expect(overlay.view().statuses).toEqual({ fresh: 'working' });
    expect(overlay.nextWakeAt()).toBe(clock.now() + 1);
    after(clock, overlay, 1);
    expect(overlay.view()).toMatchObject({ status: 'idle', statuses: {} });
  });

  it('restarts the 30 minutes on each write, and a stale Working ends with no card', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(transcripts(file(clock, 't', true)));
    clock.advance(20 * 60_000);
    overlay.dispatch(transcripts(file(clock, 't', true)));

    after(clock, overlay, CODE_SESSION_EXPIRY_MS - 1);
    expect(overlay.view().status).toBe('working');
    after(clock, overlay, 1);
    expect(overlay.view()).toMatchObject({ status: 'idle', card: null });
    // The file shows the turn ended after all: too late to be news.
    overlay.dispatch(transcripts(file(clock, 't', false)));
    expect(overlay.view()).toMatchObject({ status: 'idle', card: null });
  });

  it("lets hooks win: a session its hooks report ignores its file, so there is one card, and Needs approval isn't lost", () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(status('h', 'needs-approval'));

    overlay.dispatch(transcripts(file(clock, 'h', true)));
    expect(overlay.view().statuses).toEqual({ h: 'needs-approval' });

    overlay.dispatch(status('h', 'done', 'From the hook.'));
    after(clock, overlay, CARD_MS);
    overlay.dispatch(transcripts(file(clock, 'h', false, 0, 'From the file.')));
    expect(overlay.view()).toMatchObject({ statuses: { h: 'done' }, card: null });
  });

  it('hands a session to its hooks as soon as one reports it', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(transcripts(file(clock, 'h', true)));

    overlay.dispatch(status('h', 'needs-approval'));
    overlay.dispatch(transcripts(file(clock, 'h', true)));

    expect(overlay.view().statuses).toEqual({ h: 'needs-approval' });
  });

  it("doesn't bring back a read Done from a file that is still catching up with the hooks", () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(status('h', 'working'));
    overlay.dispatch(status('h', 'done', 'Finished.'));
    overlay.dispatch(read('h'));

    overlay.dispatch(transcripts(file(clock, 'h', true)));
    overlay.dispatch(transcripts(file(clock, 'h', false, 0, 'Finished.')));

    expect(overlay.view()).toMatchObject({ status: 'idle', statuses: {} });
  });

  it("takes a session's Status from its file again once its hooks have been silent 30 minutes", () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(status('h', 'working'));
    after(clock, overlay, CODE_SESSION_EXPIRY_MS);

    overlay.dispatch(transcripts(file(clock, 'h', true)));

    expect(overlay.view().statuses).toEqual({ h: 'working' });
  });

  it('keeps a read Done from a file read, while the file still shows the same ended turn; the next turn counts again', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(transcripts(file(clock, 't', true)));
    overlay.dispatch(transcripts(file(clock, 't', false)));
    overlay.dispatch(read('t'));

    overlay.dispatch(transcripts(file(clock, 't', false)));
    expect(overlay.view().status).toBe('idle');

    overlay.dispatch(transcripts(file(clock, 't', true)));
    overlay.dispatch(transcripts(file(clock, 't', false, 0, 'Again.')));
    expect(overlay.view()).toMatchObject({ status: 'done', card: { name: 'project-t', preview: 'Again.' } });
  });

  it('shows no card for a file Done while the Peek is open, but keeps it Done', () => {
    const { clock, overlay } = openPeek();
    overlay.dispatch(transcripts(file(clock, 't', true)));

    overlay.dispatch(transcripts(file(clock, 't', false)));

    expect(overlay.view()).toMatchObject({ status: 'done', card: null });
  });

  it("tracks nothing for a long list of quiet files, so they can't push a Done out past the cap", () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'done'));

    const quiet = Array.from({ length: MAX_CODE_SESSIONS * 3 }, (_, i) => file(clock, `q${i}`, i % 2 === 0, CODE_SESSION_EXPIRY_MS));
    overlay.dispatch(transcripts(...quiet));

    expect(overlay.view().statuses).toEqual({ a: 'done' });
  });

  it("keeps a session's Status when its newest line is over the read cap: no Done, no card mid-turn", () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(transcripts(file(clock, 't', true)));
    clock.advance(60_000);

    // A 300 KiB tool result as the newest line: the file can't say, and the turn is still going.
    overlay.dispatch(transcripts(file(clock, 't', null)));

    expect(overlay.view()).toMatchObject({ status: 'working', statuses: { t: 'working' }, card: null });
    overlay.dispatch(transcripts(file(clock, 't', false, 0, 'Finished.')));
    expect(overlay.view()).toMatchObject({ status: 'done', card: { preview: 'Finished.' } });
  });

  it('does not make an unknown file Status Working or Done on its own', () => {
    const { clock, overlay } = hiddenOverlay();

    overlay.dispatch(transcripts(file(clock, 'new', null)));

    expect(overlay.view()).toMatchObject({ status: 'idle', statuses: {}, card: null });
  });

  it('forgets a session whose file shows it Working once the session ends', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(transcripts(file(clock, 't', true)));

    overlay.dispatch({ type: 'codeSessionEnded', id: 't' });

    expect(overlay.view().statuses).toEqual({});
  });
  it("forgets a Done 30 minutes after the list stops holding its session, since it can't be opened to read it", () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(status('elsewhere', 'done'));
    overlay.dispatch(status('listed', 'done'));
    clock.advance(60_000);

    overlay.dispatch(transcripts(file(clock, 'listed', false)));
    after(clock, overlay, CODE_SESSION_EXPIRY_MS - 1);
    expect(overlay.view().statuses).toEqual({ elsewhere: 'done', listed: 'done' });
    after(clock, overlay, 1);

    expect(overlay.view().statuses).toEqual({ listed: 'done' });
  });

  it('forgets a Done heard for a session the list already left out, with no list read after', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(transcripts(file(clock, 'listed', false)));

    overlay.dispatch(status('elsewhere', 'done'));
    after(clock, overlay, CODE_SESSION_EXPIRY_MS);

    expect(overlay.view().statuses).toEqual({});
  });

  it('keeps a Done reported before its file was first listed, once the list holds it', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(status('new', 'done'));
    overlay.dispatch(transcripts());

    overlay.dispatch(transcripts(file(clock, 'new', false)));
    after(clock, overlay, 3 * CODE_SESSION_EXPIRY_MS);

    expect(overlay.view().statuses).toEqual({ new: 'done' });
  });
});

describe('Which Code sessions no process holds (#62)', () => {
  /** An overlay told that the SessionStart hook is in the Claude Code settings, so a session going held again is heard. */
  function hooked() {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch({ type: 'sessionStartHook', installed: true });
    return { clock, overlay };
  }
  const report = (id: string, status: Status): StatusEvent & { type: 'status' } => ({ type: 'status', id, name: id, status, preview: null });
  /** A process opening the session: its SessionStart hook. */
  const opened = (id: string): StatusEvent & { type: 'status' } => ({ ...report(id, 'idle'), opened: true });
  /** A session opened and then closed again, both heard. */
  function openAndEnd(overlay: ReturnType<typeof hooked>['overlay'], id: string) {
    overlay.dispatch(opened(id));
    overlay.dispatch({ type: 'codeSessionEnded', id });
  }

  it('releases a session whose SessionEnd follows a SessionStart heard under the current hooks', () => {
    const { overlay } = hooked();
    overlay.dispatch(opened('a'));
    overlay.dispatch(report('a', 'working'));
    overlay.dispatch(report('a', 'done'));

    overlay.dispatch({ type: 'codeSessionEnded', id: 'a' });

    expect(overlay.view().released).toEqual(['a']);
  });

  it('releases nothing for a SessionEnd with no SessionStart heard before it: whatever opened it may still hold it (fail closed)', () => {
    const { overlay } = hooked();
    overlay.dispatch(report('a', 'working'));
    overlay.dispatch({ type: 'codeSessionEnded', id: 'a' });
    overlay.dispatch({ type: 'codeSessionEnded', id: 'b' });

    expect(overlay.view().released).toEqual([]);
  });

  it('holds it again on any later hook event: a start, a prompt, a tool, an Approval, a reply', () => {
    for (const status of ['idle', 'working', 'needs-approval', 'done'] as const) {
      const { overlay } = hooked();
      openAndEnd(overlay, 'a');

      overlay.dispatch(report('a', status));

      expect(overlay.view().released).toEqual([]);
    }
  });

  it('releases nothing it has heard no hook event for, nor a session still running', () => {
    const { overlay } = hooked();
    overlay.dispatch(opened('a'));
    overlay.dispatch(report('a', 'working'));
    overlay.dispatch(report('b', 'done'));

    expect(overlay.view().released).toEqual([]);
  });

  it('counts nothing heard while the SessionStart hook was not installed, and forgets what it knew when the hooks change', () => {
    const { overlay } = hiddenOverlay();
    overlay.dispatch(opened('a'));
    overlay.dispatch({ type: 'codeSessionEnded', id: 'a' });
    expect(overlay.view().released).toEqual([]);

    // Installed later: that end was heard without its start, so `a` may have been opened again unheard.
    overlay.dispatch({ type: 'sessionStartHook', installed: true });
    expect(overlay.view().released).toEqual([]);

    openAndEnd(overlay, 'b');
    expect(overlay.view().released).toEqual(['b']);
    overlay.dispatch({ type: 'sessionStartHook', installed: false });
    overlay.dispatch({ type: 'sessionStartHook', installed: true });
    expect(overlay.view().released).toEqual([]);
  });

  it('says whether the SessionStart hook is installed, so the Peek can say why nothing can be replied to', () => {
    const { overlay } = hiddenOverlay();
    expect(overlay.view().startHooked).toBe(false);

    overlay.dispatch({ type: 'sessionStartHook', installed: true });
    expect(overlay.view().startHooked).toBe(true);
    overlay.dispatch({ type: 'sessionStartHook', installed: false });
    expect(overlay.view().startHooked).toBe(false);
  });

  it('holds a released session again when its file shows a turn under way: something with no hooks is writing to it', () => {
    const { clock, overlay } = hooked();
    openAndEnd(overlay, 'a');
    openAndEnd(overlay, 'b');
    const file = (id: string, replying: boolean | null): TranscriptStatus => ({ id, name: id, replying, interrupted: false, preview: null, lastActivity: clock.now() });

    overlay.dispatch({ type: 'transcripts', sessions: [file('a', true), file('b', false)] });

    expect(overlay.view().released).toEqual(['b']);
    overlay.dispatch({ type: 'transcripts', sessions: [file('b', null)] });
    expect(overlay.view().released).toEqual(['b']);
  });

  it(`keeps at most ${MAX_CODE_SESSIONS} released sessions, letting the one released longest ago go`, () => {
    const { overlay } = hooked();
    for (let i = 0; i <= MAX_CODE_SESSIONS; i++) openAndEnd(overlay, `s${i}`);

    const { released } = overlay.view();
    expect(released).toHaveLength(MAX_CODE_SESSIONS);
    expect(released).not.toContain('s0');
    expect(released).toContain(`s${MAX_CODE_SESSIONS}`);
  });

  it('keeps a session released through Peek opens and closes and the passing of time', () => {
    const { clock, overlay } = hooked();
    openAndEnd(overlay, 'a');
    overlay.dispatch({ type: 'hotkeyPressed' });
    overlay.dispatch({ type: 'escPressed' });
    clock.advance(CODE_SESSION_EXPIRY_MS * 2);
    overlay.dispatch({ type: 'tick' });

    expect(overlay.view().released).toEqual(['a']);
  });

  it("releases a session when the app's own reply process ends, however it ended, and drops the Working it left", () => {
    const { overlay } = hooked();
    openAndEnd(overlay, 'a');
    overlay.dispatch(opened('a')); // The reply's claude: its start, then its prompt, then killed (no SessionEnd).
    overlay.dispatch(report('a', 'working'));

    overlay.dispatch({ type: 'replyEnded', id: 'a', held: false });

    expect(overlay.view().released).toEqual(['a']);
    expect(overlay.view().statuses).toEqual({});
  });

  it('drops that Working but leaves the session held when another process opened it meanwhile', () => {
    const { overlay } = hooked();
    overlay.dispatch(opened('a'));
    overlay.dispatch(report('a', 'working'));

    overlay.dispatch({ type: 'replyEnded', id: 'a', held: true });

    expect(overlay.view().released).toEqual([]);
    expect(overlay.view().statuses).toEqual({});
    overlay.dispatch({ type: 'codeSessionEnded', id: 'a' }); // That other process ends: its start was heard.
    expect(overlay.view().released).toEqual(['a']);
  });

  it('reads a turn the ended process left unanswered in its file (a crash, #64) as over: not Working, and released', () => {
    const { clock, overlay } = hooked();
    overlay.dispatch(transcripts(file(clock, 'a', true)));
    expect(overlay.view().statuses).toEqual({ a: 'working' });
    clock.advance(1_000);

    overlay.dispatch({ type: 'replyEnded', id: 'a', held: false });
    clock.advance(1_000);
    overlay.dispatch(transcripts(file(clock, 'a', true, 2_000)));

    expect(overlay.view().statuses).toEqual({});
    expect(overlay.view().released).toEqual(['a']);
  });

  it('reads a turn stamped the very moment the process ended as over too', () => {
    const { clock, overlay } = hooked();
    overlay.dispatch({ type: 'replyEnded', id: 'a', held: false });

    overlay.dispatch(transcripts(file(clock, 'a', true)));

    expect(overlay.view().statuses).toEqual({});
    expect(overlay.view().released).toEqual(['a']);
  });

  it('reads it as over while the Peek is open on the list, too', () => {
    const { clock, overlay } = openPeek();
    overlay.dispatch({ type: 'sessionStartHook', installed: true });
    overlay.dispatch(transcripts(file(clock, 'a', true)));
    clock.advance(1_000);

    overlay.dispatch({ type: 'replyEnded', id: 'a', held: false });
    clock.advance(1_000);
    overlay.dispatch(transcripts(file(clock, 'a', true, 2_000)));

    expect(overlay.view().statuses).toEqual({});
    expect(overlay.view().released).toEqual(['a']);
    expect(overlay.view().peek).not.toBe('closed');
  });

  it(`remembers the ends of the newest ${MAX_CODE_SESSIONS} runs only: an older one's unanswered turn reads as Working again`, () => {
    const { clock, overlay } = hooked();
    const ids = Array.from({ length: MAX_CODE_SESSIONS + 1 }, (_, n) => `s${n}`);
    for (const id of ids) {
      overlay.dispatch({ type: 'replyEnded', id, held: false });
      clock.advance(1);
    }

    overlay.dispatch(transcripts(...ids.map((id) => file(clock, id, true, 10_000))));

    expect(overlay.view().statuses).toEqual({ s0: 'working' });
  });

  it('reads a turn written after the process ended as Working again: some other process runs it', () => {
    const { clock, overlay } = hooked();
    overlay.dispatch({ type: 'replyEnded', id: 'a', held: false });
    clock.advance(1_000);

    overlay.dispatch(transcripts(file(clock, 'a', true)));

    expect(overlay.view().statuses).toEqual({ a: 'working' });
    expect(overlay.view().released).toEqual([]);
  });

  it('keeps an unread Done when the reply process ends', () => {
    const { overlay } = hooked();
    overlay.dispatch(opened('a'));
    overlay.dispatch(report('a', 'done'));

    overlay.dispatch({ type: 'replyEnded', id: 'a', held: false });

    expect(overlay.view().statuses).toEqual({ a: 'done' });
  });
});
