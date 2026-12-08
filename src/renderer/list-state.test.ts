import { describe, expect, it } from 'vitest';
import { listState } from './list-state';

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
