// Part of `npm run test:electron`. Real windows, the real preload.js, window
// guard and customer display module. The second screen is pretended (it has the
// real screen's bounds), so this runs on a one-screen PC. It briefly shows
// windows on screen.

const { app, BrowserWindow, ipcMain, screen } = require('electron');
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { registerPrintScheme, servePrintPages } = require('../print-page');
const { guardNavigation, recoverFromFailures } = require('../window-safety');
const { createCustomerDisplay } = require('../customer-display');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'virel-pos-e2e-')));
registerPrintScheme();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, what, ms = 10000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await check()) return;
  throw new Error(`timed out: ${what}`);
}

let failDisplayOnce = false;

async function run() {
  const server = http.createServer((req, res) => {
    const fail = failDisplayOnce && req.url === '/customer-display';
    if (fail) failDisplayOnce = false;
    res.writeHead(fail ? 503 : 200, { 'content-type': 'text/html' });
    res.end(`<!doctype html><title>${fail ? 'down' : 'pos'}</title><input autofocus>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const pos = `http://127.0.0.1:${server.address().port}`;
  servePrintPages();
  ipcMain.on('hardware-mirror-load', (event) => { event.returnValue = {}; });
  ipcMain.handle('hardware-mirror-sync', () => ({}));

  const real = screen.getPrimaryDisplay();
  const cashierScreen = { id: 1001, bounds: real.bounds };
  const pretend = new EventEmitter();
  pretend.displays = [cashierScreen];
  pretend.getAllDisplays = () => pretend.displays;
  pretend.getPrimaryDisplay = () => cashierScreen;
  pretend.getDisplayMatching = () => cashierScreen;

  const main = new BrowserWindow({
    width: 900, height: 600,
    webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  const messages = [];
  const display = createCustomerDisplay({
    screen: pretend, appUrl: pos, getMainWindow: () => main,
    protect: (win, url) => { guardNavigation(win, url); recoverFromFailures(win, url); },
    notify: (message) => messages.push(message)
  });
  guardNavigation(main, pos, { customerDisplay: display });
  await main.loadURL(pos);
  main.focus();
  const page = (win, js) => win.webContents.executeJavaScript(js, true);
  const others = () => BrowserWindow.getAllWindows().filter((w) => w !== main);
  let stolen = 0;
  app.on('browser-window-focus', (event, win) => { if (win !== main) stolen += 1; });
  const focusedBefore = BrowserWindow.getFocusedWindow();

  await page(main, "window.cfd = window.open('/customer-display', 'virel_cfd', 'left=1920,top=0,width=1024,height=768'); true");
  await until(() => others().length === 1 && others()[0].webContents.getURL() === `${pos}/customer-display`, 'display window');
  const child = others()[0];
  await sleep(1000);
  assert.strictEqual(child.isVisible(), false);
  assert.strictEqual(messages.length, 1);
  console.log('ok  one screen: the display stays hidden and the cashier is told');

  assert.strictEqual(await page(child, 'typeof window.electronAPI'), 'undefined');
  assert.strictEqual(child.webContents.getLastWebPreferences().preload, undefined);
  console.log('ok  the display has no terminal or saved-login API');

  await page(child, "window.got = null; new BroadcastChannel('virel_pos_cfd_channel').onmessage = (e) => { window.got = e.data; }; true");
  await page(main, "new BroadcastChannel('virel_pos_cfd_channel').postMessage('cart'); true");
  await until(async () => (await page(child, 'window.got')) === 'cart', 'cart message');
  console.log('ok  the cart reaches it over BroadcastChannel');

  pretend.displays = [cashierScreen, { id: 1002, bounds: real.bounds }];
  pretend.emit('display-added');
  await until(() => child.isVisible() && child.isFullScreen(), 'shown full screen');
  await page(main, 'window.cfd.focus(); true');
  await sleep(1000);
  assert.strictEqual(child.isFocusable(), false);
  assert.strictEqual(child.isFocused(), false);
  assert.strictEqual(stolen, 0);
  assert.strictEqual(BrowserWindow.getFocusedWindow(), focusedBefore);
  console.log(`ok  second screen: shown full screen without taking focus${focusedBefore ? '' : ' (Windows gave the test no focus to keep)'}`);

  pretend.displays = [cashierScreen];
  pretend.emit('display-removed');
  await until(() => !child.isVisible(), 'hidden again');
  console.log('ok  unplugging the second screen hides it');

  failDisplayOnce = true;
  child.webContents.reload();
  await until(() => child.webContents.getURL().startsWith('pos-print:'), 'reconnecting page');
  await until(() => child.webContents.getURL() === `${pos}/customer-display`, 'retry', 15000);
  console.log('ok  a failed load shows the reconnecting page and retries');

  await page(main, "window.open('/receipt', '_blank', 'width=300,height=200'); true");
  await until(() => others().length === 2, 'ordinary popup');
  const popup = others().find((w) => w !== child);
  assert.strictEqual(popup.isFocusable(), true);
  popup.destroy();
  console.log('ok  other same-site popups are ordinary windows');

  let allClosed = false;
  app.once('window-all-closed', () => { allClosed = true; });
  main.close();
  await until(() => child.isDestroyed() && allClosed, 'closed with the cashier window');
  console.log('ok  closing the cashier window closes the display');

  server.close();
}

app.on('window-all-closed', () => {});
app.whenReady()
  .then(run)
  .then(() => { console.log('PASS'); app.exit(0); })
  .catch((err) => { console.error('FAIL', err); app.exit(1); });
