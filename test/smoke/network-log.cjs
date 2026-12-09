// Starts the built app with every request it makes appended to the file NETWORK_LOG, one URL per
// line: each request of every session's pages (webRequest), and each host name the main process
// looks up (Node's dns.lookup, which its sockets and fetch go through). So a smoke test can show
// where the app reached across a whole run (#61: never claude.ai). The fake `claude` starts
// through fake-claude-spawn.cjs.
const { appendFileSync } = require('node:fs');
const dns = require('node:dns');
const { app, session } = require('electron');

const write = (line) => appendFileSync(process.env.NETWORK_LOG, `${line}\n`);

const lookup = dns.lookup;
dns.lookup = function (hostname, ...rest) {
  write(`dns:${hostname}`);
  return lookup.call(this, hostname, ...rest);
};

// A session keeps one onBeforeRequest listener, so recording one twice just replaces it.
const record = (s) =>
  s.webRequest.onBeforeRequest((details, callback) => {
    write(details.url);
    callback({});
  });
// Every session, including any the app makes later, from before the app's own whenReady handler.
app.on('session-created', record);
app.whenReady().then(() => record(session.defaultSession));
require('./fake-claude-spawn.cjs');
require('../../dist/main.js');
