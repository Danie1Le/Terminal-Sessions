// A stand-in for the Claude desktop app's Code tab, for testing a reply typed into an app's
// message box. Run with `electron test/fixtures/fake-chat-app/main.cjs`, FAKE_CHAT_LOG naming the
// log file. It shows a list of chats and one message box; each message sent goes into the log file
// as one JSON line {chat, text}. With FAKE_CHAT_STEAL set, a second window ("Fake Other") takes
// the focus as soon as the message box holds that text, as another app can mid-reply.
const { app, BrowserWindow, ipcMain } = require('electron');
const { appendFileSync } = require('node:fs');
const path = require('node:path');

const log = process.env.FAKE_CHAT_LOG;
const steal = process.env.FAKE_CHAT_STEAL ?? '';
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
  // Made up front, hidden, so taking the focus is quick.
  const other = steal ? new BrowserWindow({ width: 400, height: 300, show: false, title: 'Fake Other' }) : null;
  other?.loadURL('data:text/html,<title>Fake Other</title><textarea autofocus></textarea>');
  ipcMain.on('steal', () => {
    other?.show();
    other?.focus();
  });
  win.loadFile(path.join(__dirname, 'index.html'), { query: { steal } });
});
app.on('window-all-closed', () => app.quit());
