import { describe, expect, it } from 'vitest';
import { isSessionId } from './session-id';

describe('isSessionId', () => {
  it('accepts a Provider session id: a UUID, or any short run of letters, digits, _ and -', () => {
    expect(isSessionId('2b7d4e10-8c3f-4a5b-9d6e-7f8a9b0c1d22')).toBe(true);
    expect(isSessionId('a')).toBe(true);
    expect(isSessionId('x'.repeat(128))).toBe(true);
  });

  it('rejects anything else a page or hook could send: no string, empty, too long, or a path', () => {
    for (const value of [undefined, null, 42, {}, ['a'], '', 'x'.repeat(129), '../a', 'a/b', 'a\\b', 'C:x', 'a.jsonl', 'a b']) {
      expect(isSessionId(value), String(value)).toBe(false);
    }
  });
});
