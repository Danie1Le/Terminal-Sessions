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
    toolTip = '';
    setToolTip(text: string) {
      this.toolTip = text;
    }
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
  enabled?: boolean;
  submenu?: MenuItem[];
  click?(): void;
}

type FakeTray = EventEmitter & {
  toolTip: string;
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

describe('Tray note', () => {
  /** Starts a tray and shows a note on it. */
  function trayWithNote(platform: NodeJS.Platform = 'win32') {
    vi.stubGlobal('process', { ...process, platform });
    const handle = createTray('right', vi.fn());
    const tray = electron.trays.at(-1) as FakeTray;
    handle.showNote('Code session Status off: port 47615 in use');
    return { handle, tray };
  }

  it('heads the menu with the note, which cannot be clicked, and keeps the rest', () => {
    const { tray } = trayWithNote();
    const [note, separator, ...rest] = tray.contextMenu.items;

    expect(note).toMatchObject({ label: 'Code session Status off: port 47615 in use', enabled: false });
    expect(separator.type).toBe('separator');
    expect(rest.map((i) => i.label ?? i.type)).toEqual(['Position', 'separator', 'Quit Terminal-Sessions']);
  });

  it('puts the note in the tooltip, seen on hover without opening the menu', () => {
    const { tray } = trayWithNote();

    expect(tray.toolTip).toBe('Terminal-Sessions: Code session Status off: port 47615 in use');
  });

  it('keeps the edge chosen before the note checked', () => {
    vi.stubGlobal('process', { ...process, platform: 'win32' });
    const handle = createTray('right', vi.fn());
    const tray = electron.trays.at(-1) as FakeTray;
    item(item(tray.contextMenu.items, 'Position').submenu!, 'Left').click!();

    handle.showNote('note');
    const position = item(tray.contextMenu.items, 'Position').submenu!;

    expect(position.map(({ label, checked }) => ({ label, checked }))).toEqual([
      { label: 'Left', checked: true },
      { label: 'Right', checked: false },
    ]);
  });

  it('opens the menu with the note on left-click on Windows', () => {
    const { tray } = trayWithNote();

    tray.emit('click');

    expect(tray.poppedUp).toEqual([tray.contextMenu]);
  });
});
