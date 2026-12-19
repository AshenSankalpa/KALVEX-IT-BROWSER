const test = require('node:test');
const assert = require('node:assert');
const { registerHardReloadIpc } = require('../hard-reload');

test('hard reload is only for the page it is allowed for', () => {
  let handler;
  let reloads = 0;
  registerHardReloadIpc({ handle: (channel, fn) => { handler = fn; } }, (event) => event.ok);
  const sender = { once() {}, reloadIgnoringCache() { reloads += 1; } };
  assert.throws(() => handler({ ok: false, sender }), /Not allowed/);
  assert.strictEqual(reloads, 0);
  assert.deepStrictEqual(handler({ ok: true, sender }), { success: true });
  assert.strictEqual(reloads, 1);
});
