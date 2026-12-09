import { describe, expect, it } from 'vitest';
import type { OverlayEvent } from '../overlay/overlay';
import { createReplyHolds } from './reply-holds';

// Which hooks a reply's run heard, and whether another process still holds its session once the
// app's own claude has exited (#62). The reply's claude sends a SessionStart when it starts and a
// SessionEnd when it ends cleanly; killed or crashed, it sends no SessionEnd.
const start: OverlayEvent = { type: 'status', id: 'a', name: 'a', status: 'idle', preview: null, opened: true };
const prompt: OverlayEvent = { type: 'status', id: 'a', name: 'a', status: 'working', preview: null };
const end: OverlayEvent = { type: 'codeSessionEnded', id: 'a' };

/** A reply to `a` that heard `events`, then ended cleanly or not: whether `a` is still held. */
function heldAfter(events: OverlayEvent[], clean: boolean) {
  const holds = createReplyHolds();
  holds.start('a');
  events.forEach(holds.heard);
  return holds.end('a', clean);
}

describe('createReplyHolds (#62)', () => {
  it.each([
    ['its start, its prompt, then killed or crashed (no SessionEnd)', [start, prompt], false],
    ['its start, its prompt, its end', [start, prompt, end], true],
    ['no hook at all (it died at once)', [], false],
    ['its start, another process starting and ending, then killed', [start, prompt, start, end], false],
  ])('leaves nothing holding the session after %s', (_case, events, clean) => {
    expect(heldAfter(events, clean)).toBe(false);
  });

  it.each([
    ['its start, another start, its end', [start, start, end], true],
    ['its start, another start, then killed', [start, prompt, start], false],
    ['its start, another start, another end and its own, then a third start', [start, start, end, end, start], true],
  ])('leaves the session held after %s', (_case, events, clean) => {
    expect(heldAfter(events, clean)).toBe(true);
  });

  it('counts only hooks for sessions a reply runs for, and only while it runs', () => {
    const holds = createReplyHolds();
    holds.heard(start); // Before the reply.
    holds.start('a');
    holds.heard({ ...start, id: 'b' });
    expect(holds.running('a')).toBe(true);
    expect(holds.running('b')).toBe(false);

    expect(holds.end('a', false)).toBe(false);
    expect(holds.running('a')).toBe(false);
    holds.heard(start); // After it.
    holds.start('a');
    expect(holds.end('a', true)).toBe(false);
  });

  it('takes no SessionStart from a status that only says Idle', () => {
    expect(heldAfter([{ ...start, opened: undefined }, start, end], true)).toBe(false);
  });
});
