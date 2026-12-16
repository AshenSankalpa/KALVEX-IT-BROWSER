// Keeps the POS web page's hardware setup (printers and their assignments)
// alive across logout, session expiry, restarts and cleared browser storage.
//
// The page keeps its LIVE setup inside its session store (`virel-pos-storage`),
// which it deletes when a session expires. It also has a device-level copy
// (`virel-hardware-config`) that it restores from on load, but only writes when
// someone presses Save. This module:
//   1. keeps that device-level copy up to date automatically,
//   2. backs it up to a file on this machine, and
//   3. puts it back if the browser storage lost it.
//
// The key names and record shape below are the web app's own. If the web app
// changes them (e.g. bumps `version`), this module leaves the new data alone.

const SAVED_KEY = 'virel-hardware-config';
const ASSIGNMENTS_KEY = 'terminal_hardware_config';
const SESSION_KEY = 'virel-pos-storage';
const SESSION_IDB_KEY = 'virel-pos-storage-idb';
const RECORD_VERSION = 1;
const STORE_KEY = 'webSetup';
const MAX_JSON_CHARS = 200000;

const DEVICES = [
  'labelPrinter', 'billPrinter', 'kitchenPrinter', 'barPrinter',
  'quotationPrinter', 'a4Printer', 'scanner', 'cashDrawer', 'barcodeScale'
];
const DEVICE_FIELDS = ['name', 'connectionType', 'ipAddress', 'port', 'qzPrinterName'];

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function parseJson(text) {
  if (typeof text !== 'string' || text.length > MAX_JSON_CHARS) return null;
  try {
    return JSON.parse(text);
  } catch (err) {
    return null;
  }
}

// Same test the web app uses to decide whether a device has been set up.
function isConfigured(device) {
  if (!isObject(device)) return false;
  const s = device.settings || {};
  return !!(device.connectionType || device.qzPrinterName || device.ipAddress ||
    s.bluetoothDeviceId || s.vendorId || s.hidVendorId);
}

// Setup only: live state such as status, logs and errors is dropped.
function snapshot(device) {
  const out = {};
  for (const field of DEVICE_FIELDS) {
    const value = device[field];
    if (value !== undefined && value !== null && value !== '') out[field] = value;
  }
  if (isObject(device.settings) && Object.keys(device.settings).length > 0) {
    out.settings = device.settings;
  }
  return out;
}

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (!isObject(value)) return JSON.stringify(value);
  return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
}

function isRecord(record) {
  return isObject(record) && record.version === RECORD_VERSION && isObject(record.devices);
}

// A later source wins, but an unconfigured device never replaces a configured
// one: after a session wipe the page starts with blank devices, and those must
// not erase the saved setup. (Disconnecting a device in the web app keeps its
// connection details, so a blank device only ever means "storage was reset".)
// Use resetHardwareSetup to really forget a device.
function mergeDevices(...sources) {
  const merged = {};
  for (const source of sources) {
    if (!isObject(source)) continue;
    for (const key of DEVICES) {
      const device = source[key];
      if (!isObject(device)) continue;
      if (isConfigured(device) || !isConfigured(merged[key])) merged[key] = snapshot(device);
    }
  }
  return merged;
}

// page   = { saved: string|null, assignments: string|null, live: object|null }
// stored = what is in the file on this machine (or undefined)
// Returns { stored, writes } where writes = localStorage keys the page needs.
function reconcile(stored, page, now = new Date()) {
  const disk = isObject(stored) ? stored : {};
  const input = isObject(page) ? page : {};
  const next = { ...disk };
  const writes = {};

  const pageRecord = parseJson(input.saved);
  const unknownFormat = typeof input.saved === 'string' && pageRecord !== null && !isRecord(pageRecord);

  if (!unknownFormat) {
    const diskRecord = isRecord(disk.record) ? disk.record : null;
    const saved = isRecord(pageRecord) ? pageRecord : null;
    const devices = mergeDevices(diskRecord?.devices, saved?.devices, input.live);

    if (Object.values(devices).some(isConfigured)) {
      const same = (record) => record && stable(record.devices) === stable(devices);
      const record = same(saved) ? saved
        : same(diskRecord) ? diskRecord
          : { version: RECORD_VERSION, savedAt: now.toISOString(), devices };
      next.record = record;
      if (!same(saved)) writes[SAVED_KEY] = JSON.stringify(record);
    }
  }

  if (isObject(parseJson(input.assignments))) next.assignments = input.assignments;
  else if (typeof disk.assignments === 'string') writes[ASSIGNMENTS_KEY] = disk.assignments;

  return { stored: next, writes };
}

