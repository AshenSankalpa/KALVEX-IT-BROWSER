// Which Windows printer an A4 document goes to. "A4Printer" is the expected
// name, like CashierPrinter and KitchenPrinter; a different one chosen on the
// POS Hardware Setup page is honoured. No printer is ever renamed. No Electron
// imports.

const A4_NAME = 'A4Printer';

const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase(); // as Windows compares them

// listPrinters()      -> [{ name }] as Windows has them now
// receiptPrinters()   -> names doing receipt, ticket or label work
// chosenPrinter()     -> the name on the page's A4 Printer card, if any
// isSheetPrinter(name) - see print-layout.js
function createA4Target({ listPrinters, receiptPrinters, chosenPrinter, isSheetPrinter }) {
  // Returns { name, missing }. name is the printer to print on as A4, or null to
  // behave as if there were no A4 printer. missing is true when the A4 printer
  // itself was asked for and is not installed.
  return async function resolve(requested) {
    const installed = (await listPrinters()).map((p) => p.name);
    const find = (wanted) => installed.find((name) => same(name, wanted));
    const wanted = typeof requested === 'string' ? requested.trim() : '';
    const isA4Name = (name) => [A4_NAME, chosenPrinter()].some((a4) => typeof a4 === 'string' && a4.trim() && same(a4, name));

    const asked = wanted ? find(wanted) : undefined;
    if (asked) {
      const forReceipts = !isA4Name(asked) && receiptPrinters().some((r) => same(r, asked));
      if (!forReceipts && (isA4Name(asked) || await isSheetPrinter(asked))) return { name: asked, missing: false };
    }
    const name = find(A4_NAME) || null;
    return { name, missing: !name && !asked && !!wanted && isA4Name(wanted) };
  };
}

module.exports = { A4_NAME, createA4Target };
