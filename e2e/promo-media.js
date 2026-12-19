// Part of `npm run test:electron`. Real windows, protocol and video decoding:
// promo files on the customer display, under the security policy the POS sends.
// The videos are made with ffmpeg; without it they are skipped.

const { app, BrowserWindow, protocol, screen } = require('electron');
const assert = require('assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { registerPrintScheme } = require('../print-page');
const { guardNavigation } = require('../window-safety');
const { createCustomerDisplay } = require('../customer-display');
const { SCHEME, MEDIA_PRIVILEGES, createPromoMedia } = require('../promo-media');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'virel-pos-e2e-media-'));
app.setPath('userData', path.join(dir, 'user'));
registerPrintScheme([MEDIA_PRIVILEGES]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, what, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await check()) return;
  throw new Error(`timed out: ${what}`);
}

function makeVideo(name, codec) {
  const file = path.join(dir, name);
  try {
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-t', '8',
      '-c:v', ...codec, '-b:v', '4M', '-pix_fmt', 'yuv420p', file]);
    return file;
  } catch (err) {
    console.log(`SKIPPED  ${name}: ffmpeg could not make it (${err.code || err.message})`);
    return null;
  }
}

async function run() {
  const policy = "default-src 'self'; script-src 'self'; img-src 'self' data: blob: https:; media-src 'self' data: blob: https:";
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': policy });
    res.end('<!doctype html><title>pos</title><body></body>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const pos = `http://127.0.0.1:${server.address().port}`;

  const data = new Map();
  const media = createPromoMedia({
    getStore: () => ({ get: (k) => data.get(k), set: (k, v) => data.set(k, v), delete: (k) => data.delete(k) })
  });
  protocol.handle(SCHEME, media.serve);

  const real = screen.getPrimaryDisplay();
  const pretend = new EventEmitter();
  pretend.getAllDisplays = () => [{ id: 1, bounds: real.bounds }, { id: 2, bounds: real.bounds }];
  pretend.getPrimaryDisplay = () => pretend.getAllDisplays()[0];
  pretend.getDisplayMatching = pretend.getPrimaryDisplay;

  const main = new BrowserWindow({ width: 900, height: 600 });
  const display = createCustomerDisplay({
    screen: pretend, appUrl: pos, getMainWindow: () => main,
    protect: (win, url) => guardNavigation(win, url), notify: () => {}
  });
  guardNavigation(main, pos, { customerDisplay: display });
  await main.loadURL(pos);
  main.focus();
  await main.webContents.executeJavaScript("!!window.open('/customer-display', 'cfd')", true);
  const find = () => BrowserWindow.getAllWindows().find((w) => w !== main);
  await until(() => find()?.isVisible() && find().webContents.getURL() === `${pos}/customer-display`, 'display window');
  const child = find();
  const page = (js) => child.webContents.executeJavaScript(js);
  const focused = BrowserWindow.getFocusedWindow();

  // What the display page does: show the file, or fall back when it fails.
  const show = (tag, url) => page(`new Promise((resolve) => {
    const el = document.createElement(${JSON.stringify(tag)});
    el.muted = true; el.loop = true; el.autoplay = true;
    el.addEventListener(${JSON.stringify(tag === 'img' ? 'load' : 'playing')}, () => resolve('shown'), { once: true });
    el.addEventListener('error', () => { el.remove(); resolve('fallback'); }, { once: true });
    el.src = ${JSON.stringify(url)};
    document.body.replaceChildren(el);
  })`);

  const png = path.join(dir, 'promo.png');
  fs.writeFileSync(png, (await main.webContents.capturePage()).toPNG());
  const chosen = await media.choose(png);
  assert.strictEqual(await show('img', chosen.media.url), 'shown');
  console.log('ok  a local picture shows despite the page security policy');

  for (const file of [makeVideo('promo.mp4', ['libx264']), makeVideo('promo.webm', ['libvpx', '-deadline', 'realtime'])]) {
    if (!file) continue;
    const { media: video } = await media.choose(file);
    assert.ok(video.size > 1024 * 1024, 'the test video should be over 1 MB');
    assert.strictEqual(await show('video', video.url), 'shown');
    await page("document.querySelector('video').currentTime = 6; true");
    await until(() => page("(() => { const v = document.querySelector('video'); return !v.seeking && v.currentTime >= 6; })()"), 'seek');
    await page("document.querySelector('video').currentTime = 7.5; true");
    await until(() => page("(() => { const v = document.querySelector('video'); return v.currentTime < 3 && !v.paused && !v.error; })()"), 'loop');
    console.log(`ok  ${path.extname(file).slice(1)} of ${(video.size / 1048576).toFixed(1)} MB plays, seeks and loops`);
  }

  const gone = (await media.choose(png)).media.url;
  fs.rmSync(png);
  assert.strictEqual(await show('img', gone), 'fallback');
  assert.strictEqual(await show('video', gone), 'fallback');
  assert.strictEqual((await media.current()).missing, true);
  console.log('ok  a missing file falls back');

  await page(`location.href = ${JSON.stringify(gone)}; true`);
  await sleep(1000);
  assert.strictEqual(child.webContents.getURL(), `${pos}/customer-display`);
  console.log('ok  the display cannot be navigated to a media address');

  assert.strictEqual(child.isFocused(), false);
  assert.strictEqual(BrowserWindow.getFocusedWindow(), focused);
  console.log('ok  the cashier window keeps focus throughout');
  server.close();
}

app.on('window-all-closed', () => {});
app.whenReady()
  .then(run)
  .then(() => { console.log('PASS'); app.exit(0); })
  .catch((err) => { console.error('FAIL', err); app.exit(1); });
