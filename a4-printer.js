// The A4 printer: one Windows printer renamed to "A4printer", which every A4
// document then goes to. No Electron imports.

const { execFile } = require('child_process');

const A4_NAME = 'A4printer';
const MAX_NAME = 220;

function validPrinterName(name) {
  return typeof name === 'string' && name.trim().length > 0 && name.length <= MAX_NAME && !/[\x00-\x1f]/.test(name);
}

const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase(); // as Windows compares them

// Names travel in environment variables, so none is ever read as script text.
const RENAME_SCRIPT = `
try {
  Rename-Printer -Name $env:POS_PRINTER -NewName $env:POS_NEW_NAME -ErrorAction Stop
  'OK'
} catch {
  'ERR|' + $_.FullyQualifiedErrorId + '|' + $_.CategoryInfo.Category + '|' + $_.Exception.Message
}`;

function renameWithPowerShell(oldName, newName) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', RENAME_SCRIPT], {
      env: { ...process.env, POS_PRINTER: oldName, POS_NEW_NAME: newName },
      timeout: 30000,
      windowsHide: true
    }, (err, stdout) => resolve(err ? `ERR|||${err.message}` : String(stdout).trim()));
  });
}

function renameError(output, printerName) {
  if (/0x80070005|PermissionDenied|AccessDenied|access is denied/i.test(output)) {
    return {
      code: 'PERMISSION',
      error: `Windows did not allow renaming "${printerName}". An administrator has to do it: ` +
        `Control Panel > Devices and Printers > rename it to ${A4_NAME}.`
    };
  }
  if (/0x80070709/i.test(output)) {
    return { code: 'NOT_FOUND', error: `Windows no longer has a printer called "${printerName}". Refresh the list.` };
  }
  if (/0x8007070a|0x800700b7|already exists/i.test(output)) {
    return { code: 'NAME_IN_USE', error: `Windows already has a printer called ${A4_NAME}.` };
  }
  const message = output.split('|').slice(3).join('|').trim() || output || 'no answer from Windows';
  return { code: 'FAILED', error: `Could not rename "${printerName}": ${message}` };
}

// listPrinters()      -> [{ name, isDefault }] as Windows has them now
// receiptPrinters()   -> names doing receipt, ticket or label work
// isSheetPrinter(name) / forgetPrinter(name) - see print-layout.js
// confirm(name)       -> true if the user at the terminal agrees
function createA4Printer({ listPrinters, receiptPrinters, isSheetPrinter, forgetPrinter, confirm, rename = renameWithPowerShell }) {
  let busy = false;

  // The name Windows has for it, or null if it has not been set up.
  async function target() {
    const found = (await listPrinters()).find((p) => same(p.name, A4_NAME));
    return found ? found.name : null;
  }

  async function status() {
    const printers = await listPrinters();
    const reserved = receiptPrinters();
    return {
      success: true,
      configured: printers.some((p) => same(p.name, A4_NAME)),
      printers: printers.map((p) => ({
        name: p.name,
        isDefault: !!p.isDefault,
        isA4Printer: same(p.name, A4_NAME),
        isReceiptPrinter: reserved.some((r) => same(r, p.name))
      }))
    };
  }

  const fail = (code, error) => ({ success: false, code, error });

  async function renameNow(printerName) {
    if (!validPrinterName(printerName)) return fail('BAD_NAME', 'Choose a printer from the list.');
    const printers = await listPrinters();
    const chosen = printers.find((p) => same(p.name, printerName));
    if (!chosen) return fail('NOT_FOUND', `"${printerName}" is not installed on this computer.`);
    if (same(chosen.name, A4_NAME)) return { success: true, unchanged: true, name: chosen.name };
    if (printers.some((p) => same(p.name, A4_NAME))) {
      return fail('NAME_IN_USE', `Another printer is already called ${A4_NAME}. Rename that one first.`);
    }
    if (receiptPrinters().some((r) => same(r, chosen.name))) {
      return fail('RECEIPT_PRINTER', `"${chosen.name}" prints receipts, tickets or labels, so it cannot be the A4 printer.`);
    }
    if (!(await isSheetPrinter(chosen.name))) {
      return fail('NOT_SHEET', `"${chosen.name}" is not set to A4 paper. Set its paper size to A4 in Windows printer preferences, then try again.`);
    }
    if (!(await confirm(chosen.name))) return { success: false, code: 'CANCELLED', cancelled: true, error: null };

    const output = await rename(chosen.name, A4_NAME);
    forgetPrinter(chosen.name);
    forgetPrinter(A4_NAME);
    if (output !== 'OK') return { success: false, ...renameError(output, chosen.name) };
    if (!(await target())) return fail('FAILED', `Windows reported success, but ${A4_NAME} is not in the printer list.`);
    return { success: true, name: A4_NAME, oldName: chosen.name };
  }

  async function renameToA4(printerName) {
    if (busy) return fail('BUSY', 'A rename is already in progress.');
    busy = true;
    try {
      return await renameNow(printerName);
    } catch (err) {
      return fail('FAILED', err.message);
    } finally {
      busy = false;
    }
  }

  return { target, status, rename: renameToA4 };
}

function registerA4PrinterIpc(ipcMain, printer, isAllowed) {
  const refused = { success: false, code: 'NOT_ALLOWED', error: 'Not allowed.' };
  ipcMain.handle('a4-printer-status', async (event) => {
    if (!isAllowed(event)) return refused;
    try {
      return await printer.status();
    } catch (err) {
      return { success: false, code: 'FAILED', error: err.message };
    }
  });
  ipcMain.handle('a4-printer-rename', (event, { printerName } = {}) => (
    isAllowed(event) ? printer.rename(printerName) : refused
  ));
}

module.exports = { A4_NAME, createA4Printer, registerA4PrinterIpc, validPrinterName, renameError, renameWithPowerShell };
