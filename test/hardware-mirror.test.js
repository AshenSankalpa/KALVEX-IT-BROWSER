const test = require('node:test');
const assert = require('node:assert');
const { reconcile, SAVED_KEY, ASSIGNMENTS_KEY } = require('../hardware-mirror');

const configured = { name: 'Bill Printer', connectionType: 'QZ', qzPrinterName: 'EPSON', status: 'Connected', logs: ['x'], settings: { labelRollWidth: '80mm' } };
const blank = { name: 'Bill Printer', status: 'Disconnected', settings: { labelRollWidth: '80mm' } };
const nothing = { saved: null, assignments: null, live: null };
const devicesIn = (text) => JSON.parse(text).devices;

test('a configured printer is saved without anyone pressing Save, minus live state', () => {
  const { stored, writes } = reconcile(undefined, { ...nothing, live: { billPrinter: configured } });
  assert.deepStrictEqual(devicesIn(writes[SAVED_KEY]).billPrinter, {
    name: 'Bill Printer', connectionType: 'QZ', qzPrinterName: 'EPSON', settings: { labelRollWidth: '80mm' }
  });
  assert.deepStrictEqual(stored.record, JSON.parse(writes[SAVED_KEY]));
});

test('cleared browser storage is restored from the file', () => {
  const { stored } = reconcile(undefined, { saved: null, assignments: '{"printers":{"EPSON":"bill"}}', live: { billPrinter: configured } });
  const { writes } = reconcile(stored, nothing);
  assert.strictEqual(devicesIn(writes[SAVED_KEY]).billPrinter.qzPrinterName, 'EPSON');
  assert.strictEqual(writes[ASSIGNMENTS_KEY], '{"printers":{"EPSON":"bill"}}');
});

test('blank devices after a session wipe do not erase the setup', () => {
  const first = reconcile(undefined, { ...nothing, live: { billPrinter: configured } });
  const after = reconcile(first.stored, { saved: first.writes[SAVED_KEY], assignments: null, live: { billPrinter: blank } });
  assert.deepStrictEqual(after.stored.record, first.stored.record);
  assert.deepStrictEqual(after.writes, {});
});

test('changing a printer updates both copies', () => {
  const first = reconcile(undefined, { ...nothing, live: { billPrinter: configured } });
  const changed = reconcile(first.stored, { saved: first.writes[SAVED_KEY], assignments: null, live: { billPrinter: { ...configured, qzPrinterName: 'XPRINTER' } } });
  assert.strictEqual(changed.stored.record.devices.billPrinter.qzPrinterName, 'XPRINTER');
  assert.strictEqual(devicesIn(changed.writes[SAVED_KEY]).billPrinter.qzPrinterName, 'XPRINTER');
});

test('nothing is written on a terminal that was never set up', () => {
  assert.deepStrictEqual(reconcile(undefined, { ...nothing, live: { billPrinter: blank } }), { stored: {}, writes: {} });
});

test('a newer web app record format is left alone', () => {
  const first = reconcile(undefined, { ...nothing, live: { billPrinter: configured } });
  const newer = reconcile(first.stored, { saved: '{"version":2,"devices":{}}', assignments: null, live: { billPrinter: configured } });
  assert.deepStrictEqual(newer.writes, {});
  assert.deepStrictEqual(newer.stored, first.stored);
});

test('corrupt page data does not throw or destroy the file copy', () => {
  const first = reconcile(undefined, { ...nothing, live: { billPrinter: configured } });
  const result = reconcile(first.stored, { saved: '{oops', assignments: 'nope', live: 'garbage' });
  assert.deepStrictEqual(result.stored.record, first.stored.record);
  assert.ok(result.writes[SAVED_KEY]);
});

test('the A4 printer card is kept like the other printers', () => {
  const a4Printer = { connectionType: 'QZ', qzPrinterName: 'A4Printer' };
  const saved = JSON.stringify({ version: 1, savedAt: '2026-01-01T00:00:00.000Z', devices: { a4Printer } });
  const { stored, writes } = reconcile(undefined, { saved, assignments: null, live: null });
  assert.deepStrictEqual(stored.record.devices.a4Printer, a4Printer);
  assert.deepStrictEqual(writes, {});
});
