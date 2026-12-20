const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

// print-page.js only needs `protocol` from electron, and only at start-up.
const load = Module._load;
Module._load = (request, ...rest) => (request === 'electron' ? { protocol: {} } : load(request, ...rest));
const { loadPrintHtml } = require('../print-page');
Module._load = load;

// One entry per expected load: { stalls, printable }.
function fakeWindow(loads) {
  const win = { loaded: 0, stopped: 0 };
  let current;
  win.loadURL = () => {
    current = loads[win.loaded++];
    return current.stalls ? new Promise(() => {}) : Promise.resolve();
  };
  win.webContents = {
    stop: () => { win.stopped++; },
    executeJavaScript: async () => current.printable
  };
  return win;
}

const IMPORT = "<style>@import url('https://fonts.googleapis.com/css2?family=A:wght@400;700&display=swap');</style><p>TOTAL</p>";

test('a page that loads whole is used as it is', async () => {
  const win = fakeWindow([{ printable: true }]);
  await loadPrintHtml(win, IMPORT, 20, 20);
  assert.equal(win.loaded, 1);
});

test('a stalled image or font does not reload a page that is already whole', async () => {
  const win = fakeWindow([{ stalls: true, printable: true }]);
  await loadPrintHtml(win, IMPORT, 20, 20);
  assert.equal(win.loaded, 1);
  assert.equal(win.stopped, 1);
});

test('a page held back by a remote stylesheet is loaded again without it', async () => {
  const win = fakeWindow([{ stalls: true, printable: false }, { printable: true }]);
  await loadPrintHtml(win, IMPORT, 20, 20);
  assert.equal(win.loaded, 2);
});

test('nothing is printed when the page is still incomplete', async () => {
  const win = fakeWindow([{ stalls: true, printable: false }, { stalls: true, printable: false }]);
  await assert.rejects(loadPrintHtml(win, IMPORT, 20, 20), /nothing was printed/);
});

test('a blank payload is refused', async () => {
  const win = fakeWindow([{ printable: false }]);
  await assert.rejects(loadPrintHtml(win, '<div></div>', 20, 20), /nothing was printed/);
  assert.equal(win.loaded, 1);
});
