import { describe, expect, it } from 'vitest';
import { isPageRect } from './ipc-input';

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
