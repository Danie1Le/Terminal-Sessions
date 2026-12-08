import path from 'node:path';
import { Menu, Tray, app, nativeImage, type MenuItemConstructorOptions } from 'electron';
import type { Edge } from './placement';
import type { Settings } from './settings';

/** The tray icon, and a way to tell the user about a problem through it. */
export interface AppTray {
  destroy(): void;
  /** Heads the menu with `note` (not clickable) and adds it to the tooltip, e.g. when hooks can't be received (#6). */
  showNote(note: string): void;
}

/** What the tray reports the user choosing; the menu updates its own checks. */
export interface TrayChoices {
  onEdgeChosen(edge: Edge): void;
  onLaunchAtLoginChosen(launchAtLogin: boolean): void;
}

/**
 * Creates the tray (Windows) / menu-bar (macOS) icon, the app's settings surface: Position ▸ Left /
 * Right, a Launch at login checkbox (#10), and Quit, checked as in `settings`. Keep the result
 * referenced, or it is garbage-collected.
 */
export function createTray(settings: Pick<Settings, 'edge' | 'launchAtLogin'>, choices: TrayChoices): AppTray {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png'));
  // macOS tints template images for light and dark menu bars; Windows shows the grey dots as drawn.
  if (process.platform === 'darwin') icon.setTemplateImage(true);

  const tray = new Tray(icon);
  // Rebuilding the menu for a note must keep what was chosen since.
  let { edge: current, launchAtLogin } = settings;
  let menu: Menu;

  function setMenu(note?: string) {
    const position = (label: string, value: Edge) =>
      ({
        label,
        type: 'radio',
        checked: current === value,
        click: () => {
          current = value;
          choices.onEdgeChosen(value);
        },
      }) as const;
    const head: MenuItemConstructorOptions[] = note ? [{ label: note, enabled: false }, { type: 'separator' }] : [];
    menu = Menu.buildFromTemplate([
      ...head,
      { label: 'Position', submenu: [position('Left', 'left'), position('Right', 'right')] },
      {
        label: 'Launch at login',
        type: 'checkbox',
        checked: launchAtLogin,
        click: () => {
          launchAtLogin = !launchAtLogin;
          choices.onLaunchAtLoginChosen(launchAtLogin);
        },
      },
      { type: 'separator' },
      { label: 'Quit Terminal-Sessions', click: () => app.quit() },
    ]);
    tray.setToolTip(note ? `Terminal-Sessions: ${note}` : 'Terminal-Sessions');
    tray.setContextMenu(menu);
  }

  setMenu();
  // Windows opens the context menu only on right-click; users expect left-click to open it too.
  // macOS already opens it on left-click.
  if (process.platform === 'win32') tray.on('click', () => tray.popUpContextMenu(menu));
  return { destroy: () => tray.destroy(), showNote: setMenu };
}
