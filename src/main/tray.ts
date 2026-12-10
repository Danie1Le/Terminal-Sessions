import path from 'node:path';
import { Menu, Tray, app, nativeImage, type MenuItemConstructorOptions } from 'electron';
import type { Edge } from './placement';
import type { Settings } from './settings';

/**
 * What a tray note is about: hooks that can't be received (#6), the hooks in the Claude Code
 * settings that a start couldn't update (#65), a hotkey that can't be had (#5).
 */
export type NoteTopic = 'hooks' | 'hookSettings' | 'codexHookSettings' | 'hotkey';

/** The tray icon, and a way to tell the user about problems through it. */
export interface AppTray {
  destroy(): void;
  /**
   * Heads the menu with `note` (not clickable) and adds it to the tooltip, one note per topic;
   * null drops the topic's note once its problem is fixed.
   */
  setNote(topic: NoteTopic, note: string | null): void;
}

/** What the tray reports the user choosing; the menu updates its own checks. */
export interface TrayChoices {
  onEdgeChosen(edge: Edge): void;
  onLaunchAtLoginChosen(launchAtLogin: boolean): void;
  /** Settings… was chosen: open the Settings window (#5). */
  onSettingsChosen(): void;
}

/**
 * Creates the tray (Windows) / menu-bar (macOS) icon, the app's settings surface: Position ▸ Left /
 * Right, a Launch at login checkbox (#10), Settings… for the hotkey (#5), and Quit, checked as in `settings`. Keep the result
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
  const notes = new Map<NoteTopic, string>();

  function setMenu() {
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
    const shown = [...notes.values()];
    const head: MenuItemConstructorOptions[] = shown.length
      ? [...shown.map((label) => ({ label, enabled: false })), { type: 'separator' }]
      : [];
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
      { label: 'Settings…', click: () => choices.onSettingsChosen() },
      { type: 'separator' },
      { label: 'Quit Terminal-Sessions', click: () => app.quit() },
    ]);
    tray.setToolTip(shown.length ? `Terminal-Sessions: ${shown.join('; ')}` : 'Terminal-Sessions');
    tray.setContextMenu(menu);
  }

  function setNote(topic: NoteTopic, note: string | null) {
    if ((notes.get(topic) ?? null) === note) return; // Unchanged: no menu rebuild.
    if (note === null) notes.delete(topic);
    else notes.set(topic, note);
    setMenu();
  }

  setMenu();
  // Windows opens the context menu only on right-click; users expect left-click to open it too.
  // macOS already opens it on left-click.
  if (process.platform === 'win32') tray.on('click', () => tray.popUpContextMenu(menu));
  return { destroy: () => tray.destroy(), setNote };
}
