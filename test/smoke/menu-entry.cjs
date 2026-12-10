// Starts the built app with every menu it builds recorded on globalThis.trayMenus, so a smoke test
// can choose a tray item: the OS gives tests no way to click the tray itself. Its requests are
// recorded too (network-log.cjs), like the first copy's.
require('./diag.cjs'); // TEMPORARY (#155)
const { Menu } = require('electron');

const build = Menu.buildFromTemplate.bind(Menu);
globalThis.trayMenus = [];
Menu.buildFromTemplate = (template) => {
  globalThis.trayMenus.push(template);
  return build(template);
};
require('./network-log.cjs');
