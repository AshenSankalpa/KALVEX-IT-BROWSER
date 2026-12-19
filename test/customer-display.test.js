const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { createCustomerDisplay, isDisplayUrl, pickDisplay, NO_SCREEN_MESSAGE } = require('../customer-display');

const POS = 'https://virelpos.kalvexit.com';
const screenAt = (id, x, y) => ({ id, bounds: { x, y, width: 1920, height: 1080 } });
const MAIN = screenAt(1, 0, 0);

function fakeScreen(displays) {
  const screen = new EventEmitter();
  screen.displays = displays;
  screen.getAllDisplays = () => screen.displays;
  screen.getPrimaryDisplay = () => screen.displays[0];
  screen.getDisplayMatching = (b) => screen.displays.find((d) => d.bounds.x === b.x && d.bounds.y === b.y) || screen.displays[0];
  return screen;
}

// Has no focus() or show(): calling either would throw.
function fakeWindow(bounds) {
  const win = Object.assign(new EventEmitter(), {
    bounds, visible: false, full: false, minimized: false, destroyed: false,
    webContents: { setWindowOpenHandler() {} },
    getBounds: () => win.bounds,
    setBounds: (b) => { win.bounds = { ...b }; },
    isVisible: () => win.visible,
    isFullScreen: () => win.full,
    setFullScreen: (on) => { win.full = on; },
    showInactive: () => { win.visible = true; },
    hide: () => { win.visible = false; },
    isMinimized: () => win.minimized,
    isDestroyed: () => win.destroyed,
    destroy: () => { win.destroyed = true; win.emit('closed'); }
  });
  return win;
}

function setup(displays) {
  const screen = fakeScreen(displays);
  const main = fakeWindow({ ...MAIN.bounds });
  const win = fakeWindow({ x: 0, y: 0, width: 800, height: 600 });
  const messages = [];
  const protectedUrls = [];
  const display = createCustomerDisplay({
    screen, appUrl: POS, getMainWindow: () => main, settleMs: 0,
    protect: (w, url) => protectedUrls.push(url),
    notify: (m) => messages.push(m)
  });
  display.attach(win);
  return { screen, main, win, messages, protectedUrls, display };
}

test('only /customer-display on the POS site is the customer display', () => {
  assert.ok(isDisplayUrl(`${POS}/customer-display`, POS));
  assert.ok(isDisplayUrl(`${POS}/customer-display/?v=2`, POS));
  for (const url of [`${POS}/`, `${POS}/customer-displays`, 'https://example.com/customer-display',
    'http://virelpos.kalvexit.com/customer-display', `blob:${POS}/abc`, 'about:blank', '']) {
    assert.ok(!isDisplayUrl(url, POS), url);
  }
});

test('the window cannot take focus, has no preload, and recovers to its own page', () => {
  const { display, protectedUrls } = setup([MAIN]);
  const options = display.windowOptions();
  assert.strictEqual(options.focusable, false);
  assert.strictEqual(options.frame, false);
  assert.strictEqual(options.show, false);
  assert.strictEqual(options.webPreferences.preload, undefined);
  assert.deepStrictEqual(protectedUrls, [`${POS}/customer-display`]);
});

test('with one screen it stays hidden and the cashier is told once', () => {
  const { screen, win, messages } = setup([MAIN]);
  screen.emit('display-metrics-changed');
  assert.strictEqual(win.visible, false);
  assert.deepStrictEqual(messages, [NO_SCREEN_MESSAGE]);
});

test('it goes to the screen without the cashier window, on any side', () => {
  for (const other of [screenAt(2, 1920, 0), screenAt(2, -1920, 0), screenAt(2, 0, -1080)]) {
    const { win, messages } = setup([MAIN, other]);
    assert.deepStrictEqual(win.bounds, other.bounds);
    assert.ok(win.visible && win.full);
    assert.deepStrictEqual(messages, []);
  }
  assert.strictEqual(pickDisplay([MAIN, screenAt(2, 1920, 0)], 2).id, 1);
});

test('it follows screens being plugged in, unplugged and the cashier window moving', () => {
  const second = screenAt(2, 1920, 0);
  const { screen, main, win, messages } = setup([MAIN]);

  screen.displays = [MAIN, second];
  screen.emit('display-added');
  assert.ok(win.visible);
  assert.deepStrictEqual(win.bounds, second.bounds);

  main.bounds = { ...second.bounds };
  main.emit('move');
  assert.deepStrictEqual(win.bounds, MAIN.bounds);

  main.minimized = true; // off-screen bounds must not pull it onto the cashier's screen
  main.bounds = { x: -32000, y: -32000, width: 160, height: 28 };
  screen.emit('display-metrics-changed');
  assert.deepStrictEqual(win.bounds, MAIN.bounds);

  screen.displays = [MAIN];
  screen.emit('display-removed');
  assert.strictEqual(win.visible, false);
  assert.strictEqual(messages.length, 2);
});

test('closing the cashier window closes it and drops every listener', () => {
  const { screen, main, win } = setup([MAIN]);
  main.emit('closed');
  assert.ok(win.destroyed);
  assert.strictEqual(screen.eventNames().length, 0);
  assert.strictEqual(main.eventNames().length, 0);
});
