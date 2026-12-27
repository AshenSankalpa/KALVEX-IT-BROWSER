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
const { execFile } = require('child_process');
const { EventEmitter } = require('events');
const { registerPrintScheme, servePrintPages } = require('../print-page');
const { guardNavigation, recoverFromFailures } = require('../window-safety');
const { createCustomerDisplay } = require('../customer-display');
const { registerHardReloadIpc } = require('../hard-reload');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'virel-pos-e2e-')));
registerPrintScheme();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, what, ms = 10000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await check()) return;
  throw new Error(`timed out: ${what}`);
}

let failDisplayOnce = false;
const posCacheHeaders = [];

const handle = (win) => String(win.getNativeWindowHandle().readBigUInt64LE());

// A real Windows touch or click on the middle of `target`, then a real key
// press. input.ps1 does neither unless the expected windows are really there.
function osInput(args) {
  const script = path.join(__dirname, 'input.ps1');
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...args],
      (error, stdout, stderr) => (error ? reject(new Error(stderr || error.message)) : resolve(stdout.trim())));
  });
}

async function tapTest(main, child, page) {
  await page(main, "document.querySelector('input').focus(); true");
  const area = child.getBounds();
  const point = screen.dipToScreenPoint({ x: area.x + Math.round(area.width / 2), y: area.y + Math.round(area.height / 2) });
  const mode = () => page(child, 'document.body.dataset.mode');
  let expected = 'cart';
  for (const kind of ['touch', 'click']) {
    const result = await osInput([kind, String(point.x), String(point.y), handle(child)]);
    if (result !== 'sent') {
      console.log(`SKIPPED  ${kind}: ${result}`);
      continue;
    }
    expected = expected === 'cart' ? 'qr' : 'cart';
    await until(async () => (await mode()) === expected, `${kind} switches the view`);
    await sleep(500);
    assert.strictEqual(child.isFocused(), false);
    assert.strictEqual(main.isFocused(), true);
    assert.strictEqual(await page(main, 'document.activeElement.tagName'), 'INPUT');
    console.log(`ok  a real ${kind} switches the view to ${expected}; the cashier window keeps focus`);
  }
  const typed = await osInput(['key', '0', '0', handle(main)]);
  if (typed !== 'sent') return console.log(`SKIPPED  key: ${typed}`);
  await until(async () => (await page(main, "document.querySelector('input').value")) === '7', 'key reaches the cashier');
  console.log('ok  typing after the taps lands in the cashier window');
}

async function run() {
  const server = http.createServer((req, res) => {
    if (req.url === '/') posCacheHeaders.push(req.headers['cache-control'] || '');
    const fail = failDisplayOnce && req.url === '/customer-display';
    if (fail) failDisplayOnce = false;
    res.writeHead(fail ? 503 : 200, { 'content-type': 'text/html' });
    // The display page switches between the cart and a QR view when tapped.
    const body = req.url === '/customer-display'
      ? `<body data-mode="cart" style="margin:0;height:100vh" onclick="this.dataset.mode = this.dataset.mode === 'cart' ? 'qr' : 'cart'">`
      : '<input autofocus>';
    res.end(`<!doctype html><title>${fail ? 'down' : 'pos'}</title>${body}`);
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
  await until(() => child.isVisible(), 'shown');
  // The whole screen, taskbar area included, with no frame around the page.
  assert.deepStrictEqual(child.getContentBounds(), real.bounds);
  assert.ok(child.isAlwaysOnTop());
  assert.ok(!child.isResizable() && !child.isMovable() && !child.isMinimizable());
  await page(main, 'window.cfd.focus(); true');
  await sleep(1000);
  assert.strictEqual(child.isFocusable(), false);
  assert.strictEqual(child.isFocused(), false);
  assert.strictEqual(stolen, 0);
  assert.strictEqual(BrowserWindow.getFocusedWindow(), focusedBefore);
  console.log(`ok  second screen: shown full screen without taking focus${focusedBefore ? '' : ' (Windows gave the test no focus to keep)'}`);

  await tapTest(main, child, page);

  registerHardReloadIpc(ipcMain, (event) => event.sender === main.webContents);
  await page(main, "localStorage.setItem('kept', '1'); window.old = true; window.onbeforeunload = () => false; true");
  await page(main, 'window.electronAPI.hardReload(); true');
  await until(async () => !main.webContents.isLoading() && (await page(main, 'window.old')) !== true, 'hard reload');
  assert.strictEqual(posCacheHeaders.at(-1), 'no-cache');
  assert.strictEqual(await page(main, "localStorage.getItem('kept')"), '1');
  assert.ok(!child.isDestroyed() && child.isVisible());
  assert.strictEqual(await page(child, 'window.got'), 'cart', 'the display page was not reloaded');
  console.log('ok  hard reload: past the cache, despite an unload warning; storage and display kept');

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

  // A popup for another site still opens, without the terminal bridge.
  await page(main, `window.open('${pos.replace('127.0.0.1', 'localhost')}/elsewhere', '_blank'); true`);
  await until(() => others().length === 2 && others().some((w) => w !== child && w.webContents.getURL().endsWith('/elsewhere')), 'other-site popup');
  const outside = others().find((w) => w !== child);
  assert.strictEqual(await page(outside, 'typeof window.electronAPI'), 'undefined');
  outside.destroy();
  console.log('ok  an other-site popup gets no terminal API');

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
