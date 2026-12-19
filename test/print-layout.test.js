const test = require('node:test');
const assert = require('node:assert');
const { rollPageHeight, fitOnOnePage, rollHeightFor, isSheetPrinter } = require('../print-layout');

test('page height follows the content, with room to reach the cutter', () => {
  assert.strictEqual(rollPageHeight({ px: 960, hasFeed: true }), 254000 + 2000);
  assert.strictEqual(rollPageHeight({ px: 960, hasFeed: false }), 254000 + 15000);
  assert.strictEqual(rollPageHeight({ px: 10, hasFeed: true }), 80000);
  assert.strictEqual(rollPageHeight({ px: 100000, hasFeed: true }), 3000000);
});

test('a printer counts as a sheet printer only when its driver says so', async () => {
  assert.strictEqual(await isSheetPrinter('office', async () => 'A4'), true);
  assert.strictEqual(await isSheetPrinter('receipt', async () => 'Custom'), false);
  assert.strictEqual(await isSheetPrinter('offline', async () => null), false);
  assert.strictEqual(await isSheetPrinter('offline', async () => 'Letter'), true); // asked again
});

test('lengthens a page until the trial render fits on one', async () => {
  const contents = {
    async printToPDF({ pageSize }) {
      const pages = Math.ceil((520000 / 25400) / pageSize.height);
      return Buffer.from('<< /Type /Pages >>' + '<< /Type /Page >>'.repeat(pages));
    }
  };
  const height = await fitOnOnePage(contents, 72000, 495000);
  assert.ok(height >= 520000 && height < 620000, String(height));
  assert.strictEqual(await fitOnOnePage(contents, 72000, 600000), 600000);
  const broken = { printToPDF: async () => { throw new Error('no renderer'); } };
  assert.strictEqual(await fitOnOnePage(broken, 72000, 600000), null);
});

test('a ticket without its own feed space keeps room for the cutter', async () => {
  const fits = { printToPDF: async () => Buffer.from('<< /Type /Page >>') };
  const withFeed = await rollHeightFor(fits, 72000, { px: 4000, hasFeed: true });
  const without = await rollHeightFor(fits, 72000, { px: 4000, hasFeed: false });
  assert.strictEqual(without - withFeed, 13000);
});
