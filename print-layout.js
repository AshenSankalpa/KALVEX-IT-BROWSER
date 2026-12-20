// Works out how big a printed page has to be, so a receipt is one page (one
// cut) however long it is, and which printers take real sheets.

const { execFile } = require('child_process');

const MICRONS_PER_CSS_PX = 25400 / 96;
const MIN_ROLL_HEIGHT = 80000; // shorter than the width would be read as landscape
const MAX_ROLL_HEIGHT = 3000000; // 3 m; longer than this paginates as before
const MEASURE_WAIT_MS = 4000;
const UNMEASURED_HEIGHT = 297000; // where the trial renders start without a measurement
const SLACK_MICRONS = 2000;
// Room to reach the cutter when the page brings no feed space of its own.
const CUT_FEED_MICRONS = 15000;
// The page length is settled to within this, then given FIT_MARGIN on top so a
// rounding difference on the way to the printer cannot spill onto a second page.
const FIT_STEP_MICRONS = 1000;
const FIT_MARGIN_MICRONS = 1500;
const SHEET_SIZES = /^(A3|A4|A5|B5|Letter|Legal|Executive)$/i;

// The shrink that keeps a roll receipt inside the print head. It has to be zoom
// and not transform: a transform is painted after the pages are split, so the
// shrunk length stayed blank at the end, more of it the longer the receipt.
// The 97% width keeps the margins and line wrapping the transform gave.
const ROLL_SHRINK_CSS = `
  html > body {
    zoom: 0.97 !important;
    width: 97% !important;
    margin: 0 auto !important;
  }
`;

// The measuring window is short, so the document overflows it and Windows draws a
// scrollbar, which would narrow the layout and wrap lines that do not wrap on paper.
const NO_SCROLLBAR_CSS = `
  @media print {
    html::-webkit-scrollbar, body::-webkit-scrollbar { display: none !important; }
  }
`;

// Height of the document as it will print, in microns, or null if it could not
// be measured. The window's width must already match the paper.
async function measurePrintHeight(contents, waitMs = MEASURE_WAIT_MS) {
  let attached = false;
  let styleKey;
  let timer;
  const measure = async () => {
    styleKey = await contents.insertCSS(NO_SCROLLBAR_CSS);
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
    // Not awaited: a window too stuck to be measured may never answer this either.
    if (styleKey) contents.removeInsertedCSS(styleKey).catch(() => {});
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

// The shortest page holding the whole document. The on-screen measurement can be
// a few percent off what the print engine produces, either
// way, so this renders trial PDFs: it steps from the estimate until one trial
// fits and one does not, then halves the gap between them. Returns null if no
// page could be shown to fit.
async function fitOnOnePage(contents, width, height, waitMs = 10000) {
  let timer;
  let best = null; // the shortest page seen to fit so far
  let done = false;
  const gaveUp = new Promise((resolve) => { timer = setTimeout(() => resolve(best), waitMs); });
  const fits = async (trial) => {
    const pdf = await contents.printToPDF({
      pageSize: { width: width / 25400, height: trial / 25400 },
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
      printBackground: true
    });
    if (pageCount(pdf) > 1) return false;
    best = trial;
    return true;
  };
  const fit = async () => {
    let tooShort = null;
    let trial = height;
    for (let step = 4000; !done && !(await fits(trial)); step *= 2) {
      if (trial >= MAX_ROLL_HEIGHT) return MAX_ROLL_HEIGHT;
      tooShort = trial;
      trial = Math.min(MAX_ROLL_HEIGHT, trial + step);
    }
    // The estimate fitted at once: step down until a trial does not.
    for (let step = 4000; !done && tooShort === null && best > MIN_ROLL_HEIGHT; step *= 2) {
      const shorter = Math.max(MIN_ROLL_HEIGHT, best - step);
      if (!(await fits(shorter))) tooShort = shorter;
    }
    while (!done && tooShort !== null && best - tooShort > FIT_STEP_MICRONS) {
      const middle = Math.ceil((tooShort + best) / 2);
      if (!(await fits(middle))) tooShort = middle;
    }
    return best;
  };
  try {
    return await Promise.race([fit(), gaveUp]);
  } catch (err) {
    console.warn('[Print] could not check the page length:', err.message);
    return best;
  } finally {
    done = true; // stop rendering if the time ran out
    clearTimeout(timer);
  }
}

// Height for one roll page holding the whole document. Feed space for the cutter
// is added after fitting, so a long ticket cannot lose it. A document that could
// not be measured (size is null) is fitted by trial renders alone; null means
// neither worked.
async function rollHeightFor(contents, width, size) {
  const estimate = size ? rollPageHeight({ px: size.px, hasFeed: true }) : UNMEASURED_HEIGHT;
  const fitted = await fitOnOnePage(contents, width, estimate);
  if (fitted === null && !size) {
    console.warn(`[Print] receipt height unknown (measurement and trial renders failed); using the ${UNMEASURED_HEIGHT / 1000} mm fallback`);
    return null;
  }
  const extra = size?.hasFeed ? 0 : CUT_FEED_MICRONS;
  const page = fitted === null
    ? rollPageHeight({ px: size.px, hasFeed: true, scale: 1.1 })
    : fitted + FIT_MARGIN_MICRONS;
  return Math.min(MAX_ROLL_HEIGHT, page + extra);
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

module.exports = { ROLL_SHRINK_CSS, measurePrintHeight, rollPageHeight, fitOnOnePage, rollHeightFor, isSheetPrinter };
