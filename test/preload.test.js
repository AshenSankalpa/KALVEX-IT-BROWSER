const test = require('node:test');
const assert = require('node:assert');
const Module = require('module');

test('the saved POS state is parsed only when it changed, and print payloads are not logged', async (t) => {
  const store = new Map([['virel-pos-storage', JSON.stringify({ state: { hardware: { billPrinter: { name: 'A' } } } })]]);
  const sent = [];
  const logged = [];
  let tick;
  let onHide;
  let api;
  let clock = 1000000;
  const load = Module._load;
  const real = { parse: JSON.parse, log: console.log, now: Date.now, setInterval: global.setInterval };
  let parses = 0;
  t.after(() => {
    Module._load = load;
    Object.assign(console, { log: real.log });
    Object.assign(JSON, { parse: real.parse });
    Date.now = real.now;
    global.setInterval = real.setInterval;
    delete global.localStorage;
    delete global.window;
  });
  Module._load = function (request, ...rest) {
    if (request !== 'electron') return load.call(this, request, ...rest);
    return {
      contextBridge: { exposeInMainWorld: (name, value) => { api = value; } },
      ipcRenderer: {
        send: () => {},
        sendSync: () => ({}),
        invoke: async (channel, data) => { if (channel === 'hardware-mirror-sync') sent.push(data); return {}; }
      }
    };
  };
  global.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) };
  global.window = { addEventListener: (name, fn) => { onHide = fn; } };
  global.setInterval = (fn) => { tick = fn; return 0; };
  Date.now = () => clock;
  JSON.parse = (...args) => { parses += 1; return real.parse(...args); };
  console.log = (...args) => logged.push(args.join(' '));

  require('../preload');
  const run = async (ms) => { clock += ms; tick(); await new Promise((resolve) => setImmediate(resolve)); };
  assert.strictEqual(parses, 1);

  await run(2000);
  await run(2000);
  assert.strictEqual(parses, 1, 'unchanged state is not parsed again');
  assert.strictEqual(sent.length, 1, 'and is not sent again');

  store.set('virel-pos-storage', JSON.stringify({ state: { hardware: { billPrinter: { name: 'B' } } } }));
  await run(2000);
  assert.strictEqual(parses, 1, 'a changed state waits for the throttle');
  await run(10000);
  assert.strictEqual(parses, 2);
  assert.strictEqual(sent.at(-1).live.billPrinter.name, 'B');

  store.set('virel-pos-storage', '{ broken');
  onHide();
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(sent.at(-1).live, null, 'leaving the page reads it at once');

  await api.sendPrintJob({ htmlContent: 'Customer 0771234567' });
  await api.printReceiptSilent({ html: 'Customer 0771234567' });
  assert.ok(!logged.join('\n').includes('0771234567'));
});
