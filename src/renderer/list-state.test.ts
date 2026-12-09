import { describe, expect, it } from 'vitest';
import { listState, moveSelection, where } from './list-state';

describe('listState', () => {
  it('is null while the list is still loading, so the page shows no empty note yet', () => {
    expect(listState(null)).toBeNull();
  });

  it('shows the empty note and a count of 0 when there are no sessions', () => {
    expect(listState([])).toEqual({ rows: [], empty: true, scope: '0 sessions on this computer' });
  });

  it('counts one session in the singular, and more in the plural, with no empty note', () => {
    expect(listState(['a'])).toEqual({ rows: ['a'], empty: false, scope: '1 session on this computer' });
    expect(listState(['a', 'b'])).toEqual({ rows: ['a', 'b'], empty: false, scope: '2 sessions on this computer' });
  });
});

describe('where', () => {
  it("says a session's Provider and project, or the Provider alone when the session names no project", () => {
    expect(where({ provider: 'Claude Code', project: 'portfolio-site' })).toBe('Claude Code · portfolio-site');
    expect(where({ provider: 'Claude Code', project: null })).toBe('Claude Code');
  });
});

describe('moveSelection', () => {
  it('moves one row down and up with the arrow keys, stopping at the ends', () => {
    expect(moveSelection('ArrowDown', 0, 3)).toBe(1);
    expect(moveSelection('ArrowDown', 2, 3)).toBe(2);
    expect(moveSelection('ArrowUp', 1, 3)).toBe(0);
    expect(moveSelection('ArrowUp', 0, 3)).toBe(0);
  });

  it('jumps to the first and last row with Home and End', () => {
    expect(moveSelection('Home', 2, 3)).toBe(0);
    expect(moveSelection('End', 0, 3)).toBe(2);
  });

  it('leaves every other key alone, and does nothing in an empty list', () => {
    expect(moveSelection('Enter', 1, 3)).toBeNull();
    expect(moveSelection('a', 1, 3)).toBeNull();
    expect(moveSelection('ArrowDown', 0, 0)).toBeNull();
  });
});
