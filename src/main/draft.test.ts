import { describe, expect, it } from 'vitest';
import { createDraftTracker, type ElementLike } from './draft';

/** A stand-in for a DOM element, with only what the draft check reads. */
function el(tagName: string, props: Partial<ElementLike> = {}): ElementLike {
  return { tagName, isConnected: true, textContent: '', ...props };
}

const composer = () => el('DIV', { isContentEditable: true });

describe('draft tracker', () => {
  it('reports no draft before anything is focused', () => {
    expect(createDraftTracker().hasDraft(null)).toBe(false);
  });

  it('sees text in a focused contenteditable composer, a textarea, or a text-like input', () => {
    for (const box of [
      el('DIV', { isContentEditable: true, textContent: 'hi' }),
      el('TEXTAREA', { value: 'hi' }),
      ...['text', 'search', 'email', 'url', 'tel'].map((type) => el('INPUT', { type, value: 'hi' })),
    ]) {
      expect(createDraftTracker().hasDraft(box)).toBe(true);
    }
  });

  it('ignores whitespace-only text', () => {
    expect(createDraftTracker().hasDraft(el('TEXTAREA', { value: ' \n\t' }))).toBe(false);
  });

  it.each(['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'password', 'file'])(
    'does not count a focused %s input, whose value is not typed text, as a draft',
    (type) => {
      const tracker = createDraftTracker();
      tracker.hasDraft(el('INPUT', { type, value: 'on' }));

      expect(tracker.hasDraft(el('INPUT', { type, value: 'on' }))).toBe(false);
    },
  );

  it('keeps reporting the composer draft after focus moves to a checkbox', () => {
    const tracker = createDraftTracker();
    const box = composer();
    tracker.hasDraft(box);
    box.textContent = 'unsent';

    expect(tracker.hasDraft(el('INPUT', { type: 'checkbox', value: 'on' }))).toBe(true);
  });

  it('keeps reporting the composer draft after focus moves to an empty search box', () => {
    const tracker = createDraftTracker();
    const box = composer();
    box.textContent = 'unsent';
    tracker.hasDraft(box);

    expect(tracker.hasDraft(el('INPUT', { type: 'search', value: '' }))).toBe(true);
  });

  it('reports no draft once the composer is cleared (sent), wherever focus is', () => {
    const tracker = createDraftTracker();
    const box = composer();
    box.textContent = 'unsent';
    tracker.hasDraft(box);

    box.textContent = '';
    expect(tracker.hasDraft(null)).toBe(false);
  });

  it('forgets a box that left the page', () => {
    const tracker = createDraftTracker();
    const box = composer();
    box.textContent = 'unsent';
    tracker.hasDraft(box);

    box.isConnected = false;
    expect(tracker.hasDraft(null)).toBe(false);
  });

  it('sees a draft typed into a box focused earlier, even after it lost focus while empty', () => {
    const tracker = createDraftTracker();
    const box = composer();
    tracker.hasDraft(box); // Focused while empty, e.g. claude.ai's autofocus on load.
    tracker.hasDraft(null);

    box.textContent = 'pasted';
    expect(tracker.hasDraft(null)).toBe(true);
  });
});
