const test = require('node:test');
const assert = require('node:assert');
const { guardIpc } = require('../ipc-guard');

const POS = 'https://pos.example';

function setup() {
  const handlers = {};
  const ipcMain = { handle: (c, fn) => { handlers[c] = fn; }, on: (c, fn) => { handlers[c] = fn; }, removeHandler: (c) => { delete handlers[c]; } };
  const main = { mainFrame: null };
  const ipc = guardIpc(ipcMain, { appUrl: POS, recoveryScheme: 'pos-print', getMainWindow: () => ({ webContents: main }) });
  const from = (url, sender = main, embedded = false) => {
    const frame = { url };
    sender.mainFrame = embedded ? { url } : frame;
    return { sender, senderFrame: frame };
  };
  return { handlers, ipc, from };
}

test('privileged commands answer only the POS main frame', () => {
  const { handlers, ipc, from } = setup();
  let runs = 0;
  ipc.handle('open-cash-drawer', (event, payload) => { runs += 1; return { success: true, payload }; });
  ipc.on('print-kot', () => { runs += 1; });
  assert.deepStrictEqual(handlers['open-cash-drawer'](from(`${POS}/pos`), 7), { success: true, payload: 7 });
  handlers['print-kot'](from(`blob:${POS}/receipt`, { mainFrame: null }));
  assert.strictEqual(runs, 2);
  for (const event of [from('https://evil.example/'), from('pos-print://page/1'), from('about:blank'),
    from(`${POS}/pos`, undefined, true), { sender: {}, senderFrame: null }]) {
    assert.strictEqual(handlers['open-cash-drawer'](event).success, false);
    handlers['print-kot'](event);
  }
  assert.strictEqual(runs, 2);
});

test('the reconnecting page keeps window controls in the cashier window only', () => {
  const { handlers, ipc, from } = setup();
  ipc.handle('minimize-window', () => 'done');
  assert.strictEqual(handlers['minimize-window'](from('pos-print://page/1')), 'done');
  assert.strictEqual(handlers['minimize-window'](from('pos-print://page/1', { mainFrame: null })).success, false);
  assert.strictEqual(handlers['minimize-window'](from('https://evil.example/')).success, false);
});
