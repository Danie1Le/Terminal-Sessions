import { ipcRenderer } from 'electron';
import { IPC, type OnTheme } from '../shared/ipc';
import { THEME_SWITCH, isTheme } from '../shared/themes';

/**
 * `onTheme` for a themed page's preload (#59). The Theme the window was made in comes on its
 * command line (themeArgs), so the page's first paint is already in it; later ones come from main.
 * The Indicator and the Peek never reload; if one ever did, it would start in that first Theme.
 */
export const onTheme: OnTheme = (listener) => {
  const initial = process.argv.find((arg) => arg.startsWith(THEME_SWITCH))?.slice(THEME_SWITCH.length);
  if (isTheme(initial)) listener(initial);
  ipcRenderer.on(IPC.theme, (_event, theme: unknown) => {
    if (isTheme(theme)) listener(theme);
  });
};
