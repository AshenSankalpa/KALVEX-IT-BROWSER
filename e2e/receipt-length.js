// Part of `npm run test:electron`. A long receipt must end with the same blank
// tail as a short one. PDF renders only: nothing is sent to a printer.

const { app, BrowserWindow } = require('electron');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { registerPrintScheme, servePrintPages, loadPrintHtml } = require('../print-page');
const { ROLL_SHRINK_CSS, measurePrintHeight, rollHeightFor } = require('../print-layout');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'virel-pos-e2e-length-')));
registerPrintScheme();

// Shaped like the POS's thermal receipt. The footer is a link so that the PDF
// records where it landed: the link's lower edge is its distance to the cut.
function receipt(items, sinhala) {
  const name = (i) => (sinhala
    ? `සුපර් ප්‍රිමියම් කිරි පිටි පැකට් එක විශාල ප්‍රමාණය ${i}`
    : (i % 3 ? `Item ${i}` : `Long description premium basmati rice family pack ${i}`));
  const rows = Array.from({ length: items }, (_, i) =>
    `<tr><td colspan="2">${name(i + 1)}</td></tr><tr><td>2 x 450.00</td><td style="text-align:right">900.00</td></tr>`).join('');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>
    <div class="receipt" style="max-width:62mm;margin:0 auto;font:12px 'Iskoola Pota',sans-serif">
    <style>
      td { word-break: break-word; }
      @media print {
        @page { margin: 0; size: 80mm auto; }
        html, body { margin: 0 !important; padding: 0 !important; width: 100% !important; }
        .receipt { padding-bottom: 50px; }
        tr { break-inside: avoid; }
        .print-feed-spacer { display: block !important; height: 25mm; }
      }
    </style>
    <h2>SHOP NAME</h2><table>${rows}</table><h3>TOTAL ${items * 900}.00</h3>
    <div style="padding:20px 0 8px;text-align:center"><a href="https://tail.invalid/">Powered by KALVEX IT</a></div>
    <div class="print-feed-spacer" style="display:none"></div></div></body></html>`;
}

async function print(widthMicrons, items, sinhala) {
  const win = new BrowserWindow({
    show: false, width: Math.round(widthMicrons / 25400 * 96), height: 100, useContentSize: true
  });
  try {
    await loadPrintHtml(win, receipt(items, sinhala));
    // What main.js adds to a roll receipt.
    await win.webContents.insertCSS(`
      @page { margin: 0 !important; size: auto !important; }
      ${ROLL_SHRINK_CSS}
      body { margin: 0 !important; padding: 0 !important; box-sizing: border-box !important; }
      table { width: 100% !important; table-layout: fixed !important; }
    `);
    const size = await measurePrintHeight(win.webContents);
    const height = await rollHeightFor(win.webContents, widthMicrons, size);
    const pdf = (await win.webContents.printToPDF({
      pageSize: { width: widthMicrons / 25400, height: height / 25400 },
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
      printBackground: true
    })).toString('latin1');
    const link = pdf.match(/\/Rect\s*\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)/);
    assert.ok(link, 'the footer is not in the PDF');
    return {
      pages: (pdf.match(/\/Type\s*\/Page(?![s\w])/g) || []).length,
      tail: Number(link[2]) * 25.4 / 72,
      // Distance from the footer to each side of the paper, in mm.
      left: Number(link[1]) * 25.4 / 72,
      right: widthMicrons / 1000 - Number(link[3]) * 25.4 / 72,
      length: height / 1000
    };
  } finally {
    win.destroy();
  }
}

async function run() {
  servePrintPages();
  for (const width of [72000, 48000]) {
    for (const sinhala of [false, true]) {
      const label = `${width / 1000}mm ${sinhala ? 'Sinhala' : 'English'}`;
      const short = await print(width, 3, sinhala);
      for (const items of [45, 120]) {
        const long = await print(width, items, sinhala);
        const seen = `${label}, ${items} items: ${long.length.toFixed(0)}mm page, ${long.tail.toFixed(1)}mm tail (3 items: ${short.tail.toFixed(1)}mm)`;
        assert.strictEqual(long.pages, 1, seen);
        assert.ok(Math.abs(long.tail - short.tail) < 3, seen);
        assert.ok(Math.abs(long.left - long.right) < 1, `${seen}: off centre`);
        console.log(`ok  ${seen}`);
      }
    }
  }
}

app.on('window-all-closed', () => {});
app.whenReady()
  .then(run)
  .then(() => { console.log('PASS'); app.exit(0); })
  .catch((err) => { console.error('FAIL', err); app.exit(1); });