// Runs inside the page while no web app code is running. Removes the hardware
// setup and nothing else: sign-in, cart and unsynced offline sales stay.
const CLEAR_PAGE_SETUP_SCRIPT = `
(async () => {
  const withoutHardware = (text) => {
    try {
      const data = JSON.parse(text);
      if (!data || !data.state || !data.state.hardware) return null;
      delete data.state.hardware;
      return JSON.stringify(data);
    } catch (err) { return null; }
  };
  localStorage.removeItem(${JSON.stringify(SAVED_KEY)});
  localStorage.removeItem(${JSON.stringify(ASSIGNMENTS_KEY)});
  const mirror = withoutHardware(localStorage.getItem(${JSON.stringify(SESSION_KEY)}));
  if (mirror) localStorage.setItem(${JSON.stringify(SESSION_KEY)}, mirror);

  const databases = await indexedDB.databases();
  if (!databases.some((d) => d.name === 'keyval-store')) return true;
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open('keyval-store');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    if (!db.objectStoreNames.contains('keyval')) return true;
    await new Promise((resolve, reject) => {
      const tx = db.transaction('keyval', 'readwrite');
      const store = tx.objectStore('keyval');
      const get = store.get(${JSON.stringify(SESSION_IDB_KEY)});
      get.onsuccess = () => {
        const updated = withoutHardware(get.result);
        if (updated) store.put(updated, ${JSON.stringify(SESSION_IDB_KEY)});
      };
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } finally { db.close(); }
  return true;
})();
`;

function createHardwareMirror({ ipcMain, getStore, appUrl }) {
  const origin = new URL(appUrl).origin;
  let resetting = false;

  const fromApp = (event) => {
    try {
      return new URL(event.senderFrame.url).origin === origin;
    } catch (err) {
      return false;
    }
  };

  const sync = (event, page) => {
    const store = getStore();
    if (resetting || !store || !fromApp(event)) return {};
    try {
      const current = store.get(STORE_KEY);
      const { stored, writes } = reconcile(current, page);
      if (stable(stored) !== stable(current || {})) store.set(STORE_KEY, stored);
      return writes;
    } catch (err) {
      console.error('[Hardware] could not back up the setup (POS continues):', err);
      return {};
    }
  };

  // Synchronous once per page load, so the setup is back before the web app reads it.
  ipcMain.on('hardware-mirror-load', (event, page) => {
    event.returnValue = sync(event, page);
  });
  ipcMain.handle('hardware-mirror-sync', sync);

  // Forgets the setup in the backup file and in the page, then reloads the app.
  async function reset(win) {
    if (resetting) return;
    resetting = true;
    try {
      // A static file on the same origin: same storage, no app code that could
      // write the old setup back while it is being removed.
      await win.loadURL(new URL('/manifest.json', origin).href);
      if (new URL(win.webContents.getURL()).origin !== origin) {
        throw new Error('could not reach the POS site to clear its saved setup');
      }
      await win.webContents.executeJavaScript(CLEAR_PAGE_SETUP_SCRIPT);
      // Last, so a failed reset (e.g. offline) leaves the backup intact.
      getStore()?.delete(STORE_KEY);
    } finally {
      resetting = false;
      win.loadURL(appUrl).catch((err) => console.error('[Hardware] reload after reset failed:', err));
    }
  }

  return { reset };
}

module.exports = { createHardwareMirror, reconcile, SAVED_KEY, ASSIGNMENTS_KEY };
