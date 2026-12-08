import path from 'node:path';
import { Menu, Tray, app, nativeImage } from 'electron';
import type { Edge } from './placement';

/**
 * Creates the tray (Windows) / menu-bar (macOS) icon: Position ▸ Left / Right, with `edge` checked,
 * and Quit. Choosing a position calls `onEdgeChosen`; the menu checks it itself. Keep the result
 * referenced, or it is garbage-collected.
 */
export function createTray(edge: Edge, onEdgeChosen: (edge: Edge) => void): Tray {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png'));
  // macOS tints template images for light and dark menu bars; Windows shows the grey dots as drawn.
  if (process.platform === 'darwin') icon.setTemplateImage(true);

  const tray = new Tray(icon);
  const position = (label: string, value: Edge) =>
    ({ label, type: 'radio', checked: edge === value, click: () => onEdgeChosen(value) }) as const;
  const menu = Menu.buildFromTemplate([
    { label: 'Position', submenu: [position('Left', 'left'), position('Right', 'right')] },
    { type: 'separator' },
    { label: 'Quit Terminal-Sessions', click: () => app.quit() },
  ]);
  tray.setToolTip('Terminal-Sessions');
  tray.setContextMenu(menu);
  // Windows opens the context menu only on right-click; users expect left-click to open it too.
  // macOS already opens it on left-click.
  if (process.platform === 'win32') tray.on('click', () => tray.popUpContextMenu(menu));
  return tray;
}
