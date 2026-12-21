const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { classifyKickFailure, formatKickLog, appendKickLog, MAX_LOG_BYTES } = require('../drawer-kick');

test('Windows refusing the job is told apart from a helper problem and a timeout', () => {
  const refused = classifyKickFailure('StartDocPrinter failed (Win32 error 1804)');
  assert.deepStrictEqual([refused.kind, refused.stage, refused.win32], ['queue', 'StartDocPrinter', 1804]);
  assert.match(refused.reason, /RAW/);
  assert.match(refused.hint, /not the drawer cable/);

  const noName = classifyKickFailure('OpenPrinter failed (Win32 error 1801)');
  assert.deepStrictEqual([noName.kind, noName.stage, noName.win32], ['queue', 'OpenPrinter', 1801]);
  assert.strictEqual(classifyKickFailure('WritePrinter failed (Win32 error 5)').reason, 'access denied');
  assert.strictEqual(classifyKickFailure('WritePrinter wrote 5 of 15 bytes').stage, 'WritePrinter');

  assert.strictEqual(classifyKickFailure('timed out after 20s').kind, 'timeout');
  assert.strictEqual(classifyKickFailure('print helper failed to load: blocked').kind, 'helper');
  assert.strictEqual(classifyKickFailure('could not start PowerShell: spawn failed').kind, 'helper');
  assert.strictEqual(classifyKickFailure('something else').kind, 'unknown');
  assert.strictEqual(classifyKickFailure(undefined).kind, 'unknown');
});

test('a log line names the printer, port, driver and the error', () => {
  const line = formatKickLog({
    ok: false, requested: 'CashierPrinter', printer: 'CashierPrinter', port: 'USB002', driver: 'POS-80-Series Driver',
    status: 'Normal', offline: false, processor: 'winprint', datatype: 'RAW', sharesPort: ['POS-80-Series'],
    kind: 'queue', stage: 'StartDocPrinter', win32: 1804, ms: 12, error: 'StartDocPrinter failed (Win32 error 1804)'
  }, new Date('2026-12-21T01:02:03Z'));
  assert.ok(line.startsWith('2026-12-21T01:02:03.000Z cash-drawer-kick result="FAILED"'));
  for (const part of ['printer="CashierPrinter"', 'port="USB002"', 'driver="POS-80-Series Driver"', 'sharesPort="POS-80-Series"', 'stage="StartDocPrinter"', 'win32="1804"', 'error="StartDocPrinter failed (Win32 error 1804)"']) {
    assert.ok(line.includes(part), part);
  }
  assert.ok(!line.includes('offline='), 'false and missing fields are left out');
  assert.ok(!line.includes('\n'));

  assert.match(formatKickLog({ ok: true, printer: 'CashierPrinter', ms: 8 }), /result="ok" printer="CashierPrinter" ms="8"$/);
  assert.match(formatKickLog({ skipped: true, kind: 'routing', error: 'a\n"b"' }), /result="skipped" kind="routing" error="a b"$/);
});

test('the log is appended, rotated when big, and never throws', () => {
  const files = new Map();
  const memory = {
    statSync: (f) => { if (!files.has(f)) throw new Error('none'); return { size: files.get(f).length }; },
    renameSync: (from, to) => { files.set(to, files.get(from)); files.delete(from); },
    appendFileSync: (f, text) => files.set(f, (files.get(f) || '') + text)
  };
  assert.strictEqual(appendKickLog('k.log', 'one', memory), true);
  assert.strictEqual(appendKickLog('k.log', 'two', memory), true);
  assert.strictEqual(files.get('k.log'), 'one\ntwo\n');
  files.set('k.log', 'x'.repeat(MAX_LOG_BYTES + 1));
  appendKickLog('k.log', 'three', memory);
  assert.strictEqual(files.get('k.log'), 'three\n');
  assert.strictEqual(files.get('k.log.old').length, MAX_LOG_BYTES + 1);
  assert.strictEqual(appendKickLog('k.log', 'x', { statSync() { throw new Error('x'); }, appendFileSync() { throw new Error('disk full'); } }), false);
});

test('the kick handler logs every kick and reports why one failed', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const kick = main.slice(main.indexOf('async function kickCashDrawer'), main.indexOf("ipcMain.handle('open-cash-drawer'"));
  assert.ok(kick.includes('classifyKickFailure(result.error)'));
  assert.strictEqual((kick.match(/recordKick\(/g) || []).length, 3, 'rejected, failed and sent');
  assert.match(kick, /return \{ success: true \};/, 'a good kick answers as before');
  assert.ok(kick.includes('sendRawToPrinter(deviceName, CASH_DRAWER_KICK_BYTES)'));
});

test("the terminal diagnostic uses the same raw sender as the app", () => {
  const csOf = (text) => { const m = /(?:RAW_PRINTER_CS = `|\$src = @')\r?\n([\s\S]*?)\r?\n(?:`;|'@)/.exec(text); return m && m[1].replace(/\r\n/g, '\n'); };
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const script = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'diagnose-drawer.ps1'), 'utf8');
  assert.ok(csOf(main) && csOf(main).includes('public static string Send'));
  assert.strictEqual(csOf(script), csOf(main));
});
