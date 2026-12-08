/**
 * Draft detection logic for the Peek's claude.ai preload (#4), kept apart from the DOM so it is
 * unit tested. Pure; claude-preload.ts feeds it `document.activeElement` on every check.
 */

/** The parts of a DOM element the draft check reads. Real elements fit; tests pass plain objects. */
export interface ElementLike {
  tagName: string;
  isConnected: boolean;
  textContent: string | null;
  isContentEditable?: boolean;
  type?: string;
  value?: string;
}

/**
 * `<input>` types a reply can be typed into. The rest (checkbox, radio, button, range, color…)
 * always hold a value, so they would read as a draft forever; password is never a reply.
 */
const TEXT_INPUT_TYPES = new Set(['text', 'search', 'email', 'url', 'tel']);

/** The element, if it is a text box a reply can be typed into. No claude.ai-specific selectors. */
function textBox(el: ElementLike | null): ElementLike | null {
  if (!el) return null;
  if (el.tagName === 'TEXTAREA') return el;
  if (el.tagName === 'INPUT') return TEXT_INPUT_TYPES.has(el.type ?? '') ? el : null;
  return el.isContentEditable ? el : null;
}

function holdsText(el: ElementLike): boolean {
  // textContent, not innerText: no layout. Editor placeholders are CSS, so an empty editor reads "".
  const text = el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' ? el.value : el.textContent;
  return (text ?? '').trim() !== '';
}

/** Tracks whether any text box the user has focused on this page still holds unsent text. */
export function createDraftTracker() {
  // Every box focused so far, not just the last one: clicking claude.ai's empty search box must not
  // hide a draft still sitting in the composer.
  const boxes = new Set<ElementLike>();
  return {
    /** Whether there is a draft, given the element that has focus now. */
    hasDraft(active: ElementLike | null): boolean {
      const box = textBox(active);
      if (box) boxes.add(box);
      for (const b of boxes) if (!b.isConnected) boxes.delete(b);
      return [...boxes].some(holdsText);
    },
  };
}
