import { describe, expect, it } from 'vitest';
import { doneToRead, listState, moveSelection, rowStatus, where } from './list-state';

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

describe('rowStatus (#60)', () => {
  const session = { id: 'a', preview: 'All 38 tests pass.' };

  it.each([
    ['working', 'Working'],
    ['needs-approval', 'Needs approval'],
  ] as const)('labels a %s session %j, in words as well as colour, with no preview', (status, label) => {
    expect(rowStatus(session, { a: status })).toEqual({ status, label, preview: null });
  });

  it('labels a Done session Done and previews its reply, so it can be read from the list', () => {
    expect(rowStatus(session, { a: 'done' })).toEqual({ status: 'done', label: 'Done', preview: 'All 38 tests pass.' });
  });

  it("says nothing of an Idle session: one with no Status, or another session's", () => {
    expect(rowStatus(session, {})).toEqual({ status: 'idle', label: '', preview: null });
    expect(rowStatus(session, { b: 'done' })).toEqual({ status: 'idle', label: '', preview: null });
  });

  it('labels a Done session with no reply to preview without one', () => {
    expect(rowStatus({ id: 'a', preview: null }, { a: 'done' })).toEqual({ status: 'done', label: 'Done', preview: null });
  });

  it('takes no Status from a session id that names an object property', () => {
    expect(rowStatus({ id: 'constructor', preview: null }, {})).toEqual({ status: 'idle', label: '', preview: null });
  });
});

describe('doneToRead (#60)', () => {
  it('reads the shown session once its reply is on screen with the Peek open', () => {
    expect(doneToRead('a', true, true, { a: 'done' })).toBe('a');
  });

  it("reads the session the thread shows, never another row's Done", () => {
    expect(doneToRead('a', true, true, { b: 'done' })).toBeNull();
    expect(doneToRead('a', true, true, { a: 'working', b: 'done' })).toBeNull();
  });

  it('holds a Done whose reply is held back behind "New steps", whose Peek is closed, or with no thread shown', () => {
    expect(doneToRead('a', false, true, { a: 'done' })).toBeNull();
    expect(doneToRead('a', true, false, { a: 'done' })).toBeNull();
    expect(doneToRead(null, true, true, { a: 'done' })).toBeNull();
  });

  it('takes no Done from a session id that names an object property', () => {
    expect(doneToRead('constructor', true, true, {})).toBeNull();
  });
});
