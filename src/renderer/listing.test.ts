import { describe, expect, it } from 'vitest';
import { countsSaid, hiddenNote, listing, MAX_QUERY, tabAfter } from './listing';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The hand-driven clock: every test reads the list at this moment. */
const NOW = Date.UTC(2026, 11, 8, 12, 0);

/** A session last active `ago` ms before NOW. */
const session = (id: string, ago: number, title = id, project: string | null = null) => ({ id, title, project, lastActivity: NOW - ago });
/** The ids the list shows, group by group. */
const shown = (view: ReturnType<typeof listing<ReturnType<typeof session>>>) => view.groups.map(({ group, rows }) => [group, rows.map(({ id }) => id)]);

describe('listing: the 48-hour rule (#57)', () => {
  it('lists an Idle session 47 h 59 m old under Last 48 hours, and hides one 48 h 01 m old', () => {
    const view = listing([session('a', 47 * HOUR + 59 * MINUTE), session('b', 48 * HOUR + MINUTE)], {}, NOW, 'all', '');

    expect(shown(view)).toEqual([['recent', ['a']]]);
    expect(view.hidden).toBe(1);
  });

  it('lists a session exactly 48 h old, and hides it a millisecond later', () => {
    const at48 = [session('a', 48 * HOUR)];

    expect(shown(listing(at48, {}, NOW, 'all', ''))).toEqual([['recent', ['a']]]);
    expect(shown(listing(at48, {}, NOW + 1, 'all', ''))).toEqual([]);
    expect(listing(at48, {}, NOW + 1, 'all', '').hidden).toBe(1);
  });

  it('keeps a session listed whatever its age while it is Working, Needs approval or Done-unread', () => {
    const old = 30 * 24 * HOUR;
    const view = listing([session('w', old), session('n', old), session('d', old), session('i', old)], { w: 'working', n: 'needs-approval', d: 'done' }, NOW, 'all', '');

    expect(shown(view)).toEqual([
      ['needs-you', ['n', 'd']],
      ['working', ['w']],
    ]);
    expect(view.hidden).toBe(1);
  });

  it('lists a session whose last activity is ahead of the clock', () => {
    expect(shown(listing([session('a', -5 * MINUTE)], {}, NOW, 'all', ''))).toEqual([['recent', ['a']]]);
  });

  it('takes no Status from a session id that names an object property', () => {
    expect(shown(listing([session('constructor', 49 * HOUR)], {}, NOW, 'all', ''))).toEqual([]);
  });
});

describe('listing: tabs and counts (#57)', () => {
  // Newest first, as the Provider lists them: two need the user, one works, two are recent, two are hidden.
  const sessions = [
    session('approval', 1 * MINUTE),
    session('working', 2 * MINUTE),
    session('done', 4 * MINUTE),
    session('recent', 3 * HOUR),
    session('recent2', 40 * HOUR),
    session('old', 60 * HOUR),
    session('older', 300 * HOUR),
  ];
  const statuses = { approval: 'needs-approval', working: 'working', done: 'done' } as const;

  it('counts All as every listed session, Needs you as Needs approval plus Done-unread, and Working', () => {
    expect(listing(sessions, statuses, NOW, 'all', '').counts).toEqual({ all: 5, 'needs-you': 2, working: 1 });
  });

  it('All shows every group in order, each newest first; the other tabs only their own', () => {
    expect(shown(listing(sessions, statuses, NOW, 'all', ''))).toEqual([
      ['needs-you', ['approval', 'done']],
      ['working', ['working']],
      ['recent', ['recent', 'recent2']],
    ]);
    expect(shown(listing(sessions, statuses, NOW, 'needs-you', ''))).toEqual([['needs-you', ['approval', 'done']]]);
    expect(shown(listing(sessions, statuses, NOW, 'working', ''))).toEqual([['working', ['working']]]);
  });

  it('counts the same whichever tab is open', () => {
    expect(listing(sessions, statuses, NOW, 'working', '').counts).toEqual({ all: 5, 'needs-you': 2, working: 1 });
  });

  it('says how many older sessions are hidden on All, and nothing on the other tabs', () => {
    expect(listing(sessions, statuses, NOW, 'all', '').hidden).toBe(2);
    expect(listing(sessions, statuses, NOW, 'needs-you', '').hidden).toBe(0);
    expect(listing(sessions, statuses, NOW, 'working', '').hidden).toBe(0);
  });

  it('an old session is listed while Done-unread, and once read falls back to the 48-hour rule', () => {
    const unread = listing(sessions, { done: 'done', old: 'done' }, NOW, 'all', '');
    expect(unread.counts).toEqual({ all: 6, 'needs-you': 2, working: 0 });
    expect(unread.hidden).toBe(1);
    expect(listing(sessions, {}, NOW, 'all', '').counts).toEqual({ all: 5, 'needs-you': 0, working: 0 });
    expect(listing(sessions, {}, NOW, 'all', '').hidden).toBe(2);
  });

  it('counts nothing and hides nothing in an empty list', () => {
    const view = listing([], {}, NOW, 'all', '');
    expect(view).toMatchObject({ groups: [], counts: { all: 0, 'needs-you': 0, working: 0 }, hidden: 0 });
  });
});

