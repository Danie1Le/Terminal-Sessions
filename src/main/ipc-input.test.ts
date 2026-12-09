import { describe, expect, it } from 'vitest';
import { isPageRect, isSessionId } from './ipc-input';

describe('isPageRect', () => {
  it('accepts a rectangle of finite numbers', () => {
    expect(isPageRect({ x: 0, y: 490.5, width: 24, height: 60 })).toBe(true);
  });

  it('rejects anything a page could send that is not one', () => {
    for (const value of [null, 'rect', [0, 0, 1, 1], { x: 0, y: 0, width: 1 }, { x: '0', y: 0, width: 1, height: 1 }]) {
      expect(isPageRect(value)).toBe(false);
    }
    expect(isPageRect({ x: Number.NaN, y: 0, width: 1, height: 1 })).toBe(false);
    expect(isPageRect({ x: 0, y: Infinity, width: 1, height: 1 })).toBe(false);
    expect(isPageRect({ x: 0, y: 0, width: -1, height: 1 })).toBe(false);
  });
});

describe('isSessionId', () => {
  it('accepts a Provider session id: a UUID, or any short run of letters, digits, _ and -', () => {
    expect(isSessionId('2b7d4e10-8c3f-4a5b-9d6e-7f8a9b0c1d22')).toBe(true);
    expect(isSessionId('a')).toBe(true);
    expect(isSessionId('x'.repeat(128))).toBe(true);
  });

  it('rejects anything else a page could send: no string, empty, too long, or a path', () => {
    for (const value of [undefined, null, 42, {}, ['a'], '', 'x'.repeat(129), '../a', 'a/b', 'a\\b', 'C:x', 'a.jsonl', 'a b']) {
      expect(isSessionId(value), String(value)).toBe(false);
    }
  });
});
