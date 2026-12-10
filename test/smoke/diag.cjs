// TEMPORARY (#155 investigation): logs what shows, hides and closes windows to DIAG_LOG.
const { appendFileSync } = require('node:fs');
const { app, BrowserWindow, screen, powerMonitor } = require('electron');

const file = process.env.DIAG_LOG;
if (file) {
  Error.stackTraceLimit = 25;
  const t0 = Date.now();
  const log = (line) => appendFileSync(file, `${new Date().toISOString()} [${process.pid} +${Date.now() - t0}] ${line}\n`);
  const where = () =>
    new Error().stack
      .split('\n')
      .slice(3, 14)
      .map((l) => l.trim().replace(/^at /, '').replace(/\(.*[\\/]/, '('))
      .join(' < ');
  const title = (w) => {
    try {
      return w.isDestroyed() ? '(destroyed)' : w.getTitle();
    } catch {
      return '?';
    }
  };
  const proto = Object.getPrototypeOf(BrowserWindow.prototype);
  for (const name of ['hide', 'show', 'showInactive', 'focus', 'close']) {
    const target = name in BrowserWindow.prototype ? BrowserWindow.prototype : proto;
    const orig = target[name];
    if (typeof orig !== 'function') continue;
    BrowserWindow.prototype[name] = function (...args) {
      log(`${name} "${title(this)}" from ${where()}`);
      return orig.apply(this, args);
    };
  }
  for (const name of ['hide', 'show', 'focus']) {
    const orig = app[name];
    app[name] = function (...args) {
      log(`app.${name} from ${where()}`);
      return orig.apply(this, args);
    };
  }
  app.on('browser-window-focus', (_e, w) => log(`focus-event "${title(w)}"`));
  app.on('browser-window-blur', (_e, w) => log(`blur-event "${title(w)}"`));
  app.on('did-become-active', () => log('app did-become-active'));
  app.on('did-resign-active', () => log('app did-resign-active'));
  app.whenReady().then(() => {
    for (const ev of ['display-added', 'display-removed', 'display-metrics-changed'])
      screen.on(ev, (_e, display, changed) => log(`screen ${ev} ${JSON.stringify(changed ?? null)} display=${JSON.stringify(display?.bounds)} wa=${JSON.stringify(screen.getPrimaryDisplay().workArea)}`));
    for (const ev of ['lock-screen', 'unlock-screen', 'suspend', 'resume', 'user-did-become-active', 'user-did-resign-active'])
      powerMonitor.on(ev, () => log(`power ${ev}`));
    const seen = new Map();
    setInterval(() => {
      for (const w of BrowserWindow.getAllWindows()) {
        const now = `${w.isVisible()}`;
        if (seen.get(w) !== now) {
          seen.set(w, now);
          log(`isVisible "${title(w)}" = ${now}`);
        }
      }
    }, 50);
    log(`ready wa=${JSON.stringify(screen.getPrimaryDisplay().workArea)}`);
  });
}
