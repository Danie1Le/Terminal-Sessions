import { describe, expect, it } from 'vitest';
import { MAX_REPLY_CHARS } from '../shared/ipc';
import { isNewSession, isPageRect, isReply } from './ipc-input';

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

describe('isReply (#62)', () => {
  const id = '2b7d4e10-8c3f-4a5b-9d6e-7f8a9b0c1d22';

  it('accepts a session id and any text up to the cap, markup and leading dashes too', () => {
    for (const text of ['hi', '--resume x', '<b>\n"', 'x'.repeat(MAX_REPLY_CHARS)]) expect(isReply({ id, text }), text.slice(0, 20)).toBe(true);
  });

  it('rejects a blank or over-long text, a path for an id, and anything else a page could send', () => {
    for (const value of [null, 'hi', [id, 'hi'], { id }, { text: 'hi' }, { id, text: 'hi', extra: 1 }, { id, text: '' }, { id, text: ' \n ' }, { id, text: 3 }, { id: '../x', text: 'hi' }, { id: 7, text: 'hi' }, { id, text: 'x'.repeat(MAX_REPLY_CHARS + 1) }]) {
      expect(isReply(value), JSON.stringify(value)?.slice(0, 40)).toBe(false);
    }
  });
});

describe('isNewSession (#64)', () => {
  it('accepts a first message up to the cap, markup and leading dashes too', () => {
    for (const text of ['hi', '-p --resume x', '<b>\n"', 'x'.repeat(MAX_REPLY_CHARS)]) expect(isNewSession({ text }), text.slice(0, 20)).toBe(true);
  });

  it('rejects a blank or over-long message, a folder from the page, and anything else a page could send', () => {
    for (const value of [null, 'hi', ['hi'], {}, { text: '' }, { text: ' \n ' }, { text: 3 }, { text: 'hi', folder: 'C:\\' }, { text: 'x'.repeat(MAX_REPLY_CHARS + 1) }]) {
      expect(isNewSession(value), JSON.stringify(value)?.slice(0, 40)).toBe(false);
    }
  });
});
