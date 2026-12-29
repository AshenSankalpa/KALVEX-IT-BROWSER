const { contextBridge, ipcRenderer } = require('electron');

// --- Hardware setup backup (see hardware-mirror.js) ---
// Reads only the hardware part of the page's session store, so sign-in tokens
// never leave the page. Storage can be unavailable on error pages, hence try.
// The session store can be megabytes (offline products and customers), so it is
// parsed only after it changed, and then at most every PARSE_EVERY_MS unless the
// hardware keys changed too.
const PARSE_EVERY_MS = 10000;
const RESYNC_EVERY_MS = 30000; // in case the app side could not store it
let parsed = { raw: undefined, live: null, at: 0, keys: '' };
let synced = { signature: '', at: 0 };
let syncing = false;

function readHardwareSetup(force) {
  const saved = localStorage.getItem('virel-hardware-config');
  const assignments = localStorage.getItem('terminal_hardware_config');
  const keys = JSON.stringify([saved, assignments]);
  const raw = localStorage.getItem('virel-pos-storage');
  if (raw !== parsed.raw && (force || keys !== parsed.keys || Date.now() - parsed.at >= PARSE_EVERY_MS)) {
    let live = null;
    try {
      live = JSON.parse(raw).state.hardware || null;
    } catch (err) { /* no session store (signed out / expired) */ }
    parsed = { raw, live, at: Date.now(), keys };
  }
  return { saved, assignments, live: parsed.live };
}

function writeHardwareSetup(writes) {
  for (const [key, value] of Object.entries(writes || {})) localStorage.setItem(key, value);
}

async function syncHardwareSetup(force) {
  if (syncing && !force) return;
  syncing = true;
  try {
    const setup = readHardwareSetup(force);
    const signature = JSON.stringify(setup);
    if (!force && signature === synced.signature && Date.now() - synced.at < RESYNC_EVERY_MS) return;
    writeHardwareSetup(await ipcRenderer.invoke('hardware-mirror-sync', setup));
    synced = { signature, at: Date.now() };
  } catch (err) { /* retried on the next tick */ } finally {
    syncing = false;
  }
}

try {
  writeHardwareSetup(ipcRenderer.sendSync('hardware-mirror-load', readHardwareSetup(true)));
} catch (err) {
  console.warn('[Hardware] could not restore the saved setup:', err.message);
}
setInterval(() => syncHardwareSetup(false), 2000);
window.addEventListener('pagehide', () => syncHardwareSetup(true));

