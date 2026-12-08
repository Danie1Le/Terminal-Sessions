import { describe, expect, it } from 'vitest';
import { age } from './age';

const now = new Date(2026, 11, 8, 14, 32).getTime(); // Tue 8 Dec 2026, 14:32 local time
const ago = (minutes: number) => now - minutes * 60_000;
/** A local time in December 2026. */
const dec = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();

describe('age', () => {
  it.each([
    [0, 'now'],
    [0.99, 'now'],
    [1, '1 m'],
    [59.9, '59 m'],
    [60, '1 h'],
    [23 * 60 + 59, '23 h'],
    [24 * 60, 'Yesterday'],
  ])('%s minutes ago reads %s', (minutes, text) => {
    expect(age(ago(minutes), now)).toBe(text);
  });

  it('says hours for the last 24 hours, even across midnight', () => {
    expect(age(dec(7, 23), dec(8, 8))).toBe('9 h');
  });

  it('says Yesterday for the previous calendar day only, past 24 hours', () => {
    expect(age(dec(7, 0, 0), now)).toBe('Yesterday');
    expect(age(dec(7, 23, 59), dec(8, 23, 59))).toBe('Yesterday');
    // Monday 02:00 read at Wednesday 08:00 is 30 hours back, but two days.
    expect(age(dec(7, 2), dec(9, 8))).toBe('2 d');
    expect(age(dec(6, 23, 59), now)).toBe('2 d');
  });

  it('counts calendar days up to 6, then gives the date', () => {
    expect(age(dec(2, 0, 0), now)).toBe('6 d');
    expect(age(dec(1, 23, 59), now)).toBe('1 Dec');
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
