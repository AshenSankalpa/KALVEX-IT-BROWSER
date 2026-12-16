// Run with `npm run test:electron`. Drives the real preload.js and the real
// Windows encryption from a hidden window. No printer is renamed or printed to.

const { app, BrowserWindow, ipcMain, safeStorage } = require('electron');
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const Store = require('electron-store');
const { createSavedLogin, registerSavedLoginIpc } = require('../saved-login');

const PIN = '739154';
const PASSWORD = 'e2e-password-only';
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'virel-pos-e2e-'));
app.setPath('userData', userData);

async function run() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><title>pos</title>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const pos = `http://127.0.0.1:${server.address().port}`;
  const elsewhere = `http://localhost:${server.address().port}`;
  const allowed = (event) => new URL(event.senderFrame.url).origin === pos;

  // preload.js also restores the hardware setup; nothing to restore here.
  ipcMain.on('hardware-mirror-load', (event) => { event.returnValue = {}; });
  ipcMain.handle('hardware-mirror-sync', () => ({}));

  const store = new Store({ name: 'terminal-login' });
  registerSavedLoginIpc(ipcMain, createSavedLogin({ safeStorage, getStore: () => store }), allowed);

  let asked = null;
  ipcMain.handle('print-page-to-printer', (event, input) => { asked = input; return { success: true, error: null }; });

  const win = new BrowserWindow({
    show: false,
    webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  await win.loadURL(pos);
  const page = (js) => win.webContents.executeJavaScript(`window.electronAPI.${js}`);
  const file = () => fs.readFileSync(path.join(userData, 'terminal-login.json'), 'utf8');

  assert.ok(safeStorage.isEncryptionAvailable(), 'this computer cannot encrypt');
  const login = JSON.stringify({ username: 'shop@example.com', password: PASSWORD, pin: PIN, securityPin: PIN });
  assert.deepStrictEqual(await page(`saveLogin(${login})`), { success: true });
  for (const secret of [PIN, PASSWORD, 'shop@example.com']) assert.ok(!file().includes(secret), `${secret} is in the file`);
  const onDisk = JSON.parse(safeStorage.decryptString(Buffer.from(JSON.parse(file()).login, 'base64')));
  assert.deepStrictEqual(onDisk, { username: 'shop@example.com', password: PASSWORD });
  assert.deepStrictEqual((await page('getSavedLogin()')).credentials, onDisk);
  console.log('ok  saved login is encrypted on disk and holds no PIN');

  assert.strictEqual((await page(`saveLogin({ pin: '${PIN}' })`)).success, false);
  assert.deepStrictEqual((await page('getSavedLogin()')).credentials, onDisk);
  console.log('ok  a PIN on its own is rejected');

  await win.loadURL(elsewhere);
  assert.strictEqual((await page('getSavedLogin()')).success, false);
  assert.strictEqual((await page('clearSavedLogin()')).success, false);
  console.log('ok  another site can read or clear nothing');
  await win.loadURL(pos);

  await page('clearSavedLogin()');
  assert.strictEqual((await page('getSavedLogin()')).credentials, null);
  assert.ok(!file().includes('login"'), 'the entry is still in the file');
  console.log('ok  unchecking removes it');

  assert.deepStrictEqual(await page("printPageToPrinter('A4Printer', 1)"), { success: true, error: null });
  assert.deepStrictEqual(asked, { printerName: 'A4Printer', landscape: true });
  asked = null;
  assert.strictEqual((await page('printPageToPrinter(5)')).success, false);
  assert.strictEqual(asked, null);
  assert.strictEqual(await win.webContents.executeJavaScript('typeof window.electronAPI.setA4Printer'), 'undefined');
  console.log('ok  report printing is exposed and nothing can rename a printer');

  server.close();
}

app.on('window-all-closed', () => {});
app.whenReady()
  .then(run)
  .then(() => { console.log('PASS'); app.exit(0); })
  .catch((err) => { console.error('FAIL', err); app.exit(1); });
