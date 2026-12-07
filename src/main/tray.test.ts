import type { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';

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

type FakeTray = EventEmitter & {
  contextMenu: { items: { label: string; click(): void }[] };
  poppedUp: unknown[];
};

function trayOn(platform: NodeJS.Platform): FakeTray {
  vi.stubGlobal('process', { ...process, platform });
  createTray();
  return electron.trays.at(-1) as FakeTray;
}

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

    tray.contextMenu.items.find((item) => item.label.startsWith('Quit'))!.click();

    expect(electron.quit).toHaveBeenCalledOnce();
  });
});