describe('listing: search (#57)', () => {
  const sessions = [
    session('spike', 5 * MINUTE, 'Review the spike #2 write-up', 'terminal-sessions'),
    session('form', 3 * HOUR, 'Move the contact form to its own route', 'portfolio-site'),
    session('profile', 200 * HOUR, 'Sync the PowerShell profile', 'dotfiles'),
    session('regex', 300 * HOUR, 'Fix (.*) in [a-z]+ \\d? $HOME %s <b>', null),
  ];
  const search = (query: string, tab: 'all' | 'needs-you' | 'working' = 'all', statuses = {}) => listing(sessions, statuses, NOW, tab, query);

  it('finds a hidden older session by its title or its project, under Older', () => {
    expect(shown(search('powershell'))).toEqual([['older', ['profile']]]);
    expect(shown(search('dotfiles'))).toEqual([['older', ['profile']]]);
  });

  it('ignores case and needs every word, in the title or the project', () => {
    expect(shown(search('CONTACT portfolio'))).toEqual([['recent', ['form']]]);
    expect(shown(search('contact dotfiles'))).toEqual([]);
  });

  it('keeps the groups and their order, listed ones before Older', () => {
    expect(shown(search('r', 'all', { spike: 'working' }))).toEqual([
      ['working', ['spike']],
      ['recent', ['form']],
      ['older', ['profile']],
    ]);
  });

  it('searches within the open tab: Needs you and Working never hold a hidden session', () => {
    expect(shown(search('r', 'working', { spike: 'working' }))).toEqual([['working', ['spike']]]);
    expect(shown(search('powershell', 'needs-you'))).toEqual([]);
  });

  it('takes every character as plain text, never as a pattern', () => {
    expect(shown(search('(.*)'))).toEqual([['older', ['regex']]]);
    expect(shown(search('[a-z]+ \\d? $HOME %s <b>'))).toEqual([['older', ['regex']]]);
    expect(shown(search('.*'))).toEqual([['older', ['regex']]]);
    expect(shown(search('<script>'))).toEqual([]);
  });

  it('treats a blank query as no search, and says nothing of hidden sessions while searching', () => {
    expect(search('   ')).toEqual(search(''));
    expect(search('').hidden).toBe(2);
    expect(search('powershell').hidden).toBe(0);
  });

  it('counts the tabs the same while searching', () => {
    expect(search('powershell').counts).toEqual(search('').counts);
  });

  it('says how many sessions a search found in the open tab, and nothing while not searching', () => {
    expect(search('r', 'all', { spike: 'working' }).found).toBe(3);
    expect(search('r', 'working', { spike: 'working' }).found).toBe(1);
    expect(search('nothing like it').found).toBe(0);
    expect(search('').found).toBeNull();
  });

  it(`uses only the first ${MAX_QUERY} characters of a longer query`, () => {
    const long = `contact${' '.repeat(MAX_QUERY - 'contact'.length)}nothing-matches-this`;
    expect(shown(search(long))).toEqual([['recent', ['form']]]);
    expect(shown(search('x'.repeat(100_000)))).toEqual([]);
  });
});

