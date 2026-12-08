import { describe, expect, it } from 'vitest';
import {
  AUTO_HIDE_MS,
  CARD_MS,
  PEEK_CLOSE_GRACE_MS,
  PEEK_OPEN_DELAY_MS,
  CODE_SESSION_EXPIRY_MS,
  MAX_CODE_SESSIONS,
  createOverlay,
  type Clock,
  type Overlay,
  type Status,
  type StatusEvent,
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
  hoverOpen(clock, overlay);
  return { clock, overlay };
}

/** Lets every pending timed change run out. */
function settle(clock: FakeClock, overlay: Overlay) {
  after(clock, overlay, 10_000);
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

  it('closes the Peek when pressed again, and the Indicator hides on the usual schedule', () => {
    const { clock, overlay } = hiddenOverlay();
    summon(overlay);

    overlay.dispatch({ type: 'hotkeyPressed' });
    expect(overlay.view().peek).toBe('closed');

    clock.advance(AUTO_HIDE_MS - 1);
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
function status(id: string, status: Status, firstLine?: string): { type: 'status' } & StatusEvent {
  return { type: 'status', id, name: `Code session ${id}`, status, firstLine, source: 'hook' };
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

  it('shows the Indicator in Done with a card naming the Code session and the first line of its reply', () => {
    const { overlay } = hiddenOverlay();

    overlay.dispatch(status('a', 'done', 'All tests pass.'));

    expect(overlay.view()).toMatchObject({
      indicator: 'visible',
      status: 'done',
      card: { name: 'Code session a', firstLine: 'All tests pass.' },
    });
  });

  it('shows a card with just the name when the reply has no first line', () => {
    const { overlay } = hiddenOverlay();

    overlay.dispatch(status('a', 'done'));

    expect(overlay.view().card).toEqual({ name: 'Code session a' });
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

    expect(overlay.view().card).toEqual({ name: 'Code session b', firstLine: 'Second.' });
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

    expect(overlay.view()).toMatchObject({ peek: 'open-unfocused', card: null, status: 'idle' });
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
    overlay.dispatch(status('b', 'done', 'Finished.'));
    clock.advance(10 * 60_000);
    overlay.dispatch(status('c', 'working'));

    after(clock, overlay, 10 * 60_000);
    expect(overlay.view().status).toBe('done');

    after(clock, overlay, 10 * 60_000);
    expect(overlay.view().status).toBe('working');

    after(clock, overlay, 10 * 60_000);
    expect(overlay.view().status).toBe('idle');
  });

  it('does not expire a Chat, which reports from the page rather than hooks', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch({ ...status('chat', 'done'), source: 'page' });

    after(clock, overlay, CODE_SESSION_EXPIRY_MS);

    expect(overlay.view().status).toBe('done');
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

    it('does not evict Chats to make room for Code sessions', () => {
      const { overlay } = hiddenOverlay();
      overlay.dispatch({ ...status('chat', 'needs-approval'), source: 'page' });
      for (let i = 0; i <= MAX_CODE_SESSIONS; i++) overlay.dispatch(status(`s${i}`, 'working'));

      expect(overlay.view().status).toBe('needs-approval');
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

/** A Status event from a Chat or Code session the Peek can show at `page`. */
function statusOn(id: string, s: Status, page: string): { type: 'status' } & StatusEvent {
  return { ...status(id, s), page };
}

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

describe('Opening the right conversation (#8)', () => {
  it('opens the Peek on the page of the Code session whose Done card is up', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(statusOn('a', 'done', 'https://claude.ai/code'));

    hoverOpen(clock, overlay);

    expect(overlay.view()).toMatchObject({ peek: 'open-unfocused', peekPage: 'https://claude.ai/code' });
  });

  it('clears the Done it opened on, and the Indicator hides once the Peek closes', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(statusOn('a', 'done', 'https://claude.ai/code'));
    hoverOpen(clock, overlay);

    expect(overlay.view().status).toBe('idle');
    leave(clock, overlay);
    after(clock, overlay, AUTO_HIDE_MS);
    expect(overlay.view()).toMatchObject({ indicator: 'hidden', peek: 'closed', peekPage: null });
  });

  it('clears every Done shown on the page it opened on: one Code session list holds them all', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(statusOn('chat', 'done', 'https://claude.ai/chat/c'));
    overlay.dispatch(statusOn('a', 'done', 'https://claude.ai/code'));
    overlay.dispatch(statusOn('b', 'done', 'https://claude.ai/code'));

    hoverOpen(clock, overlay);
    expect(overlay.view().peekPage).toBe('https://claude.ai/code');
    leave(clock, overlay);

    // The Chat lives on a page of its own, so it is still unread.
    expect(overlay.view().status).toBe('done');
    hoverOpen(clock, overlay);
    expect(overlay.view()).toMatchObject({ peekPage: 'https://claude.ai/chat/c', status: 'idle' });
  });

  it('opens on the newest Done after its card has gone, from the Indicator', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(statusOn('a', 'done', 'https://claude.ai/chat/a'));
    overlay.dispatch(statusOn('b', 'done', 'https://claude.ai/chat/b'));
    after(clock, overlay, CARD_MS);

    hoverOpen(clock, overlay);

    expect(overlay.view()).toMatchObject({ peekPage: 'https://claude.ai/chat/b', status: 'done' });
    leave(clock, overlay);
    hoverOpen(clock, overlay);
    expect(overlay.view()).toMatchObject({ peekPage: 'https://claude.ai/chat/a', status: 'idle' });
  });

  it('opens on a Chat or Code session that Needs approval before one that is Done', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(statusOn('ask', 'needs-approval', 'https://claude.ai/chat/ask'));
    overlay.dispatch(statusOn('done', 'done', 'https://claude.ai/chat/done'));
    after(clock, overlay, CARD_MS);

    hoverOpen(clock, overlay);

    // Only reading a reply clears it; the Approval is answered in claude.ai, which its hooks report.
    expect(overlay.view()).toMatchObject({ peekPage: 'https://claude.ai/chat/ask', status: 'needs-approval' });
  });

  it('opens on the session whose card is up, even when another Needs approval', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(statusOn('ask', 'needs-approval', 'https://claude.ai/chat/ask'));
    overlay.dispatch(statusOn('done', 'done', 'https://claude.ai/chat/done'));

    hoverOpen(clock, overlay);

    expect(overlay.view()).toMatchObject({ peekPage: 'https://claude.ai/chat/done', status: 'needs-approval' });
  });

  it('stays on the page last viewed when nothing is new', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(statusOn('a', 'working', 'https://claude.ai/chat/a'));
    overlay.dispatch(statusOn('b', 'idle', 'https://claude.ai/chat/b'));

    hoverOpen(clock, overlay);

    expect(overlay.view()).toMatchObject({ peek: 'open-unfocused', peekPage: null });
  });

  it('stays on the page last viewed once the Done there has been read', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(statusOn('a', 'done', 'https://claude.ai/code'));
    hoverOpen(clock, overlay);
    leave(clock, overlay);

    hoverOpen(clock, overlay);

    expect(overlay.view().peekPage).toBeNull();
  });

  it('keeps an unsent draft: a held Peek reopens where it was and leaves the Done unread', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch({ type: 'draftChanged', empty: false });
    overlay.dispatch(statusOn('a', 'done', 'https://claude.ai/code'));

    hoverOpen(clock, overlay);

    expect(overlay.view()).toMatchObject({ peekPage: null, status: 'done' });
    overlay.dispatch({ type: 'escPressed' });
    hoverOpen(clock, overlay);
    expect(overlay.view()).toMatchObject({ peekPage: 'https://claude.ai/code', status: 'idle' });
  });

  it('opens on the new reply from the hotkey too', () => {
    const { overlay } = hiddenOverlay();
    overlay.dispatch(statusOn('a', 'done', 'https://claude.ai/code'));

    overlay.dispatch({ type: 'hotkeyPressed' });

    expect(overlay.view()).toMatchObject({ peekPage: 'https://claude.ai/code', status: 'idle' });
  });

  it('does not move an open Peek: the hotkey on a hovered-open Peek keeps its page and a newer Done', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(statusOn('a', 'done', 'https://claude.ai/chat/a'));
    hoverOpen(clock, overlay);
    overlay.dispatch(statusOn('b', 'done', 'https://claude.ai/chat/b'));

    overlay.dispatch({ type: 'hotkeyPressed' });

    expect(overlay.view()).toMatchObject({ peekPage: 'https://claude.ai/chat/a', status: 'done' });
  });

  it('opens a carded session with no page of its own on the Code session list, and reads its Done', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(status('a', 'done'));

    hoverOpen(clock, overlay);

    expect(overlay.view()).toMatchObject({ peekPage: 'https://claude.ai/code', status: 'idle' });
  });

  it('stays on the page last viewed when the carded Code session has ended', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(statusOn('a', 'done', 'https://claude.ai/code'));
    overlay.dispatch({ type: 'codeSessionEnded', id: 'a' });

    hoverOpen(clock, overlay);

    expect(overlay.view()).toMatchObject({ peek: 'open-unfocused', peekPage: null });
  });

  it('clears a Done that arrives for the page an open Peek shows', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(statusOn('a', 'done', 'https://claude.ai/code'));
    overlay.dispatch({ type: 'hotkeyPressed' });
    overlay.dispatch(statusOn('b', 'done', 'https://claude.ai/code'));

    expect(overlay.view()).toMatchObject({ peekPage: 'https://claude.ai/code', status: 'idle', card: null });
    overlay.dispatch({ type: 'escPressed' });
    hoverOpen(clock, overlay);
    expect(overlay.view().peekPage).toBeNull();
  });

  it('clears a page-less Done that arrives while the Peek shows the Code session list', () => {
    const { overlay } = hiddenOverlay();
    overlay.dispatch(statusOn('a', 'done', 'https://claude.ai/code'));
    overlay.dispatch({ type: 'hotkeyPressed' });

    overlay.dispatch(status('b', 'done'));

    expect(overlay.view().status).toBe('idle');
  });

  it('keeps a Done that arrives for another page than the open Peek shows', () => {
    const { overlay } = hiddenOverlay();
    overlay.dispatch(statusOn('a', 'done', 'https://claude.ai/chat/a'));
    overlay.dispatch({ type: 'hotkeyPressed' });

    overlay.dispatch(statusOn('b', 'done', 'https://claude.ai/chat/b'));

    expect(overlay.view().status).toBe('done');
  });

  it('leaves a Remote Control session Done on viewing the Code session list: its own page reads it', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(statusOn('rc', 'done', 'https://claude.ai/code/session_x'));
    overlay.dispatch(statusOn('a', 'done', 'https://claude.ai/code'));
    after(clock, overlay, CARD_MS);

    hoverOpen(clock, overlay);

    // The newest Done is /code; the older Remote Control one is on its own page.
    expect(overlay.view()).toMatchObject({ peekPage: 'https://claude.ai/code', status: 'done' });
    leave(clock, overlay);
    hoverOpen(clock, overlay);
    expect(overlay.view()).toMatchObject({ peekPage: 'https://claude.ai/code/session_x', status: 'idle' });
  });

  it('falls through to the newest Needs approval when the carded session has ended', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(statusOn('ask', 'needs-approval', 'https://claude.ai/chat/ask'));
    overlay.dispatch(statusOn('a', 'done', 'https://claude.ai/code'));
    overlay.dispatch({ type: 'codeSessionEnded', id: 'a' });

    hoverOpen(clock, overlay);

    expect(overlay.view()).toMatchObject({ peekPage: 'https://claude.ai/chat/ask', status: 'needs-approval' });
  });

  it('falls through to the newest Done when the carded session has ended and nothing Needs approval', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(statusOn('old', 'done', 'https://claude.ai/chat/old'));
    overlay.dispatch(statusOn('a', 'done', 'https://claude.ai/code'));
    overlay.dispatch({ type: 'codeSessionEnded', id: 'a' });

    hoverOpen(clock, overlay);

    expect(overlay.view().peekPage).toBe('https://claude.ai/chat/old');
  });

  it('falls through when the carded session was evicted past the cap', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(statusOn('first', 'done', 'https://claude.ai/code'));
    overlay.dispatch(statusOn('ask', 'needs-approval', 'https://claude.ai/chat/ask'));
    for (let i = 0; i < MAX_CODE_SESSIONS - 1; i++) overlay.dispatch(status(`s${i}`, 'working'));

    hoverOpen(clock, overlay);

    expect(overlay.view().peekPage).toBe('https://claude.ai/chat/ask');
  });

  it('does not open on a Code session that expires in the same tick as the hover', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch({ type: 'hotZoneEntered' });
    overlay.dispatch({ type: 'indicatorEntered' });
    overlay.dispatch(statusOn('a', 'done', 'https://claude.ai/code'));
    clock.advance(CODE_SESSION_EXPIRY_MS);
    overlay.dispatch({ type: 'tick' });

    expect(overlay.view()).toMatchObject({ peek: 'open-unfocused', peekPage: null, status: 'idle' });
  });

  it('skips a Needs approval session with no page for a Done that has one', () => {
    const { clock, overlay } = hiddenOverlay();
    overlay.dispatch(statusOn('done', 'done', 'https://claude.ai/chat/done'));
    overlay.dispatch(status('ask', 'needs-approval'));
    after(clock, overlay, CARD_MS);

    hoverOpen(clock, overlay);

    expect(overlay.view()).toMatchObject({ peekPage: 'https://claude.ai/chat/done', status: 'needs-approval' });
  });

  it('resets peekPage to null on Esc', () => {
    const { overlay } = hiddenOverlay();
    overlay.dispatch(statusOn('a', 'done', 'https://claude.ai/code'));
    overlay.dispatch({ type: 'hotkeyPressed' });
    expect(overlay.view().peekPage).toBe('https://claude.ai/code');

    overlay.dispatch({ type: 'escPressed' });

    expect(overlay.view()).toMatchObject({ peek: 'closed', peekPage: null });
  });

  it('resets peekPage to null when the Indicator moves to the other edge', () => {
    const { overlay } = hiddenOverlay();
    overlay.dispatch(statusOn('a', 'done', 'https://claude.ai/code'));
    overlay.dispatch({ type: 'hotkeyPressed' });

    overlay.dispatch({ type: 'edgeChanged' });

    expect(overlay.view()).toMatchObject({ peek: 'closed', peekPage: null });
  });

  describe('pages viewed inside the Peek', () => {
    const viewed = (page: string | null) => ({ type: 'pageViewed', page }) as const;

    it('reads a Done conversation the user goes to inside the open Peek', () => {
      const { clock, overlay } = hiddenOverlay();
      overlay.dispatch(statusOn('c', 'done', 'https://claude.ai/chat/c'));
      overlay.dispatch(statusOn('a', 'done', 'https://claude.ai/chat/a'));
      hoverOpen(clock, overlay);
      expect(overlay.view()).toMatchObject({ peekPage: 'https://claude.ai/chat/a', status: 'done' });

      overlay.dispatch(viewed('https://claude.ai/chat/c'));

      expect(overlay.view().status).toBe('idle');
    });

    it('reads a Done at once when it arrives for the page on screen, though the Peek opened with nothing new', () => {
      const { clock, overlay } = hiddenOverlay();
      overlay.dispatch(viewed('https://claude.ai/chat/c'));
      hoverOpen(clock, overlay);
      expect(overlay.view().peekPage).toBeNull();

      overlay.dispatch(statusOn('c', 'done', 'https://claude.ai/chat/c'));

      expect(overlay.view()).toMatchObject({ status: 'idle', card: null });
      leave(clock, overlay);
      after(clock, overlay, AUTO_HIDE_MS);
      expect(overlay.view()).toMatchObject({ indicator: 'hidden', status: 'idle' });
    });

    it('keeps a Done unread when it arrives for the page the Peek opened on after the user went elsewhere', () => {
      const { overlay } = hiddenOverlay();
      overlay.dispatch(statusOn('rc', 'done', 'https://claude.ai/code/session_a'));
      overlay.dispatch({ type: 'hotkeyPressed' });
      overlay.dispatch(viewed('https://claude.ai/chat/c'));

      overlay.dispatch(statusOn('rc', 'done', 'https://claude.ai/code/session_a'));

      expect(overlay.view()).toMatchObject({ peekPage: 'https://claude.ai/code/session_a', status: 'done' });
    });

    it('has no page on screen while the Peek shows one claudePage refuses, until an allowed page is back', () => {
      const { overlay } = hiddenOverlay();
      overlay.dispatch(viewed('https://claude.ai/code/session_a'));
      overlay.dispatch({ type: 'hotkeyPressed' });
      overlay.dispatch(viewed(null)); // /login or /settings: nothing allowed is on screen.
      overlay.dispatch({ type: 'hotkeyPressed' }); // Close,
      overlay.dispatch({ type: 'hotkeyPressed' }); // and reopen: still nothing on screen.

      overlay.dispatch(statusOn('rc', 'done', 'https://claude.ai/code/session_a'));
      expect(overlay.view().status).toBe('done');

      overlay.dispatch(viewed('https://claude.ai/code/session_a'));
      expect(overlay.view().status).toBe('idle');
    });

    it('reads page-less Code sessions on the Code session list, but not a Remote Control session', () => {
      const { overlay } = hiddenOverlay();
      overlay.dispatch(viewed('https://claude.ai/chat/c'));
      overlay.dispatch({ type: 'hotkeyPressed' });
      overlay.dispatch(statusOn('rc', 'done', 'https://claude.ai/code/session_x'));
      overlay.dispatch(status('plain', 'done'));

      overlay.dispatch(viewed('https://claude.ai/code'));
      expect(overlay.view().status).toBe('done'); // The Remote Control one is still unread.
      overlay.dispatch(viewed('https://claude.ai/code/session_x'));
      // Its own page reads only it, so the page-less one was read on the list.
      expect(overlay.view().status).toBe('idle');
    });

    it('reads nothing while the Peek is closed, but opening with nothing new reads what is on screen', () => {
      const { clock, overlay } = hiddenOverlay();
      overlay.dispatch(viewed('https://claude.ai/code'));
      // A page-less Code session is never a target once its card has gone; the list shows it.
      overlay.dispatch(status('plain', 'done'));
      after(clock, overlay, CARD_MS);
      expect(overlay.view().status).toBe('done');

      hoverOpen(clock, overlay);

      expect(overlay.view()).toMatchObject({ peekPage: null, status: 'idle' });
    });

    it('keeps a draft-held Peek on the page on screen, reading what is there', () => {
      const { clock, overlay } = hiddenOverlay();
      overlay.dispatch(viewed('https://claude.ai/chat/c'));
      overlay.dispatch({ type: 'draftChanged', empty: false });
      overlay.dispatch(statusOn('a', 'done', 'https://claude.ai/chat/a'));
      overlay.dispatch(statusOn('c', 'done', 'https://claude.ai/chat/c'));

      hoverOpen(clock, overlay);

      // The draft stays on Chat c, so its reply is read; Chat a's is still waiting.
      expect(overlay.view()).toMatchObject({ peekPage: null, status: 'done' });
      overlay.dispatch(viewed('https://claude.ai/chat/a'));
      expect(overlay.view().status).toBe('idle');
    });
  });
});
