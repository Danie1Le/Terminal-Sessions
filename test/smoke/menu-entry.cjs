// Starts the built app with every menu it builds recorded on globalThis.trayMenus, so a smoke test
// can choose a tray item: the OS gives tests no way to click the tray itself. Its requests are
// recorded too (network-log.cjs), like the first copy's, and so are its windows' show and hide calls
// (below), which the smoke tests read for visibility on macOS.
const { BrowserWindow, Menu, nativeTheme } = require('electron');

const build = Menu.buildFromTemplate.bind(Menu);
globalThis.trayMenus = [];
Menu.buildFromTemplate = (template) => {
  globalThis.trayMenus.push(template);
  return build(template);
};

// Whether the app has a window shown, from its own show and hide calls, as globalThis.shownByApp(w),
// and how many times it has shown it (globalThis.showsOf(w)). macOS's BrowserWindow.isVisible()
// can't say: Electron 45 returns false there whenever macOS reports the window on screen
// (`occlusionState == Visible`), so it depends on the display's state, not on the app (#155).
const shown = new WeakSet();
const shows = new WeakMap();
for (const [method, showing] of [['show', true], ['showInactive', true], ['hide', false]]) {
  const call = BrowserWindow.prototype[method];
  BrowserWindow.prototype[method] = function (...args) {
    if (showing) {
      shown.add(this);
      shows.set(this, (shows.get(this) ?? 0) + 1);
    } else shown.delete(this);
    return call.apply(this, args);
  };
}
globalThis.shownByApp = (w) => shown.has(w);
globalThis.showsOf = (w) => shows.get(w) ?? 0;

// Every value the app sets nativeTheme.themeSource to, in order, as globalThis.themeSources: the
// value alone can't say whether the app set it at start-up where the system's own is the same (#160).
const themeSource = Object.getOwnPropertyDescriptor(nativeTheme, 'themeSource');
globalThis.themeSources = [];
Object.defineProperty(nativeTheme, 'themeSource', {
  ...themeSource,
  set(value) {
    globalThis.themeSources.push(value);
    themeSource.set.call(this, value);
  },
});
require('./network-log.cjs');
