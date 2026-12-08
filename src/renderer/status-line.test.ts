import { describe, expect, it } from 'vitest';
import { drawStatus } from './status-line';

/** Just the parts of an element a status line uses. */
const line = () => ({ dataset: {} as DOMStringMap, textContent: 'old' }) as HTMLElement;

describe('drawStatus', () => {
  it('shows a problem, marked as one', () => {
    const el = line();

    drawStatus(el, 'Nothing was written.', 'Saved');

    expect(el).toMatchObject({ dataset: { tone: 'problem' }, textContent: 'Nothing was written.' });
  });

  it('shows the quiet text when there is no problem, or clears the line', () => {
    const el = line();

    drawStatus(el, null, 'Saved');
    expect(el).toMatchObject({ dataset: { tone: 'quiet' }, textContent: 'Saved' });

    drawStatus(el, null);
    expect(el).toMatchObject({ dataset: { tone: 'quiet' }, textContent: '' });
  });
});
