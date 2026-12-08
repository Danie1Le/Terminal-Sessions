import path from 'node:path';
import { Menu, Tray, app, nativeImage, type MenuItemConstructorOptions } from 'electron';
import type { Edge } from './placement';

/** The tray icon, and a way to tell the user about a problem through it. */
export interface AppTray {
  destroy(): void;
  /** Heads the menu with `note` (not clickable) and adds it to the tooltip, e.g. when hooks can't be received (#6). */
  showNote(note: string): void;
}

/**
 * Creates the tray (Windows) / menu-bar (macOS) icon: Position ▸ Left / Right, with `edge` checked,
 * and Quit. Choosing a position calls `onEdgeChosen`; the menu checks it itself. Keep the result
 * referenced, or it is garbage-collected.
 */
export function createTray(edge: Edge, onEdgeChosen: (edge: Edge) => void): AppTray {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png'));
  // macOS tints template images for light and dark menu bars; Windows shows the grey dots as drawn.
  if (process.platform === 'darwin') icon.setTemplateImage(true);

  const tray = new Tray(icon);
  let current = edge; // Rebuilding the menu for a note must keep the edge chosen since.
  let menu: Menu;

  function setMenu(note?: string) {
    const position = (label: string, value: Edge) =>
      ({
        label,
        type: 'radio',
        checked: current === value,
        click: () => {
          current = value;
          onEdgeChosen(value);
        },
      }) as const;
    const head: MenuItemConstructorOptions[] = note ? [{ label: note, enabled: false }, { type: 'separator' }] : [];
    menu = Menu.buildFromTemplate([
      ...head,
      { label: 'Position', submenu: [position('Left', 'left'), position('Right', 'right')] },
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
