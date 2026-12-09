import { describe, expect, it, vi } from 'vitest';
import { createDraftHold } from './draft-hold';

// The page's one draft hold (#62, #64): the composer and the New session form each hold the Peek.
describe('createDraftHold', () => {
  it('holds while any holder does, and tells main only when that changes', () => {
    const draft = vi.fn();
    const hold = createDraftHold(draft);

    hold('composer', true);
    hold('new', true);
    hold('composer', false);
    hold('composer', false);
    hold('new', false);

    expect(draft.mock.calls).toEqual([[true], [false]]);
  });

  it("never lets one holder's let-go drop another's hold", () => {
    const draft = vi.fn();
    const hold = createDraftHold(draft);

    hold('new', true);
    hold('composer', false);

    expect(draft.mock.calls).toEqual([[true]]);
  });
});
