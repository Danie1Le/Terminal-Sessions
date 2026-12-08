/**
 * Launch at login (#10): the OS login item follows the user's choice in settings.json, which is on
 * by default and turned off from the tray.
 */
import type { App } from 'electron';

/** The parts of Electron's `app` that read and write the OS login item. */
export type LoginItemHost = Pick<App, 'isPackaged'> & {
  getLoginItemSettings(): { openAtLogin: boolean };
  setLoginItemSettings(settings: { openAtLogin: boolean }): void;
};

/**
 * Registers or removes the login item so it matches `launchAtLogin`. Only touches the OS when it
 * differs, so a start doesn't undo the user disabling the app in Task Manager's Startup apps (that
 * keeps the item, only marks it off). A development build is never registered: it would start bare
 * Electron at every login.
 */
export function syncLoginItem(launchAtLogin: boolean, app: LoginItemHost): void {
  if (!app.isPackaged) return;
  if (app.getLoginItemSettings().openAtLogin !== launchAtLogin) app.setLoginItemSettings({ openAtLogin: launchAtLogin });
}