describe('listing: what an empty list says (#57)', () => {
  it('says there are no sessions at all, before anything else', () => {
    expect(listing([], {}, NOW, 'all', '').empty).toBe('no-sessions');
    expect(listing([], {}, NOW, 'working', 'x').empty).toBe('no-sessions');
  });

  it('says nothing matched a search that found nothing', () => {
    expect(listing([session('a', 0, 'Alpha')], {}, NOW, 'all', 'beta').empty).toBe('no-match');
  });

  it('says the open tab is empty when it lists nothing, the older sessions all hidden included', () => {
    expect(listing([session('a', 0)], {}, NOW, 'working', '').empty).toBe('empty-tab');
    expect(listing([session('a', 49 * HOUR)], {}, NOW, 'all', '').empty).toBe('empty-tab');
  });

  it('says nothing when it shows rows', () => {
    expect(listing([session('a', 0)], {}, NOW, 'all', '').empty).toBeNull();
  });
});

describe('listing: the session kept while its thread is open (#57 ruling)', () => {
  const old = 5 * 24 * HOUR;

  it('keeps an old session listed in its place under Needs you once its Done is read, and counts it where it is drawn (#91 ruling)', () => {
    const sessions = [session('new', MINUTE), session('read', old), session('done', 6 * 24 * HOUR)];
    const kept = new Map([['read', 'needs-you' as const]]);

    const view = listing(sessions, { done: 'done' }, NOW, 'all', '', kept);

    expect(shown(view)).toEqual([
      ['needs-you', ['read', 'done']],
      ['recent', ['new']],
    ]);
    // One number per thing on screen: the Needs you heading and both tabs count the kept row.
    expect(view.groups[0].rows).toHaveLength(2);
    expect(view.counts).toEqual({ all: 3, 'needs-you': 2, working: 0 });
    expect(view.hidden).toBe(0);
  });

  it('keeps a read Done on the Needs you tab it was opened from', () => {
    const sessions = [session('read', MINUTE), session('other', 2 * MINUTE)];

    const view = listing(sessions, { other: 'needs-approval' }, NOW, 'needs-you', '', new Map([['read', 'needs-you' as const]]));

    expect(shown(view)).toEqual([['needs-you', ['read', 'other']]]);
    expect(view.counts['needs-you']).toBe(2);
  });

  it('counts a kept row once, in the group it is drawn in, not the one its Status would put it in', () => {
    // Kept under Needs you, though Working by Status now: the Needs you tab counts it, as its heading does, and Working doesn't.
    const view = listing([session('kept', MINUTE)], { kept: 'working' }, NOW, 'all', '', new Map([['kept', 'needs-you' as const]]));

    expect(shown(view)).toEqual([['needs-you', ['kept']]]);
    expect(view.counts).toEqual({ all: 1, 'needs-you': 1, working: 0 });
  });

  it('lets the rule have it again with nothing kept', () => {
    const view = listing([session('read', old)], {}, NOW, 'all', '');

    expect(shown(view)).toEqual([]);
    expect(view.hidden).toBe(1);
  });

  it('keeps every session opened in this Peek, not just the last', () => {
    const sessions = [session('a', old), session('b', old + HOUR)];
    const kept = new Map([['a', 'needs-you' as const], ['b', 'needs-you' as const]]);

    expect(shown(listing(sessions, {}, NOW, 'all', '', kept))).toEqual([['needs-you', ['a', 'b']]]);
  });

  describe('a kept row whose group is not drawn (a Status change while it is open)', () => {
    // Opened from a search on All, so kept under Older; then the search is cleared (Esc), and Older is not drawn.
    const kept = new Map([['oldA', 'older' as const]]);
    const sessions = [session('new', MINUTE), session('oldA', old)];
    const rowsOf = (view: ReturnType<typeof listing<ReturnType<typeof session>>>) => view.groups.reduce((sum, { rows }) => sum + rows.length, 0);

    it('puts it in its real group, so All shows as many rows as it counts, and the hidden note does not count it', () => {
      for (const status of ['working', 'needs-approval'] as const) {
        const view = listing(sessions, { oldA: status }, NOW, 'all', '', kept);

        expect(rowsOf(view)).toBe(view.counts.all);
        expect(view.counts.all).toBe(2);
        expect(view.hidden).toBe(0);
      }
    });

    it('counts it as hidden, and draws nothing, while it is still Idle and old', () => {
      const view = listing(sessions, {}, NOW, 'all', '', kept);

      expect(rowsOf(view)).toBe(view.counts.all);
      expect(view.hidden).toBe(1);
    });

    it('still keeps it under Older while the search is drawn', () => {
      expect(shown(listing(sessions, {}, NOW, 'all', 'olda', kept))).toEqual([['older', ['oldA']]]);
      expect(shown(listing(sessions, { oldA: 'working' }, NOW, 'all', 'olda', kept))).toEqual([['older', ['oldA']]]);
    });
  });

  it('still drops a kept session a search does not match', () => {
    const view = listing([session('read', old, 'Tune the prompt')], {}, NOW, 'all', 'release', new Map([['read', 'needs-you' as const]]));

    expect(view.empty).toBe('no-match');
  });
});

