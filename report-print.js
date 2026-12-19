// window.print() in the POS page, which its report screens use. A report laid
// out for a receipt roll goes straight to the cashier printer at its own
// length. An A4 report goes to A4Printer if there is one, and otherwise opens
// the Windows print dialog so a sheet printer can be chosen.

const { measurePrintHeight, rollHeightFor } = require('./print-layout');
const { printOnce } = require('./print-page');

// Screen furniture this app adds, which must never be printed.
const HIDE_OVERLAYS = '#__kiosk_edge_trigger__, #__kiosk_drawer__, #__hw_toast__ { display: none !important; }';

// Printable head and report scale for each roll. Reports are drawn 78mm wide.
const ROLLS = {
  '80mm': { width: 72000, zoom: 0.9 },
  '58mm': { width: 48000, zoom: 0.6 }
};

// The report screens declare their paper in an inline <style>. Read as text:
// `size: 80mm auto` is not valid CSS, so the browser drops it from the CSSOM.
const LAYOUT_SCRIPT = `
  (() => {
    const css = [...document.querySelectorAll('style')].map((s) => s.textContent).join('\\n');
    return {
      roll: /@page[^{}]*\\{[^}]*size\\s*:\\s*(80|58)mm/i.test(css),
      landscape: /size\\s*:\\s*A4\\s+landscape/i.test(css)
    };
  })()
`;

function createReportPrinter({ getCashier, getRollWidth, getA4Printer, notify }) {
  let busy = false;

  async function printRoll(contents, cashier) {
    const roll = ROLLS[getRollWidth()] || ROLLS['80mm'];
    const key = await contents.insertCSS(`
      @media print {
        @page { size: auto !important; margin: 0 !important; }
        body { zoom: ${roll.zoom} !important; }
        ${HIDE_OVERLAYS}
      }
    `);
    try {
      const printerName = await cashier();
      if (!printerName) return false;
      const size = await measurePrintHeight(contents);
      const options = {
        silent: true,
        printBackground: true,
        deviceName: printerName,
        margins: { marginType: 'none' }
      };
      if (size) {
        const height = await rollHeightFor(contents, roll.width, { ...size, hasFeed: false });
        options.pageSize = { width: roll.width, height };
      }
      const result = await printOnce({ webContents: contents }, options);
      if (!result.success) {
        console.error('[Report] print failed:', result.failureReason);
        notify(result.timedOut
          ? `${printerName} did not confirm the report. Check the printer before printing again.`
          : `The report did not print on ${printerName}.`);
      }
      return true; // sent, or possibly sent: not to be printed again elsewhere
    } finally {
      await contents.removeInsertedCSS(key).catch(() => {});
    }
  }

  // The dialog waits for the user, so there is no time limit on this one.
  function showDialog(contents, landscape) {
    return new Promise((resolve) => {
      contents.print({ silent: false, printBackground: true, pageSize: 'A4', landscape }, (success, reason) => {
        if (!success) console.warn('[Report] dialog closed without printing:', reason);
        resolve();
      });
    });
  }

  // Silent A4. False means nothing was printed, so another route may be tried.
  async function sendSheet(contents, printerName, landscape) {
    const result = await printOnce({ webContents: contents },
      { silent: true, printBackground: true, deviceName: printerName, pageSize: 'A4', landscape });
    if (result.success) return true;
    console.error(`[Report] ${printerName} failed:`, result.failureReason);
    // No answer may still mean it prints.
    if (!result.timedOut) return false;
    notify(`${printerName} did not confirm the report. Check the printer before printing again.`);
    return true;
  }

  async function printSheet(contents, landscape) {
    const key = await contents.insertCSS(`@media print { ${HIDE_OVERLAYS} }`);
    try {
      const a4 = await getA4Printer();
      if (!a4 || !(await sendSheet(contents, a4, landscape))) await showDialog(contents, landscape);
    } finally {
      await contents.removeInsertedCSS(key).catch(() => {});
    }
  }

  // Never rejects. A second call while one is running is ignored.
  async function printReport(contents) {
    if (busy) return;
    busy = true;
    try {
      const layout = await contents.executeJavaScript(LAYOUT_SCRIPT);
      if (layout.roll) await printRoll(contents, getCashier);
      else await printSheet(contents, layout.landscape);
    } catch (err) {
      console.error('[Report] print failed:', err.message);
      notify('The report did not print.');
    } finally {
      busy = false;
    }
  }

  // The page names the printer (its A4 Printer card). A report laid out for the
  // roll still goes to the cashier printer. Returns { success, error }; on
  // failure nothing was sent, and the page opens its own print dialog.
  printReport.toPrinter = async function toPrinter(contents, requested, landscape) {
    if (busy) return { success: true, error: null }; // the first call is printing it
    busy = true;
    try {
      const layout = await contents.executeJavaScript(LAYOUT_SCRIPT);
      if (layout.roll) {
        const sent = await printRoll(contents, getCashier);
        return { success: sent, error: sent ? null : 'The cashier printer is not available.' };
      }
      const printerName = await getA4Printer(requested);
      if (!printerName) return { success: false, error: `${requested} is not available.` };
      const key = await contents.insertCSS(`@media print { ${HIDE_OVERLAYS} }`);
      try {
        const sent = await sendSheet(contents, printerName, !!landscape);
        return { success: sent, error: sent ? null : `The report did not print on ${printerName}.` };
      } finally {
        await contents.removeInsertedCSS(key).catch(() => {});
      }
    } catch (err) {
      console.error('[Report] print failed:', err.message);
      return { success: false, error: 'The report did not print.' };
    } finally {
      busy = false;
    }
  };

  return printReport;
}

module.exports = { createReportPrinter };
