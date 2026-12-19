// The window the POS page opens at /customer-display. It fills, without a frame,
// the screen the cashier window is not on, stays hidden when there is no other
// screen. It can be tapped but never takes focus, so scanner and keyboard
// input stay with the cashier. It has no preload. The cart still reaches it through the
// page's own BroadcastChannel. No Electron imports.

const DISPLAY_PATH = '/customer-display';
const SETTLE_MS = 600; // Windows moves windows around just after a screen changes

const NO_SCREEN_MESSAGE = 'No second screen is connected, so the customer display is hidden. It appears when one is plugged in.';

function isDisplayUrl(url, appUrl) {
  try {
    const target = new URL(url);
    return target.origin === new URL(appUrl).origin && target.pathname.replace(/\/+$/, '') === DISPLAY_PATH;
  } catch (err) {
    return false;
  }
}

function pickDisplay(displays, cashierId) {
  return displays.find((display) => display.id !== cashierId) || null;
}

// The end of a tap or click.
const TAP_ENDS = new Set(['mouseUp', 'touchEnd', 'pointerUp', 'gestureTap']);

const sameBounds = (a, b) => ['x', 'y', 'width', 'height'].every((key) => a[key] === b[key]);

// screen          - Electron's screen module (used only once a window exists)
// getMainWindow() - the cashier window
// protect(win, url) - navigation guard and offline / crash recovery
// notify(message) - tells the cashier
function createCustomerDisplay({ screen, appUrl, getMainWindow, protect, notify, settleMs = SETTLE_MS }) {
  let current = null; // the display window
  let cashierId = null;
  let told = false;
  let timer = null;

  function cashierDisplayId() {
    const main = getMainWindow();
    // A minimized window reports off-screen bounds: keep where it last was.
    if (main && !main.isDestroyed() && !main.isMinimized()) cashierId = screen.getDisplayMatching(main.getBounds()).id;
    if (!screen.getAllDisplays().some((d) => d.id === cashierId)) cashierId = screen.getPrimaryDisplay().id;
    return cashierId;
  }

  function place() {
    if (!current || current.isDestroyed()) return;
    const target = pickDisplay(screen.getAllDisplays(), cashierDisplayId());
    if (!target) {
      if (current.isVisible()) current.hide();
      if (!told) notify(NO_SCREEN_MESSAGE);
      told = true;
      return;
    }
    told = false;
    if (current.isVisible() && sameBounds(current.getBounds(), target.bounds)) return;
    // The screen's whole bounds, not its work area: that covers the taskbar.
    // Set twice, as the first move between screens can use the old scaling.
    current.setBounds(target.bounds);
    current.setBounds(target.bounds);
    current.showInactive();
    // A window that never takes focus must be told to stay above the taskbar.
    current.setAlwaysOnTop(true, 'screen-saver');
  }

  // The window is not focusable, so a tap should leave focus where it was. If
  // Windows moved it anyway, hand it back.
  function restoreFocus() {
    const main = getMainWindow();
    if (!main || main.isDestroyed() || main.isMinimized() || main.isFocused()) return;
    main.focus();
    main.webContents.focus();
  }

  // Now, and again once Windows has finished rearranging.
  function replace() {
    place();
    clearTimeout(timer);
    timer = setTimeout(place, settleMs);
  }

  const windowOptions = () => ({
    show: false,
    frame: false,
    thickFrame: false, // no resize border: with one, a fixed window overshoots the screen
    autoHideMenuBar: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    focusable: false,
    skipTaskbar: true,
    backgroundColor: '#0a0b0f',
    webPreferences: { preload: undefined, nodeIntegration: false, contextIsolation: true, sandbox: true }
  });

  function attach(win) {
    if (current && current !== win && !current.isDestroyed()) current.destroy();
    current = win;
    told = false;
    const home = new URL(DISPLAY_PATH, appUrl).href;
    protect(win, home);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('input-event', (event, input) => {
      if (TAP_ENDS.has(input.type)) restoreFocus();
    });
    win.on('focus', restoreFocus);
    // Customers can touch this screen: it stays on the display page.
    win.webContents.on('did-navigate-in-page', (event, url, isMainFrame) => {
      if (isMainFrame && !isDisplayUrl(url, appUrl)) win.loadURL(home).catch(() => {});
    });

    const main = getMainWindow();
    const screenEvents = ['display-added', 'display-removed', 'display-metrics-changed'];
    const mainEvents = ['move', 'resize', 'restore', 'enter-full-screen', 'leave-full-screen'];
    const close = () => { if (!win.isDestroyed()) win.destroy(); };
    screenEvents.forEach((name) => screen.on(name, replace));
    mainEvents.forEach((name) => main.on(name, replace));
    main.on('closed', close);

    win.once('closed', () => {
      screenEvents.forEach((name) => screen.removeListener(name, replace));
      if (!main.isDestroyed()) {
        mainEvents.forEach((name) => main.removeListener(name, replace));
        main.removeListener('closed', close);
      }
      if (current === win) {
        current = null;
        clearTimeout(timer);
      }
    });
    replace();
  }

  return { isDisplayUrl: (url) => isDisplayUrl(url, appUrl), windowOptions, attach };
}

module.exports = { createCustomerDisplay, isDisplayUrl, pickDisplay, NO_SCREEN_MESSAGE };