describe('tabAfter (#57)', () => {
  it('moves to the next and previous tab with the arrow keys, wrapping round', () => {
    expect(tabAfter('ArrowRight', 'all')).toBe('needs-you');
    expect(tabAfter('ArrowRight', 'working')).toBe('all');
    expect(tabAfter('ArrowLeft', 'all')).toBe('working');
    expect(tabAfter('ArrowLeft', 'needs-you')).toBe('all');
  });

  it('jumps to the first and last tab with Home and End', () => {
    expect(tabAfter('Home', 'working')).toBe('all');
    expect(tabAfter('End', 'all')).toBe('working');
  });

  it('leaves every other key alone', () => {
    expect(tabAfter('ArrowDown', 'all')).toBeNull();
    expect(tabAfter('Enter', 'all')).toBeNull();
  });
});

describe('hiddenNote (#57)', () => {
  it('says how many older sessions are hidden and how to find them, in the singular and the plural', () => {
    expect(hiddenNote(1)).toBe('1 older session is hidden here. Search finds it.');
    expect(hiddenNote(11)).toBe('11 older sessions are hidden here. Search finds them.');
  });

  it('says nothing at zero', () => {
    expect(hiddenNote(0)).toBeNull();
  });
});

describe('countsSaid (#57)', () => {
  it("says the tabs' counts, for a screen reader to announce", () => {
    expect(countsSaid({ all: 6, 'needs-you': 2, working: 1 }, null)).toBe('6 sessions, 2 need you, 1 working');
    expect(countsSaid({ all: 1, 'needs-you': 1, working: 0 }, null)).toBe('1 session, 1 needs you, 0 working');
  });

  it('says how many a search found instead, while searching', () => {
    expect(countsSaid({ all: 6, 'needs-you': 2, working: 1 }, 3)).toBe('3 sessions found');
    expect(countsSaid({ all: 6, 'needs-you': 2, working: 1 }, 1)).toBe('1 session found');
    expect(countsSaid({ all: 6, 'needs-you': 2, working: 1 }, 0)).toBe('No sessions found');
  });
});
