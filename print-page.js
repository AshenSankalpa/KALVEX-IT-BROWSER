// Loading and printing receipt HTML in a hidden window, with limits on both so
// a dead network or a silent printer driver can never leave the POS waiting,
// and a page that did not arrive is never printed as a blank slip.
//
// Pages are served from memory on a private scheme instead of a data: URL,
// which Chromium refuses above about 2 MB (a large embedded logo is enough).

const { protocol } = require('electron');

const SCHEME = 'pos-print';
const LOAD_WAIT_MS = 8000;
const PRINT_WAIT_MS = 25000;
const RETRY_WAIT_MS = 4000;
const CHECK_WAIT_MS = 4000;

// A remote stylesheet @import stops the page being read until it arrives.
const REMOTE_IMPORT = /@import\s+(?:url\(\s*(["']?)https?:\/\/.*?\1\s*\)|(["'])https?:\/\/.*?\2)[^;<{}]*;?/gi;
// Added after the document: it is only there if the parser reached the end.
const END_MARK = '<template data-print-end></template>';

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

// Waits for the page, but not for ever. Resolves true if it was given up on.
async function loadWithin(win, html, waitMs) {
  const page = addPage(html + END_MARK);
  let timer;
  try {
    const load = win.loadURL(page.url);
    const slow = new Promise((resolve) => { timer = setTimeout(() => resolve('slow'), waitMs); });
    const outcome = await Promise.race([load.then(() => 'loaded'), slow]);
    if (outcome !== 'slow') return false;
    load.catch(() => {}); // stopping the load rejects it
    win.webContents.stop();
    return true;
  } finally {
    clearTimeout(timer);
    page.release();
  }
}

// True when the whole document was read and it has something to put on paper.
async function isPrintable(win) {
  let timer;
  const gaveUp = new Promise((resolve) => { timer = setTimeout(() => resolve(false), CHECK_WAIT_MS); });
  try {
    return await Promise.race([win.webContents.executeJavaScript(`
      !!document.querySelector('template[data-print-end]') &&
      !!(document.body.innerText.trim() || document.body.querySelector('img, svg, canvas'))
    `), gaveUp]);
  } finally {
    clearTimeout(timer);
  }
}

// An image or font still loading after the limit is abandoned and the receipt
// prints without it. A stylesheet @import that is still loading leaves the page
// unread, so it is loaded again without the remote ones. Rejects, so that
// nothing is printed, if there is still no whole page.
async function loadPrintHtml(win, html, waitMs = LOAD_WAIT_MS, retryMs = RETRY_WAIT_MS) {
  const slow = await loadWithin(win, html, waitMs);
  if (slow) console.warn(`[Print] page still loading after ${waitMs / 1000}s; printing what has loaded`);
  if (await isPrintable(win)) return;

  const local = html.replace(REMOTE_IMPORT, '');
  if (slow && local !== html) {
    console.warn('[Print] a remote stylesheet held the page back; loading it again without it');
    await loadWithin(win, local, retryMs);
    if (await isPrintable(win)) return;
  }
  console.error(`[Print] nothing printed: the page is blank or incomplete (${html.length} characters, slow load: ${slow})`);
  throw new Error('The page to print did not load completely, so nothing was printed. Check the internet connection and print again.');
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
