const test = require('node:test');
const assert = require('node:assert');
const { createA4Printer, renameError, validPrinterName } = require('../a4-printer');

// A pretend Windows: renaming changes the list, as the real one would.
function fakeSystem(overrides = {}) {
  const system = {
    names: ['CashierPrinter', 'KitchenPrinter', 'Office Laser', 'Thermal Spare'],
    renames: [],
    forgotten: [],
    agree: true,
    answer: 'OK'
  };
  system.printer = createA4Printer({
    listPrinters: async () => system.names.map((name) => ({ name, isDefault: false })),
    receiptPrinters: () => ['CashierPrinter', 'KitchenPrinter'],
    isSheetPrinter: async (name) => name === 'Office Laser',
    forgetPrinter: (name) => system.forgotten.push(name),
    confirm: async () => system.agree,
    rename: async (from, to) => {
      system.renames.push([from, to]);
      if (system.answer === 'OK') system.names = system.names.map((n) => (n === from ? to : n));
      return system.answer;
    },
    ...overrides
  });
  return system;
}

test('renames a sheet printer to A4printer and then routes to it', async () => {
  const system = fakeSystem();
  assert.strictEqual(await system.printer.target(), null);
  assert.deepStrictEqual(await system.printer.rename('office laser'), { success: true, name: 'A4printer', oldName: 'Office Laser' });
  assert.deepStrictEqual(system.renames, [['Office Laser', 'A4printer']]);
  assert.strictEqual(await system.printer.target(), 'A4printer');
  assert.deepStrictEqual(system.forgotten, ['Office Laser', 'A4printer']);
  const status = await system.printer.status();
  assert.strictEqual(status.configured, true);
  assert.deepStrictEqual(status.printers.filter((p) => p.isA4Printer).map((p) => p.name), ['A4printer']);
  assert.strictEqual((await system.printer.rename('A4printer')).unchanged, true);
});

test('refuses anything that should not be renamed, without touching Windows', async () => {
  const system = fakeSystem();
  const code = async (name) => (await system.printer.rename(name)).code;
  assert.strictEqual(await code(''), 'BAD_NAME');
  assert.strictEqual(await code(undefined), 'BAD_NAME');
  assert.strictEqual(await code('a\nb'), 'BAD_NAME');
  assert.strictEqual(await code('Nope'), 'NOT_FOUND');
  assert.strictEqual(await code('CashierPrinter'), 'RECEIPT_PRINTER');
  assert.strictEqual(await code('Thermal Spare'), 'NOT_SHEET');
  system.agree = false;
  assert.strictEqual(await code('Office Laser'), 'CANCELLED');
  system.names.push('A4PRINTER');
  assert.strictEqual(await code('Office Laser'), 'NAME_IN_USE');
  assert.deepStrictEqual(system.renames, []);
});

test('reports what Windows said when the rename fails', async () => {
  const system = fakeSystem();
  system.answer = 'ERR|HRESULT 0x80070005,Rename-Printer|PermissionDenied|Access is denied.';
  const denied = await system.printer.rename('Office Laser');
  assert.strictEqual(denied.code, 'PERMISSION');
  assert.match(denied.error, /administrator/);
  assert.strictEqual(renameError('ERR|HRESULT 0x8007070a,Rename-Printer|x|y', 'p').code, 'NAME_IN_USE');
  assert.strictEqual(renameError('ERR|HRESULT 0x80070709,Rename-Printer|x|y', 'p').code, 'NOT_FOUND');
  assert.match(renameError('ERR|Other|NotSpecified|Spooler is stopped', 'p').error, /Spooler is stopped/);
});

test('one rename at a time', async () => {
  const system = fakeSystem();
  const [first, second] = await Promise.all([system.printer.rename('Office Laser'), system.printer.rename('Office Laser')]);
  assert.strictEqual(first.success, true);
  assert.strictEqual(second.code, 'BUSY');
});

test('printer names are checked', () => {
  assert.ok(validPrinterName('EPSON L3250 Series'));
  assert.ok(!validPrinterName('x'.repeat(221)));
  assert.ok(!validPrinterName({}));
});
