/**
 * macOS: whether closing the Peek should give keyboard focus back to the app the user was in (#11).
 * The hotkey makes this app active to focus the Peek (`app.focus({ steal: true })`); macOS then
 * keeps it active with no window once the Peek hides, so the shell hides the app to hand focus back.
 * Only when the hotkey took focus from another app, and only while the Peek still holds it: had one
 * of this app's own windows (Settings) been active, or had the user since clicked elsewhere, hiding
 * the app would take focus away from where it belongs. Windows hands focus back on its own.
 */
export function createFocusHandBack() {
  let tookFocus = false;
  return {
    /** The hotkey focused the Peek; `appWasActive` is whether one of this app's windows had focus. */
    hotkeyFocused({ appWasActive }: { appWasActive: boolean }) {
      tookFocus = !appWasActive;
    },
    /** The Peek lost focus, to anything: whatever has it now keeps it. */
    peekBlurred() {
      tookFocus = false;
    },
    /** The Peek is closing: true when the app should hide to give focus back. Once per hotkey. */
    closing({ peekFocused }: { peekFocused: boolean }): boolean {
      const handBack = tookFocus && peekFocused;
      tookFocus = false;
      return handBack;
    },
  };
}
