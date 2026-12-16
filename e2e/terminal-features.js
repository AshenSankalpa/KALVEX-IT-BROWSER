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
const { createA4Printer, registerA4PrinterIpc } = require('../a4-printer');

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

  let names = ['CashierPrinter', 'Office Laser'];
  registerA4PrinterIpc(ipcMain, createA4Printer({
    listPrinters: async () => names.map((name) => ({ name })),
    receiptPrinters: () => ['CashierPrinter'],
    isSheetPrinter: async (name) => name === 'Office Laser',
    forgetPrinter: () => {},
    confirm: async () => true,
    rename: async (from, to) => { names = names.map((n) => (n === from ? to : n)); return 'OK'; }
  }), allowed);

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
  assert.strictEqual((await page("setA4Printer('Office Laser')")).code, 'NOT_ALLOWED');
  console.log('ok  another site can read, clear or rename nothing');
  await win.loadURL(pos);

  await page('clearSavedLogin()');
  assert.strictEqual((await page('getSavedLogin()')).credentials, null);
  assert.ok(!file().includes('login"'), 'the entry is still in the file');
  console.log('ok  unchecking removes it');

  assert.strictEqual((await page('getA4Printer()')).configured, false);
  assert.strictEqual((await page('setA4Printer(5)')).code, 'BAD_NAME');
  assert.strictEqual((await page("setA4Printer('CashierPrinter')")).code, 'RECEIPT_PRINTER');
  assert.strictEqual((await page("setA4Printer('Office Laser')")).name, 'A4printer');
  assert.strictEqual((await page('getA4Printer()')).configured, true);
  console.log('ok  A4 printer setup works from the page');

  server.close();
}

app.on('window-all-closed', () => {});
app.whenReady()
  .then(run)
  .then(() => { console.log('PASS'); app.exit(0); })
  .catch((err) => { console.error('FAIL', err); app.exit(1); });
