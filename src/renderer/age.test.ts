import { describe, expect, it } from 'vitest';
import { age } from './age';

const now = new Date(2026, 11, 8, 14, 32).getTime(); // 8 Dec 2026, 14:32 local time
const ago = (minutes: number) => now - minutes * 60_000;

describe('age', () => {
  it.each([
    [0, 'now'],
    [0.99, 'now'],
    [1, '1 m'],
    [59.9, '59 m'],
    [60, '1 h'],
    [23 * 60 + 59, '23 h'],
    [24 * 60, 'Yesterday'],
    [48 * 60 - 1, 'Yesterday'],
    [48 * 60, '2 d'],
    [7 * 24 * 60 - 1, '6 d'],
  ])('%s minutes ago reads %s', (minutes, text) => {
    expect(age(ago(minutes), now)).toBe(text);
  });

  it('gives the date from a week back, with the year only when it is not this year', () => {
    expect(age(new Date(2026, 11, 1, 14, 32).getTime(), now)).toBe('1 Dec');
    expect(age(new Date(2026, 0, 3).getTime(), now)).toBe('3 Jan');
    expect(age(new Date(2025, 10, 20).getTime(), now)).toBe('20 Nov 2025');
  });

  it('reads a time a little in the future (clock skew) as now', () => {
    expect(age(now + 90_000, now)).toBe('now');
  });
});
