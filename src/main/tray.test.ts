import type { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Edge } from './placement';

// The real tray can't be clicked from a test, so Electron is replaced at the module boundary
// with a Tray that records which menu it shows.
const electron = vi.hoisted(() => ({ quit: vi.fn(), trays: [] as unknown[] }));

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  class FakeTray extends EventEmitter {
    contextMenu: unknown;
    poppedUp: unknown[] = [];
    constructor() {
      super();
      electron.trays.push(this);
    }
    setToolTip() {}
    setContextMenu(menu: unknown) {
      this.contextMenu = menu;
    }
    popUpContextMenu(menu?: unknown) {
      this.poppedUp.push(menu ?? this.contextMenu);
    }
  }
  return {
    Tray: FakeTray,
    Menu: { buildFromTemplate: (items: unknown[]) => ({ items }) },
    app: { quit: electron.quit },
    nativeImage: { createFromPath: () => ({ setTemplateImage() {} }) },
  };
});

const { createTray } = await import('./tray');

interface MenuItem {
  label?: string;
  type?: string;
  checked?: boolean;
  submenu?: MenuItem[];
  click?(): void;
}

type FakeTray = EventEmitter & {
  contextMenu: { items: MenuItem[] };
  poppedUp: unknown[];
};

function trayOn(platform: NodeJS.Platform, edge: Edge = 'right', onEdgeChosen = vi.fn()): FakeTray {
  vi.stubGlobal('process', { ...process, platform });
  createTray(edge, onEdgeChosen);
  return electron.trays.at(-1) as FakeTray;
}

const item = (items: MenuItem[], label: string) => items.find((item) => item.label === label)!;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Tray', () => {
  it('opens its menu on left-click on Windows, the same menu right-click shows', () => {
    const tray = trayOn('win32');

    tray.emit('click');

    expect(tray.poppedUp).toEqual([tray.contextMenu]);
  });

  it('leaves left-click to the system on macOS, which already opens the menu-bar menu', () => {
    const tray = trayOn('darwin');

    tray.emit('click');

    expect(tray.poppedUp).toEqual([]);
  });

  it('quits the app from its Quit item', () => {
    const tray = trayOn('win32');

    item(tray.contextMenu.items, 'Quit Terminal-Sessions').click!();

    expect(electron.quit).toHaveBeenCalledOnce();
  });

  it.each(['left', 'right'] as const)('offers Left and Right under Position, with the current edge (%s) checked', (edge) => {
    const position = item(trayOn('win32', edge).contextMenu.items, 'Position').submenu!;

    expect(position.map(({ label, type, checked }) => ({ label, type, checked }))).toEqual([
      { label: 'Left', type: 'radio', checked: edge === 'left' },
      { label: 'Right', type: 'radio', checked: edge === 'right' },
    ]);
  });

  it('reports the edge the user chooses', () => {
    const onEdgeChosen = vi.fn();
    const position = item(trayOn('win32', 'right', onEdgeChosen).contextMenu.items, 'Position').submenu!;

    item(position, 'Left').click!();
    item(position, 'Right').click!();

    expect(onEdgeChosen.mock.calls).toEqual([['left'], ['right']]);
  });
});
