// "Remember password" for this terminal: a username and password, encrypted
// with Electron's safeStorage (Windows DPAPI, tied to the Windows account).
//
// The security PIN is never stored. Only the two fields below are ever read
// from what the page sends, so no other field can reach the disk.

const KEY = 'login';
const MAX_USERNAME = 320;
const MAX_PASSWORD = 1024;

const text = (value, max) => (typeof value === 'string' && value.length > 0 && value.length <= max ? value : null);

function pickLogin(input) {
  const username = text(input?.username, MAX_USERNAME);
  const password = text(input?.password, MAX_PASSWORD);
  return username && password ? { username, password } : null;
}

// getStore() -> an object with get/set/delete, or null if it cannot be opened
function createSavedLogin({ safeStorage, getStore }) {
  const available = () => !!getStore() && safeStorage.isEncryptionAvailable();

  function save(input) {
    const login = pickLogin(input);
    if (!login) return { success: false, error: 'A username and password are both needed.' };
    // Never fall back to plain text.
    if (!available()) return { success: false, error: 'This computer cannot encrypt the password, so it was not saved.' };
    getStore().set(KEY, safeStorage.encryptString(JSON.stringify(login)).toString('base64'));
    return { success: true };
  }

  function clear() {
    getStore()?.delete(KEY);
    return { success: true };
  }

  function load() {
    if (!available()) return { success: true, credentials: null };
    const saved = getStore().get(KEY);
    if (typeof saved !== 'string') return { success: true, credentials: null };
    try {
      const login = pickLogin(JSON.parse(safeStorage.decryptString(Buffer.from(saved, 'base64'))));
      return { success: true, credentials: login };
    } catch (err) {
      console.warn('[Login] the saved login cannot be read; removing it:', err.message);
      clear(); // e.g. copied from another Windows account
      return { success: true, credentials: null };
    }
  }

  return { save, load, clear };
}

function registerSavedLoginIpc(ipcMain, savedLogin, isAllowed) {
  const handle = (channel, run) => ipcMain.handle(channel, (event, input) => {
    if (!isAllowed(event)) return { success: false, error: 'Not allowed.' };
    try {
      return run(input);
    } catch (err) {
      console.error(`[Login] ${channel} failed:`, err.message);
      return { success: false, error: 'The saved login could not be updated.' };
    }
  });
  handle('saved-login-save', (input) => savedLogin.save(input));
  handle('saved-login-load', () => savedLogin.load());
  handle('saved-login-clear', () => savedLogin.clear());
}

module.exports = { createSavedLogin, registerSavedLoginIpc, pickLogin };
