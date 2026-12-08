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

function trayOn(
  platform: NodeJS.Platform,
  edge: Edge = 'right',
  onEdgeChosen = vi.fn(),
  { launchAtLogin = true, onLaunchAtLoginChosen = vi.fn(), onSettingsChosen = vi.fn() } = {},
): FakeTray {
  vi.stubGlobal('process', { ...process, platform });
  createTray({ edge, launchAtLogin }, { onEdgeChosen, onLaunchAtLoginChosen, onSettingsChosen });
  return electron.trays.at(-1) as FakeTray;
}

const noChoices = () => ({ onEdgeChosen: vi.fn(), onLaunchAtLoginChosen: vi.fn(), onSettingsChosen: vi.fn() });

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

  it.each([true, false])('shows Launch at login as a checkbox, checked when it is on (%s)', (launchAtLogin) => {
    const launch = item(trayOn('win32', 'right', vi.fn(), { launchAtLogin }).contextMenu.items, 'Launch at login');

    expect({ type: launch.type, checked: launch.checked }).toEqual({ type: 'checkbox', checked: launchAtLogin });
  });

  it('reports Launch at login turned off, then on again', () => {
    const onLaunchAtLoginChosen = vi.fn();
    const tray = trayOn('win32', 'right', vi.fn(), { onLaunchAtLoginChosen });

    item(tray.contextMenu.items, 'Launch at login').click!();
    item(tray.contextMenu.items, 'Launch at login').click!();

    expect(onLaunchAtLoginChosen.mock.calls).toEqual([[false], [true]]);
  });

  it('opens Settings from its Settings item (#5)', () => {
    const onSettingsChosen = vi.fn();
    const tray = trayOn('win32', 'right', vi.fn(), { onSettingsChosen });

    item(tray.contextMenu.items, 'Settings…').click!();

    expect(onSettingsChosen).toHaveBeenCalledOnce();
  });
});

describe('Tray note', () => {
  /** Starts a tray and shows a note on it. */
  function trayWithNote(platform: NodeJS.Platform = 'win32') {
    vi.stubGlobal('process', { ...process, platform });
    const handle = createTray({ edge: 'right', launchAtLogin: true }, noChoices());
    const tray = electron.trays.at(-1) as FakeTray;
    handle.setNote('hooks', 'Code session Status off: its hook channel couldn’t open');
    return { handle, tray };
  }

  it('heads the menu with the note, which cannot be clicked, and keeps the rest', () => {
    const { tray } = trayWithNote();
    const [note, separator, ...rest] = tray.contextMenu.items;

    expect(note).toMatchObject({ label: 'Code session Status off: its hook channel couldn’t open', enabled: false });
    expect(separator.type).toBe('separator');
    expect(rest.map((i) => i.label ?? i.type)).toEqual([
      'Position',
      'Launch at login',
      'Settings…',
      'separator',
      'Quit Terminal-Sessions',
    ]);
  });

  it('puts the note in the tooltip, seen on hover without opening the menu', () => {
    const { tray } = trayWithNote();

    expect(tray.toolTip).toBe('Terminal-Sessions: Code session Status off: its hook channel couldn’t open');
  });

  it('shows a note per problem, and drops one once it is fixed (#5)', () => {
    const { handle, tray } = trayWithNote();

    handle.setNote('hotkey', 'Hotkey off: Ctrl+Shift+Space is in use by another app');
    expect(tray.contextMenu.items.filter((i) => i.enabled === false).map((i) => i.label)).toEqual([
      'Code session Status off: its hook channel couldn’t open',
      'Hotkey off: Ctrl+Shift+Space is in use by another app',
    ]);
    expect(tray.toolTip).toBe(
      'Terminal-Sessions: Code session Status off: its hook channel couldn’t open; Hotkey off: Ctrl+Shift+Space is in use by another app',
    );

    handle.setNote('hooks', null);
    expect(tray.contextMenu.items[0].label).toBe('Hotkey off: Ctrl+Shift+Space is in use by another app');
    handle.setNote('hotkey', null);
    expect(tray.contextMenu.items[0].label).toBe('Position');
    expect(tray.toolTip).toBe('Terminal-Sessions');
  });

  it('keeps the edge chosen before the note checked', () => {
    vi.stubGlobal('process', { ...process, platform: 'win32' });
    const handle = createTray({ edge: 'right', launchAtLogin: true }, noChoices());
    const tray = electron.trays.at(-1) as FakeTray;
    item(item(tray.contextMenu.items, 'Position').submenu!, 'Left').click!();

    handle.setNote('hooks', 'note');
    const position = item(tray.contextMenu.items, 'Position').submenu!;

    expect(position.map(({ label, checked }) => ({ label, checked }))).toEqual([
      { label: 'Left', checked: true },
      { label: 'Right', checked: false },
    ]);
  });

  it('keeps Launch at login as last chosen when a note rebuilds the menu', () => {
    vi.stubGlobal('process', { ...process, platform: 'win32' });
    const handle = createTray({ edge: 'right', launchAtLogin: true }, noChoices());
    const tray = electron.trays.at(-1) as FakeTray;
    item(tray.contextMenu.items, 'Launch at login').click!();

    handle.setNote('hooks', 'note');

    expect(item(tray.contextMenu.items, 'Launch at login').checked).toBe(false);
  });

  it('opens the menu with the note on left-click on Windows', () => {
    const { tray } = trayWithNote();

    tray.emit('click');

    expect(tray.poppedUp).toEqual([tray.contextMenu]);
  });
});
