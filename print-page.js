// Loading and printing receipt HTML in a hidden window, with limits on both so
// a dead network or a silent printer driver can never leave the POS waiting.
//
// Pages are served from memory on a private scheme instead of a data: URL,
// which Chromium refuses above about 2 MB (a large embedded logo is enough).

const { protocol } = require('electron');

const SCHEME = 'pos-print';
const LOAD_WAIT_MS = 8000;
const PRINT_WAIT_MS = 25000;

const pages = new Map();
let nextId = 1;

// Must run before the app is ready. Electron takes this once, so any other
// scheme the app serves is passed in here.
function registerPrintScheme(others = []) {
  protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true } }, ...others]);
}

// Must run after the app is ready.
function servePrintPages() {
  protocol.handle(SCHEME, (request) => {
    const html = pages.get(request.url);
    return new Response(html === undefined ? '' : html, {
      status: html === undefined ? 404 : 200,
      headers: { 'content-type': 'text/html; charset=utf-8' }
    });
  });
}

// Keeps `html` available at the returned address until release() is called.
function addPage(html) {
  const url = `${SCHEME}://page/${nextId++}`;
  pages.set(url, html);
  return { url, release: () => pages.delete(url) };
}

// Waits for the page, but not for ever: if an image or font is still loading
// after the limit it is abandoned and the receipt prints without it.
async function loadPrintHtml(win, html, waitMs = LOAD_WAIT_MS) {
  const page = addPage(html);
  let timer;
  try {
    const load = win.loadURL(page.url);
    const slow = new Promise((resolve) => { timer = setTimeout(() => resolve('slow'), waitMs); });
    const outcome = await Promise.race([load.then(() => 'loaded'), slow]);
    if (outcome === 'slow') {
      load.catch(() => {}); // stopping the load rejects it
      win.webContents.stop();
      console.warn(`[Print] page still loading after ${waitMs / 1000}s; printing what has loaded`);
    }
  } finally {
    clearTimeout(timer);
    page.release();
  }
}

// Never rejects. timedOut means the outcome is UNKNOWN (the job may still come
// out of the printer), so the caller must not send it again.
function printOnce(win, options, waitMs = PRINT_WAIT_MS) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ success: false, timedOut: true, failureReason: 'print-timeout' }), waitMs);
    win.webContents.print(options, (success, failureReason) => {
      clearTimeout(timer);
      resolve({ success, timedOut: false, failureReason });
    });
  });
}

module.exports = { registerPrintScheme, servePrintPages, addPage, loadPrintHtml, printOnce, SCHEME };
