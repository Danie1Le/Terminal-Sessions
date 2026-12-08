import { describe, expect, it, vi } from 'vitest';
import { syncLoginItem, type LoginItemHost } from './login-item';

/** An app whose OS login item is `registered`, recording what it is told. */
function host(isPackaged: boolean, registered: boolean) {
  const setLoginItemSettings = vi.fn();
  const app: LoginItemHost = {
    isPackaged,
    getLoginItemSettings: () => ({ openAtLogin: registered }),
    setLoginItemSettings,
  };
  return { app, setLoginItemSettings };
}

describe('launch at login', () => {
  it.each([true, false])('registers or removes the login item to match the choice (%s)', (choice) => {
    const { app, setLoginItemSettings } = host(true, !choice);

    syncLoginItem(choice, app);

    expect(setLoginItemSettings.mock.calls).toEqual([[{ openAtLogin: choice }]]);
  });

  it.each([true, false])('leaves the OS alone when it already matches the choice (%s)', (choice) => {
    // Re-writing it on every start would undo the user turning the app off in Task Manager's Startup apps.
    const { app, setLoginItemSettings } = host(true, choice);

    syncLoginItem(choice, app);

    expect(setLoginItemSettings).not.toHaveBeenCalled();
  });

  it('never registers a development build, which would start bare Electron at login', () => {
    const { app, setLoginItemSettings } = host(false, false);

    syncLoginItem(true, app);

    expect(setLoginItemSettings).not.toHaveBeenCalled();
  });
});
