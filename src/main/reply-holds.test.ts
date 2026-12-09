import { describe, expect, it } from 'vitest';
import type { OverlayEvent } from '../overlay/overlay';
import { createReplyHolds } from './reply-holds';

// Which hooks a reply's run heard, and whether another process still holds its session once the
// app's own claude has exited (#62). The reply's own hooks carry its send's marker; any other
// process's carry none.
const start: OverlayEvent = { type: 'status', id: 'a', name: 'a', status: 'idle', preview: null, opened: true };
const prompt: OverlayEvent = { type: 'status', id: 'a', name: 'a', status: 'working', preview: null };
const end: OverlayEvent = { type: 'codeSessionEnded', id: 'a' };
/** `event` as the reply with `marker` sent it. */
const own = (event: OverlayEvent, marker: string): OverlayEvent => ({ ...event, marker }) as OverlayEvent;

/** A reply to `a` that heard `events` (given its marker), then ended: whether `a` is still held. */
function heldAfter(events: (marker: string) => OverlayEvent[]) {
  const holds = createReplyHolds();
  const marker = holds.start('a');
  events(marker).forEach(holds.heard);
  return holds.end('a');
}

describe('createReplyHolds (#62)', () => {
  it('gives each send a marker of its own, 16 hex digits', () => {
    const holds = createReplyHolds();
    const first = holds.start('a');
    holds.end('a');
    const second = holds.start('a');
    expect(first).toMatch(/^[0-9a-f]{16}$/);
    expect(second).toMatch(/^[0-9a-f]{16}$/);
    expect(second).not.toBe(first);
  });

  it.each([
    ['its start, its prompt, its end', (m: string) => [own(start, m), own(prompt, m), own(end, m)]],
    ['its start, its prompt, then killed or crashed (no SessionEnd)', (m: string) => [own(start, m), own(prompt, m)]],
    ['no hook at all (it died at once)', () => []],
    ['another process starting and ending around its own start', (m: string) => [start, own(start, m), end]],
  ])('leaves nothing holding the session after %s', (_case, events) => {
    expect(heldAfter(events)).toBe(false);
  });

  it.each([
    // The race: its claude exits before it sends a SessionStart while a terminal opens the session.
    ['a terminal opening the session, its claude never starting', () => [start]],
    ['its start, another start, its end', (m: string) => [own(start, m), start, own(end, m)]],
    ['another start after its end', (m: string) => [own(start, m), own(end, m), start]],
    ['an end it never heard start, then another start', () => [end, start]],
  ])('leaves the session held after %s', (_case, events) => {
    expect(heldAfter(events)).toBe(true);
  });

  it("passes on every hook but a finished or unknown reply's, which came too late to count", () => {
    const holds = createReplyHolds();
    const marker = holds.start('a');
    expect(holds.heard(own(start, marker))).toBe(true);
    expect(holds.heard(own(start, 'ffffffffffffffff'))).toBe(false);
    expect(holds.heard(start)).toBe(true);
    holds.end('a');
    expect(holds.heard(own(end, marker))).toBe(false);
    expect(holds.heard(own(prompt, marker))).toBe(false);
    expect(holds.heard(end)).toBe(true);
    expect(holds.heard({ type: 'draftChanged', empty: true })).toBe(true);
  });

  it('counts only hooks for sessions a reply runs for, and only while it runs', () => {
    const holds = createReplyHolds();
    holds.heard(start); // Before the reply.
    holds.start('a');
    holds.heard({ ...start, id: 'b' });
    expect(holds.running('a')).toBe(true);
    expect(holds.running('b')).toBe(false);

    expect(holds.end('a')).toBe(false);
    expect(holds.running('a')).toBe(false);
    holds.heard(start); // After it.
    holds.start('a');
    expect(holds.end('a')).toBe(false);
  });

  it('takes no SessionStart from a status that only says Idle', () => {
    expect(heldAfter(() => [{ ...start, opened: undefined }])).toBe(false);
  });
});
