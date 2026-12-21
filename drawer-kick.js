// Explains a failed cash drawer kick, so a technician can tell Windows refusing
// the job (queue, driver, spooler, routing) from the drawer itself. Software
// cannot see the RJ11 cable: if Windows accepted the job, the kick is "sent".
// No Electron imports.

const MAX_LOG_BYTES = 200 * 1024;

// The Win32 errors this app's raw print helper is likely to report.
const WIN32_REASONS = {
  2: 'file not found',
  5: 'access denied',
  1722: 'the print spooler is not running or is restarting',
  1796: "the queue's port is unknown",
  1801: 'Windows does not know a printer with this name',
  1804: "the driver's print processor does not accept raw (RAW) jobs"
};

// error is the text sendRawToPrinter returns, e.g.
// "StartDocPrinter failed (Win32 error 1804)". Returns what it tells us.
function classifyKickFailure(error) {
  const text = String(error || '');
  const call = /(OpenPrinter|StartDocPrinter|StartPagePrinter|WritePrinter) failed/.exec(text);
  const code = /Win32 error (\d+)/.exec(text);
  const win32 = code ? Number(code[1]) : null;
  const reason = win32 === null ? null : (WIN32_REASONS[win32] || 'see the Windows error code');

  if (/timed out/i.test(text)) {
    return { kind: 'timeout', stage: null, win32, reason, hint: 'Windows did not answer in time. Check the spooler and the printer queue for a stuck job.' };
  }
  if (/print helper|PowerShell|stage the raw job/i.test(text)) {
    return { kind: 'helper', stage: null, win32, reason, hint: "The app's print helper could not run on this PC (PowerShell, security software or a folder that cannot be written)." };
  }
  if (call) {
    return { kind: 'queue', stage: call[1], win32, reason, hint: 'Windows refused the job before it reached the printer. This is a queue or driver problem, not the drawer cable.' };
  }
  if (/wrote \d+ of \d+/.test(text)) {
    return { kind: 'queue', stage: 'WritePrinter', win32, reason, hint: 'Windows took only part of the kick. Check the queue and the USB connection.' };
  }
  return { kind: 'unknown', stage: null, win32, reason, hint: 'See the error text.' };
}

const clean = (value) => String(value === undefined || value === null ? '' : value).replace(/[\r\n"]+/g, ' ').trim();

// One line for the kick log.
function formatKickLog(entry, now = new Date()) {
  const fields = [
    ['result', entry.ok ? 'ok' : (entry.skipped ? 'skipped' : 'FAILED')],
    ['requested', entry.requested],
    ['printer', entry.printer],
    ['port', entry.port],
    ['driver', entry.driver],
    ['status', entry.status],
    ['offline', entry.offline],
    ['processor', entry.processor],
    ['datatype', entry.datatype],
    ['sharesPort', entry.sharesPort && entry.sharesPort.join(', ')],
    ['kind', entry.kind],
    ['stage', entry.stage],
    ['win32', entry.win32],
    ['ms', entry.ms],
    ['error', entry.error]
  ];
  const body = fields
    .filter(([, value]) => value !== undefined && value !== null && value !== '' && value !== false)
    .map(([name, value]) => `${name}="${clean(value)}"`)
    .join(' ');
  return `${now.toISOString()} cash-drawer-kick ${body}`;
}

// Appends a line to the log, keeping the previous one aside when it gets big.
// Never throws: a log must not be able to stop a drawer opening.
function appendKickLog(file, line, fs) {
  try {
    try {
      if (fs.statSync(file).size > MAX_LOG_BYTES) fs.renameSync(file, `${file}.old`);
    } catch (err) { /* no log yet */ }
    fs.appendFileSync(file, `${line}\n`);
    return true;
  } catch (err) {
    return false;
  }
}

module.exports = { classifyKickFailure, formatKickLog, appendKickLog, MAX_LOG_BYTES };
