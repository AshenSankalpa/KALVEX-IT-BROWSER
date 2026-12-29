const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { createIdleLock, idleMinutes } = require('../idle-lock');
const { lockProduction } = require('../production-lock');
const { formatEvent } = require('../app-log');

test('idle lock is off by default and locks once per idle stretch', () => {
  for (const value of [0, undefined, 'x', -1, 9999]) assert.strictEqual(idleMinutes(value), 0);
  let idle = 0;
  let locks = 0;
  const make = (minutes) => createIdleLock({ minutes, getIdleSeconds: () => idle, lock: () => { locks += 1; } });
  const off = make(0);
  idle = 100000;
  off.check();
  assert.strictEqual(off.start(), null);
  assert.strictEqual(locks, 0);
  const on = make(5);
  idle = 299; on.check();
  idle = 300; on.check(); on.check();
  assert.strictEqual(locks, 1);
  idle = 1; on.check();
  idle = 400; on.check();
  assert.strictEqual(locks, 2);
});

test('only the installed app is locked down', () => {
  const make = (isPackaged, debugging) => Object.assign(new EventEmitter(), {
    isPackaged, exited: null, exit(code) { this.exited = code; }, commandLine: { hasSwitch: () => debugging }
  });
  const dev = make(false, true);
  lockProduction(dev);
  assert.strictEqual(dev.listenerCount('web-contents-created'), 0);

  const debugged = make(true, true);
  assert.strictEqual(lockProduction(debugged), true);
  assert.strictEqual(debugged.exited, 1);

  const installed = make(true, false);
  lockProduction(installed);
  const contents = Object.assign(new EventEmitter(), { closed: 0, closeDevTools() { this.closed += 1; } });
  installed.emit('web-contents-created', {}, contents);
  contents.emit('devtools-opened');
  let stopped = false;
  contents.emit('will-attach-webview', { preventDefault: () => { stopped = true; } });
  assert.ok(contents.closed === 1 && stopped);
});

test('the event log holds names and codes', () => {
  assert.strictEqual(formatEvent('page-gone', { reason: 'crashed', exitCode: 5, extra: undefined }, new Date(0)),
    '1970-01-01T00:00:00.000Z page-gone reason="crashed" exitCode=5');
});
