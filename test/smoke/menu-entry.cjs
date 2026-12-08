// Starts the built app with every menu it builds recorded on globalThis.trayMenus, so a smoke test
// can choose a tray item: the OS gives tests no way to click the tray itself. claude.ai is stood in
// for (claude-stand-in.cjs), so these copies need no network either.
const { Menu } = require('electron');

const build = Menu.buildFromTemplate.bind(Menu);
globalThis.trayMenus = [];
Menu.buildFromTemplate = (template) => {
  globalThis.trayMenus.push(template);
  return build(template);
};
require('./claude-stand-in.cjs');
