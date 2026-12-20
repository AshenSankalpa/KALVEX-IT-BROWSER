const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { ROLL_SHRINK_CSS, measurePrintHeight, rollPageHeight, fitOnOnePage, rollHeightFor, isSheetPrinter } = require('../print-layout');

// Stands in for Chromium: a document `needed` microns long, split across pages.
function printer(needed) {
  const contents = {
    renders: 0,
    async printToPDF({ pageSize }) {
      contents.renders += 1;
      const pages = Math.ceil(needed / (pageSize.height * 25400) - 1e-9);
      return Buffer.from('<< /Type /Pages >>' + '<< /Type /Page >>'.repeat(pages));
    }
  };
  return contents;
}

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

test('finds the shortest page that fits, from an estimate either side of it', async () => {
  for (const estimate of [80000, 495000, 520000, 600000, 2900000]) {
    const contents = printer(520000);
    const height = await fitOnOnePage(contents, 72000, estimate);
    assert.ok(height >= 520000 && height <= 521000, `${estimate} -> ${height}`);
    assert.ok(contents.renders <= 25, `${contents.renders} renders`);
  }
  assert.strictEqual(await fitOnOnePage(printer(10000), 72000, 297000), 80000);
  assert.strictEqual(await fitOnOnePage(printer(9000000), 72000, 297000), 3000000);
  const broken = { printToPDF: async () => { throw new Error('no renderer'); } };
  assert.strictEqual(await fitOnOnePage(broken, 72000, 600000), null);
});

test('keeps the best page found when a later trial fails or the time runs out', async () => {
  const once = (next) => {
    let calls = 0;
    return { printToPDF: () => (++calls === 1 ? Promise.resolve(Buffer.from('<< /Type /Page >>')) : next()) };
  };
  assert.strictEqual(await fitOnOnePage(once(() => Promise.reject(new Error('gone'))), 72000, 600000), 600000);
  assert.strictEqual(await fitOnOnePage(once(() => new Promise(() => {})), 72000, 600000, 50), 600000);
});

test('the blank end of a receipt does not grow with its length', async () => {
  for (const needed of [120000, 500000, 1600000]) {
    const page = await rollHeightFor(printer(needed), 72000, { px: needed * 96 / 25400, hasFeed: true });
    assert.ok(page >= needed + 1500 && page <= needed + 2500, `${needed} -> ${page}`);
  }
});

test('a ticket without its own feed space keeps room for the cutter', async () => {
  const fits = { printToPDF: async () => Buffer.from('<< /Type /Page >>') };
  const withFeed = await rollHeightFor(fits, 72000, { px: 4000, hasFeed: true });
  const without = await rollHeightFor(fits, 72000, { px: 4000, hasFeed: false });
  assert.strictEqual(without - withFeed, 15000);
});

test('a receipt that could not be measured is still sized by trial renders', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const fellBack = () => warn.mock.calls.filter((call) => /297 mm fallback/.test(call.arguments[0])).length;
  const page = await rollHeightFor(printer(500000), 72000, null);
  assert.ok(page >= 500000 && page <= 518000, String(page));
  const broken = { printToPDF: async () => { throw new Error('no renderer'); } };
  assert.strictEqual(fellBack(), 0);
  assert.strictEqual(await rollHeightFor(broken, 72000, null), null);
  assert.strictEqual(fellBack(), 1);
  assert.ok(await rollHeightFor(broken, 72000, { px: 1890, hasFeed: true }) >= 500000);
  assert.strictEqual(fellBack(), 1, 'a measured receipt does not use the fallback');
});

test('measuring hides the scrollbar, then puts the page back', async () => {
  const log = [];
  const contents = {
    insertCSS: async (css) => { log.push(css.includes('::-webkit-scrollbar') ? 'hide' : 'other'); return 'key'; },
    removeInsertedCSS: async (key) => { log.push(`remove ${key}`); },
    debugger: { attach() {}, detach() {}, sendCommand: async () => {} },
    executeJavaScript: async () => { log.push('measure'); return { px: 500, hasFeed: true }; }
  };
  assert.deepStrictEqual(await measurePrintHeight(contents), { px: 500, hasFeed: true });
  assert.deepStrictEqual(log, ['hide', 'measure', 'remove key']);
});

test('roll receipts are shrunk by layout, not by a transform the page split ignores', () => {
  assert.match(ROLL_SHRINK_CSS, /zoom: 0\.97 !important/);
  assert.doesNotMatch(ROLL_SHRINK_CSS, /transform/);
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const job = main.slice(main.indexOf('async function printReceiptSilentJob'), main.indexOf("ipcMain.handle('print-receipt-silent'"));
  assert.ok(job.includes('ROLL_SHRINK_CSS'));
  assert.ok(!job.includes('transform: scale('));
});
