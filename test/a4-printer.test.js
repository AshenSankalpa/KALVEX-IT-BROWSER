const test = require('node:test');
const assert = require('node:assert');
const { A4_NAME, createA4Target } = require('../a4-printer');

function resolver(names, chosen) {
  return createA4Target({
    listPrinters: async () => names.map((name) => ({ name })),
    receiptPrinters: () => ['CashierPrinter', 'KitchenPrinter'],
    chosenPrinter: () => chosen,
    isSheetPrinter: async (name) => name === 'Office Laser'
  });
}

const ALL = ['CashierPrinter', 'KitchenPrinter', 'a4printer', 'Office Laser', 'Back Office', 'Thermal Spare'];

test('A4 documents go to A4Printer, whatever case Windows has it in', async () => {
  assert.strictEqual(A4_NAME, 'A4Printer');
  const resolve = resolver(ALL);
  for (const asked of ['A4Printer', 'CashierPrinter', 'Thermal Spare', 'Gone', '', undefined]) {
    assert.deepStrictEqual(await resolve(asked), { name: 'a4printer', missing: false }, String(asked));
  }
});

test('a sheet printer or the one chosen on the page is honoured', async () => {
  assert.strictEqual((await resolver(ALL)('office laser')).name, 'Office Laser');
  assert.strictEqual((await resolver(ALL, 'Back Office')('Back Office')).name, 'Back Office');
});

test('without A4Printer the earlier behaviour applies', async () => {
  const resolve = resolver(['CashierPrinter', 'Office Laser']);
  assert.deepStrictEqual(await resolve('CashierPrinter'), { name: null, missing: false });
  assert.deepStrictEqual(await resolve(undefined), { name: null, missing: false });
  assert.deepStrictEqual(await resolve('A4Printer'), { name: null, missing: true });
  assert.deepStrictEqual(await resolver(['CashierPrinter'], 'Back Office')('Back Office'), { name: null, missing: true });
});
