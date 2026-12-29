// Keeps the kiosk window on the POS site and brings it back after a failed load
// or a crash.

const { shell } = require('electron');
const { SCHEME, addPage } = require('./print-page');

const RETRY_DELAYS_MS = [5000, 10000, 20000, 30000];
const CRASH_WINDOW_MS = 5 * 60 * 1000;
const CRASH_LIMIT = 3;
const CRASH_DELAY_MS = 2000;
const CRASH_BACKOFF_MS = 60000;
const HANDOFF_PROTOCOLS = new Set(['mailto:', 'tel:', 'sms:']);

function parse(url) {
  try { return new URL(url); } catch (err) { return null; }
}

// The kiosk window carries window.electronAPI (printing, cash drawer), so it
// only ever shows the POS site. Popups for other sites still open, in an
// ordinary window without that bridge.
function guardNavigation(win, appUrl, { customerDisplay } = {}) {
  const origin = new URL(appUrl).origin;

  const onNavigate = (event, url) => {
    const target = parse(url);
    if (target && (target.origin === origin || target.protocol === `${SCHEME}:`)) return;
    event.preventDefault();
    if (target && HANDOFF_PROTOCOLS.has(target.protocol)) shell.openExternal(url);
    else console.warn(`[Window] blocked navigation away from the POS: ${target ? `${target.protocol}//${target.host}${target.pathname}` : '(unreadable address)'}`);
  };
  win.webContents.on('will-navigate', (event, url) => onNavigate(event, url));
  win.webContents.on('will-redirect', (event, url, isInPlace, isMainFrame) => {
    if (isMainFrame) onNavigate(event, url);
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    const target = parse(url);
    if (!target) return { action: 'deny' };
    if (HANDOFF_PROTOCOLS.has(target.protocol)) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    if (customerDisplay?.isDisplayUrl(url)) {
      return { action: 'allow', overrideBrowserWindowOptions: customerDisplay.windowOptions() };
    }
    // Same site (blob: receipts) and blank popups.
    if (target.origin === origin || url === 'about:blank') return { action: 'allow' };
    if (target.protocol === 'https:' || target.protocol === 'http:') {
      return { action: 'allow', overrideBrowserWindowOptions: { webPreferences: { preload: undefined } } };
    }
    return { action: 'deny' };
  });
  if (customerDisplay) {
    win.webContents.on('did-create-window', (child, { url }) => {
      if (customerDisplay.isDisplayUrl(url)) customerDisplay.attach(child);
    });
  }
}

function offlinePage(appUrl) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Reconnecting</title></head>
<body style="margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#090d16;color:#fff;font:18px system-ui,sans-serif;text-align:center">
<h2>Cannot reach the POS</h2><p>Check the internet connection. Trying again automatically.</p>
<a href="${appUrl}" style="margin-top:16px;padding:14px 28px;border-radius:8px;background:#2563eb;color:#fff;text-decoration:none">Retry now</a>
</body></html>`;
}

function recoverFromFailures(win, appUrl, { logEvent = () => {}, now = Date.now } = {}) {
  const origin = new URL(appUrl).origin;
  const offline = addPage(offlinePage(appUrl)); // kept for the life of the app
  let attempts = 0;
  let timer = null;
  let crashes = [];

  const retryLater = () => {
    if (timer) return;
    const delay = RETRY_DELAYS_MS[Math.min(attempts, RETRY_DELAYS_MS.length - 1)];
    attempts += 1;
    console.warn(`[Window] the POS did not load; retrying in ${delay / 1000}s`);
    win.loadURL(offline.url).catch(() => {});
    timer = setTimeout(() => {
      timer = null;
      if (!win.isDestroyed()) win.loadURL(appUrl).catch(() => {}); // did-fail-load handles it
    }, delay);
  };

  win.webContents.on('did-fail-load', (event, code, description, url, isMainFrame) => {
    const target = parse(url);
    // -3 = replaced by another navigation. manifest.json is the hardware
    // reset's scratch page, which reloads the app itself.
    if (!isMainFrame || code === -3 || !target || target.origin !== origin || target.pathname === '/manifest.json') return;
    retryLater();
  });

  // The server answering with an error page (restarting, deploying) is a failure too.
  win.webContents.on('did-navigate', (event, url, status) => {
    const target = parse(url);
    if (!target || target.origin !== origin) return;
    if (status >= 500) {
      retryLater();
      return;
    }
    attempts = 0;
    clearTimeout(timer);
    timer = null;
  });

  win.webContents.on('render-process-gone', (event, details) => {
    if (details.reason === 'clean-exit') return;
    crashes = [...crashes.filter((at) => now() - at < CRASH_WINDOW_MS), now()];
    const delay = crashes.length > CRASH_LIMIT ? CRASH_BACKOFF_MS : CRASH_DELAY_MS;
    console.error(`[Window] page process ended (${details.reason}); reloading in ${delay / 1000}s`);
    logEvent('page-gone', { reason: details.reason, exitCode: details.exitCode, recent: crashes.length });
    setTimeout(() => {
      if (!win.isDestroyed()) win.loadURL(appUrl).catch(() => {});
    }, delay);
  });
  // Recorded only: a long print can look like a hang, so nothing is killed.
  win.webContents.on('unresponsive', () => logEvent('page-unresponsive'));
  win.webContents.on('responsive', () => logEvent('page-responsive'));
}

module.exports = { guardNavigation, recoverFromFailures };
