// Works out how big a printed page has to be, so a receipt is one page (one
// cut) however long it is, and which printers take real sheets.

const { execFile } = require('child_process');

const MICRONS_PER_CSS_PX = 25400 / 96;
const MIN_ROLL_HEIGHT = 80000; // shorter than the width would be read as landscape
const MAX_ROLL_HEIGHT = 3000000; // 3 m; longer than this paginates as before
const MEASURE_WAIT_MS = 4000;
const SLACK_MICRONS = 2000;
// Room to reach the cutter when the page brings no feed space of its own.
const CUT_FEED_MICRONS = 15000;
const SHEET_SIZES = /^(A3|A4|A5|B5|Letter|Legal|Executive)$/i;

// Height of the document as it will print, in microns, or null if it could not
// be measured. The window's width must already match the paper.
async function measurePrintHeight(contents, waitMs = MEASURE_WAIT_MS) {
  let attached = false;
  let timer;
  const measure = async () => {
    contents.debugger.attach('1.3');
    attached = true;
    await contents.debugger.sendCommand('Emulation.setEmulatedMedia', { media: 'print' });
    return contents.executeJavaScript(`
      (() => {
        const root = document.documentElement;
        const overflow = root.scrollHeight > root.clientHeight ? root.scrollHeight : 0;
        return {
          px: Math.max(root.offsetHeight, overflow),
          hasFeed: !!document.querySelector('.print-feed-spacer')
        };
      })()
    `);
  };
  try {
    const gaveUp = new Promise((resolve) => { timer = setTimeout(() => resolve(null), waitMs); });
    const size = await Promise.race([measure(), gaveUp]);
    return size && size.px > 0 ? size : null;
  } catch (err) {
    console.warn('[Print] could not measure the page:', err.message);
    return null;
  } finally {
    clearTimeout(timer);
    if (attached) {
      try {
        await contents.debugger.sendCommand('Emulation.setEmulatedMedia', { media: '' });
        contents.debugger.detach();
      } catch (err) { /* the window has gone */ }
    }
  }
}

// `scale` is any shrink applied on top of the layout, which was measured without it.
function rollPageHeight({ px, hasFeed, scale = 1 }) {
  const microns = Math.ceil(px * scale * MICRONS_PER_CSS_PX) + (hasFeed ? SLACK_MICRONS : CUT_FEED_MICRONS);
  return Math.min(MAX_ROLL_HEIGHT, Math.max(MIN_ROLL_HEIGHT, microns));
}

const pageCount = (pdf) => (pdf.toString('latin1').match(/\/Type\s*\/Page(?![s\w])/g) || []).length;

// The on-screen measurement can be a few percent off what the print engine
// produces, either way. This renders trial PDFs, lengthening the page until the
// document fits on one. Returns null if that could not be checked.
async function fitOnOnePage(contents, width, height, waitMs = 10000) {
  let timer;
  const gaveUp = new Promise((resolve) => { timer = setTimeout(() => resolve(null), waitMs); });
  const fit = async () => {
    let fitted = height;
    while (fitted < MAX_ROLL_HEIGHT) {
      const pdf = await contents.printToPDF({
        pageSize: { width: width / 25400, height: fitted / 25400 },
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
        printBackground: true
      });
      if (pageCount(pdf) <= 1) return fitted;
      fitted = Math.min(MAX_ROLL_HEIGHT, Math.ceil(fitted * 1.03) + 3000);
    }
    return fitted;
  };
  try {
    return await Promise.race([fit(), gaveUp]);
  } catch (err) {
    console.warn('[Print] could not check the page length:', err.message);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Height for one roll page holding the whole document. Starts slightly short of
// the measurement so that no paper is wasted, and falls back to a generous
// figure if the trial render is unavailable. Feed space for the cutter is added
// after fitting, so a long ticket cannot lose it.
async function rollHeightFor(contents, width, size) {
  const content = { px: size.px, hasFeed: true };
  const extra = size.hasFeed ? 0 : CUT_FEED_MICRONS - SLACK_MICRONS;
  const fitted = await fitOnOnePage(contents, width, rollPageHeight({ ...content, scale: 0.93 }));
  return Math.min(MAX_ROLL_HEIGHT, (fitted ?? rollPageHeight({ ...content, scale: 1.1 })) + extra);
}

const sheetAnswers = new Map();

function readPaperSize(printerName) {
  return new Promise((resolve) => {
    execFile('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      '[string](Get-PrintConfiguration -PrinterName $env:POS_PRINTER -ErrorAction Stop).PaperSize'
    ], { env: { ...process.env, POS_PRINTER: printerName }, timeout: 8000, windowsHide: true },
    (err, stdout) => resolve(err ? null : String(stdout).trim()));
  });
}

// True only when the printer's Windows driver is set to a sheet size. A receipt
// printer is not, so an A4 document sent to one stays on the roll layout.
async function isSheetPrinter(printerName, read = readPaperSize) {
  if (sheetAnswers.has(printerName)) return sheetAnswers.get(printerName);
  const paper = await read(printerName);
  if (paper === null) return false; // could not ask; ask again next time
  const sheet = SHEET_SIZES.test(paper);
  sheetAnswers.set(printerName, sheet);
  return sheet;
}

// After a printer is renamed, what was learnt under its name no longer holds.
function forgetPrinter(printerName) {
  sheetAnswers.delete(printerName);
}

module.exports = { measurePrintHeight, rollPageHeight, fitOnOnePage, rollHeightFor, isSheetPrinter, forgetPrinter };
