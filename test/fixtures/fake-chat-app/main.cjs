// A stand-in for the Claude desktop app's Code tab, for testing a reply typed into an app's
// message box. Run with `electron test/fixtures/fake-chat-app/main.cjs`, FAKE_CHAT_LOG naming the
// log file. It shows a list of chats and one message box; each message sent goes into the log file
// as one JSON line {chat, text}.
const { app, BrowserWindow, ipcMain } = require('electron');
const { appendFileSync } = require('node:fs');
const path = require('node:path');

const log = process.env.FAKE_CHAT_LOG;
app.setName('Fake Chat');
app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 900,
    height: 640,
    title: 'Fake Chat',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs') },
  });
  ipcMain.on('sent', (_event, message) => {
    appendFileSync(log, JSON.stringify(message) + '\n');
  });
  win.loadFile(path.join(__dirname, 'index.html'));
});
app.on('window-all-closed', () => app.quit());