contextBridge.exposeInMainWorld('electronAPI', {
  // --- Legacy handlers (kept for backward compatibility with existing POS code) ---
  printReceipt: (options) => ipcRenderer.send('print-receipt', options),
  printKOT: (kotHtml) => ipcRenderer.send('print-kot', kotHtml),
  printBarcode: (barcodeHtml) => ipcRenderer.send('print-barcode', barcodeHtml),

  // --- New unified silent print bridge ---
  // data: { type: 'cashier' | 'kitchen' | 'kot' | 'bot' | 'bar' | 'barcode', htmlContent: string,
  //         settings?: { deviceName?: string, paperWidthMm?: number, paperHeightMm?: number } }
  // Returns: Promise<{ success: boolean, error: string | null }>
  // On a printer-name mismatch this resolves { success: false, error } listing
  // the requested name and the actually-installed printers — it does not
  // guess via a partial/"contains" match or fall back to the OS default.
  // print-silent-job's handler only reads a single `data` argument (no
  // positional-args support like printReceiptSilent below), so this stays
  // single-argument by design — call it as sendPrintJob({...}), one object.
  sendPrintJob: (data) => {
    return ipcRenderer.invoke('print-silent-job', data);
  },

  // --- Dynamic printer discovery ---
  // Returns: Promise<Array<{ name, displayName, isDefault, status }>>
  getPrinters: () => ipcRenderer.invoke('get-system-printers'),

  // --- Auto-update (GitHub Releases; see updater.js) ---
  // checkForUpdates()   manual check -> resolves the current state; the app also
  //                     shows its own on-screen notice with Download / Restart buttons
  // downloadUpdate()    only acts when an update is 'available'
  // installUpdate()     only acts when one is 'downloaded' (silent install + relaunch)
  // getUpdateState()    { status, currentVersion, version, percent, error, note, checkedAt }
  //   status: idle | checking | available | downloading | downloaded | not-available | error | disabled
  //   (disabled = running unpackaged; note 'no-release-published' = nothing on GitHub yet)
  // onUpdateStatus(cb)  cb(state) on every change; returns an unsubscribe function
  checkForUpdates: () => ipcRenderer.invoke('update-check'),
  downloadUpdate: () => ipcRenderer.invoke('update-download'),
  installUpdate: () => ipcRenderer.invoke('update-install'),
  getUpdateState: () => ipcRenderer.invoke('update-get-state'),
  onUpdateStatus: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const handler = (event, state) => callback(state);
    ipcRenderer.on('update-status', handler);
    return () => ipcRenderer.removeListener('update-status', handler);
  },

  // --- Persistent hardware config (survives restarts and reboots) ---
  // getHardwareConfig():  { printers, serialPorts, preferences, effectivePrinters, persisted }
  //   printers = what's SAVED (station -> Windows printer name);
  //   effectivePrinters = what prints actually use (saved over factory defaults).
  // saveHardwareConfig({ printers?, serialPorts?, preferences? }):
  //   printers merge per station (null clears one); serialPorts/preferences replace.
  //   Stations: cashier | kitchen | kot | bot | bar | barcode.
  //   Returns { success, config, status } or { success: false, error }.
  // checkHardware(): verifies the SAVED printers are installed and not
  //   offline/paused -> { ok, printers: [{ station, printerName, state:
  //   'ready'|'missing'|'attention', reason }], problems, error }.
  //   Also runs automatically once at startup (with a small on-screen notice
  //   and bounded background retries if something is unavailable).
  // NOTE: serialPorts are stored only — this app has no serial driver, so
  //   nothing opens or reconnects a COM port.
  getHardwareConfig: () => ipcRenderer.invoke('get-hardware-config'),
  saveHardwareConfig: (config) => ipcRenderer.invoke('save-hardware-config', config),
  checkHardware: () => ipcRenderer.invoke('check-hardware'),
  // Forgets ALL hardware setup on this terminal, after a native confirmation
  // (same as Ctrl+Shift+H), then reloads. Returns { success, cancelled?, error? }.
  resetHardwareConfig: () => ipcRenderer.invoke('reset-hardware-config'),

  // Reloads the cashier window past the HTTP cache (header Hard Refresh button).
  // Stored data and the customer display are untouched.
  hardReload: () => ipcRenderer.invoke('hard-reload'),

  // The page could not save the till: the app copies the browser data aside.
  reportStorageFailure: (info) => ipcRenderer.invoke('storage-failure', { reason: info && info.reason }),

  // --- Quick diagnostic: just the printer names, for startup logging ---
  // Returns: Promise<string[]>
  getAvailablePrinters: () => ipcRenderer.invoke('get-available-printers'),

  // --- Multi-target silent print engine (role routing + thermal safe-scaling) ---
  // Accepts EITHER a single object payload:
  //   { html, printerName, paperWidth?: '80mm'|'58mm', isLabel?: boolean,
  //     labelWidthMicrons?, labelHeightMicrons?, customHeightMicrons? }
  // OR positional arguments: (html, printerName, paperWidth) — main.js's
  // handler supports both. THIS MUST STAY VARIADIC (...args), not a single
  // named parameter: an earlier version was `(payload) => invoke(..., payload)`,
  // which silently dropped every argument after the first — a frontend call
  // like printReceiptSilent(html, 'KitchenPrinter') had its printer name
  // discarded right here, before it ever reached main.js, which then fell
  // through to the CashierPrinter default. That was the actual root cause of
  // a KOT-always-prints-on-cashier bug — not a bug in main.js's routing logic
  // at all, which was reading the (already-empty) args correctly the whole time.
  // Returns: Promise<{ success: boolean, error: string | null }>
  // Same exact-match-only printer resolution as sendPrintJob above.
  printReceiptSilent: (...args) => {
    return ipcRenderer.invoke('print-receipt-silent', ...args);
  },

  // --- Unified silent print + optional drawer kick ---
  // Same payload as printReceiptSilent, plus { openDrawer?: boolean,
  // drawerPrinterName?: string }. Prints the web app's own receipt HTML with
  // no dialog, then kicks the drawer if openDrawer is true (drawer is kicked
  // even if the print fails, so a cash sale never stalls on a receipt error).
  // Returns: Promise<{ success: boolean, error: string | null,
  //                    drawer?: { success: boolean, error?: string } }>
  // Variadic for the same reason as printReceiptSilent above — never name a
  // single parameter here, or every argument after the first gets dropped.
  printThermalReceipt: (...args) => ipcRenderer.invoke('print-thermal', ...args),

  // --- Raw ESC/POS bytes straight to a printer (no dialog, no rendering) ---
  // data: bytes (Uint8Array/ArrayBuffer/number[]), a latin1 string, or
  //   { data|bytes|buffer|raw|commands, encoding?: 'base64'|'hex'|'latin1'|'utf8',
  //     printerName? (or deviceName/printer/targetPrinter), type? } — or
  //   positionally: printRawSilent(bytes, printerName).
  // No printer named -> cashier; an unknown `type` or uninstalled printer is
  // rejected, never guessed. Returns: Promise<{ success, error, printer?, bytes? }>
  // Variadic on purpose — see printReceiptSilent: a single named parameter
  // would silently drop a positional printer name.
  printRawSilent: (...args) => ipcRenderer.invoke('print-raw-silent', ...args),

  // --- Network (LAN) receipt printers, raw TCP; local network addresses only ---
  // probeLanPrinter(host, port) -> { success, message }; sends nothing.
  // printRawLan(base64, host, port) -> { success, message, error }.
  probeLanPrinter: (host, port) => ipcRenderer.invoke('probe-lan-printer', { host, port }),
  printRawLan: (base64Data, host, port) => ipcRenderer.invoke('print-raw-lan', { host, port, base64Data }),

  // --- A4 reports: print the page on screen to the named A4 printer ---
  // printPageToPrinter(name, landscape) -> { success, error }. An 80mm report
  // still goes to the cashier printer. success: false means nothing was sent,
  // so the page may open its print dialog. A4 documents need no extra call:
  // printReceiptSilent(html, name, 'A4').
  printPageToPrinter: (printerName, landscape) => {
    if (typeof printerName !== 'string' || !printerName.trim() || printerName.length > 220) {
      return Promise.resolve({ success: false, error: 'No printer named.' });
    }
    return ipcRenderer.invoke('print-page-to-printer', { printerName, landscape: !!landscape });
  },

  // --- Customer display promo media kept on this computer (no internet data) ---
  // getPromoMedia()    -> { success, media: { url, type, name, size } | null, missing }
  // pickPromoMedia()   -> the same after choosing a file, or { success: false, canceled | error }
  // clearPromoMedia()  -> { success }; the page goes back to its own link or upload
  // url is kalvex-media://promo/<id>, usable as an <img> or <video> source.
  getPromoMedia: () => ipcRenderer.invoke('promo-media-get'),
  pickPromoMedia: () => ipcRenderer.invoke('promo-media-pick'),
  clearPromoMedia: () => ipcRenderer.invoke('promo-media-clear'),

  // --- "Remember password": username and password only, never the PIN ---
  // Only these two fields are passed on; anything else (a pin) stops here.
  // getSavedLogin() -> { success, credentials: { username, password } | null }
  saveLogin: (input) => {
    const username = input && input.username;
    const password = input && input.password;
    if (typeof username !== 'string' || !username || typeof password !== 'string' || !password) {
      return Promise.resolve({ success: false, error: 'A username and password are both needed.' });
    }
    return ipcRenderer.invoke('saved-login-save', { username, password });
  },
  getSavedLogin: () => ipcRenderer.invoke('saved-login-load'),
  clearSavedLogin: () => ipcRenderer.invoke('saved-login-clear'),

  // --- Cash drawer kick (no printing, no paper feed) ---
  // payload?: { deviceName?: string, printerName?: string } — defaults to
  // the cashier printer. Returns: Promise<{ success: boolean, error: string | null }>
  // Same exact-match-only printer resolution as sendPrintJob above.
  openCashDrawer: (payload) => ipcRenderer.invoke('open-cash-drawer', payload),

  // --- Kiosk window control (for touch terminals with no physical Esc/F11 key) ---
  // Both return Promise<boolean>: true = window is now/currently in kiosk mode.
  toggleKiosk: () => ipcRenderer.invoke('toggle-kiosk'),
  isKiosk: () => ipcRenderer.invoke('is-kiosk'),

  // --- Touch-friendly window controls (for terminals with no keyboard) ---
  minimizeWindow: () => ipcRenderer.invoke('minimize-window'),
  // Toggles maximize/restore; resolves to the resulting isMaximized() state
  // (always false while in kiosk mode, where it's a no-op).
  maximizeWindow: () => ipcRenderer.invoke('maximize-window'),
  closeWindow: () => ipcRenderer.invoke('close-window')
});
