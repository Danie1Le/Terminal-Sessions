import { describe, expect, it } from 'vitest';
import { createFocusHandBack } from './focus-hand-back';

describe('focus hand-back (macOS hotkey, #11)', () => {
  it('hands focus back when the hotkey took it from another app and the Peek still has it at close', () => {
    const handBack = createFocusHandBack();
    handBack.hotkeyFocused({ appWasActive: false });

    expect(handBack.closing({ peekFocused: true })).toBe(true);
  });

  it('keeps focus in the app when one of its own windows (Settings) was active before the hotkey', () => {
    const handBack = createFocusHandBack();
    handBack.hotkeyFocused({ appWasActive: true });

    expect(handBack.closing({ peekFocused: true })).toBe(false);
  });

  it('forgets the hand-back once the Peek loses focus to anything, a click into Settings included', () => {
    const handBack = createFocusHandBack();
    handBack.hotkeyFocused({ appWasActive: false });
    handBack.peekBlurred();

    expect(handBack.closing({ peekFocused: true })).toBe(false);
  });

  it('does not hand back when the Peek no longer has focus at close', () => {
    const handBack = createFocusHandBack();
    handBack.hotkeyFocused({ appWasActive: false });

    expect(handBack.closing({ peekFocused: false })).toBe(false);
  });

  it('hands back once per hotkey: a later close, as after a hover, does nothing', () => {
    const handBack = createFocusHandBack();
    handBack.hotkeyFocused({ appWasActive: false });
    handBack.closing({ peekFocused: true });

    expect(handBack.closing({ peekFocused: true })).toBe(false);
  });

  it('never hands back without a hotkey focus (a Peek opened by hover and clicked into)', () => {
    expect(createFocusHandBack().closing({ peekFocused: true })).toBe(false);
  });
});
