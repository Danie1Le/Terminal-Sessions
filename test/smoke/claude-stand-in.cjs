// Starts the built app with a stand-in page served for every https request the Peek's claude.ai
// view makes, from before its first load, and each page URL recorded on globalThis.claudePages.
// So a smoke test can see which claude.ai page the Peek opens on without the network or a sign-in.
const { app, session } = require('electron');

globalThis.claudePages = [];
// Registered before the app's own whenReady handler, so it is in place when claude.ai first loads.
app.whenReady().then(() => {
  session.fromPartition('persist:claude').protocol.handle('https', (request) => {
    if (!request.url.endsWith('/favicon.ico')) globalThis.claudePages.push(request.url);
    return new Response('<!doctype html><title>stand-in</title><p>stand-in</p>', { headers: { 'content-type': 'text/html' } });
  });
});
require('../../dist/main.js');
