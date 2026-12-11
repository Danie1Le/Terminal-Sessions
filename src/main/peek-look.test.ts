import { describe, expect, it } from 'vitest';
import { peekOpacity, peekVibrancy } from './peek-look';

describe('the Peek window on macOS blurs what is behind it (#160)', () => {
  it('asks macOS for a vibrancy material that stays on while another app is active', () => {
    expect(peekVibrancy('darwin')).toEqual({ vibrancy: 'popover', visualEffectState: 'active' });
  });

  it('asks for none on Windows and Linux', () => {
    expect(peekVibrancy('win32')).toEqual({});
    expect(peekVibrancy('linux')).toEqual({});
  });
});

describe('the Peek window opacity', () => {
  it('is 88 % idle and opaque while hovered or typed in on Windows and Linux (spec #1)', () => {
    expect(peekOpacity('win32', false, 'idle')).toBe(0.88);
    expect(peekOpacity('win32', false, 'active')).toBe(1);
    expect(peekOpacity('linux', false, 'idle')).toBe(0.88);
  });

  it('is opaque with Reduce transparency on', () => {
    expect(peekOpacity('win32', true, 'idle')).toBe(1);
    expect(peekOpacity('darwin', true, 'idle')).toBe(1);
  });

  it('is opaque on macOS, where the page lets the blur through instead, so the two never stack', () => {
    expect(peekOpacity('darwin', false, 'idle')).toBe(1);
    expect(peekOpacity('darwin', false, 'active')).toBe(1);
  });
});
