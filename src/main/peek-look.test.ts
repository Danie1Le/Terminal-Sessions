import { describe, expect, it } from 'vitest';
import { appAppearance, peekOpacity, peekVibrancy } from './peek-look';

describe('the Peek window on macOS blurs what is behind it (#160)', () => {
  it('asks macOS for a dark material in the dark Theme, a light one in the light Themes, kept on while another app is active', () => {
    expect(peekVibrancy('darwin', 'terminal-dark')).toEqual({ vibrancy: 'hud', visualEffectState: 'active' });
    expect(peekVibrancy('darwin', 'ink-ledger')).toEqual({ vibrancy: 'popover', visualEffectState: 'active' });
    expect(peekVibrancy('darwin', 'framed-sheet')).toEqual({ vibrancy: 'popover', visualEffectState: 'active' });
  });

  it('asks for none on Windows and Linux', () => {
    expect(peekVibrancy('win32', 'terminal-dark')).toEqual({});
    expect(peekVibrancy('linux', 'ink-ledger')).toEqual({});
  });
});

describe('the app appearance the material follows (#160)', () => {
  it('is the Theme\'s scheme on macOS, so the material is dark or light with the Theme, not the system', () => {
    expect(appAppearance('darwin', 'terminal-dark')).toBe('dark');
    expect(appAppearance('darwin', 'ink-ledger')).toBe('light');
    expect(appAppearance('darwin', 'framed-sheet')).toBe('light');
  });

  it('follows the system on Windows and Linux, as before', () => {
    expect(appAppearance('win32', 'terminal-dark')).toBe('system');
    expect(appAppearance('linux', 'ink-ledger')).toBe('system');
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
