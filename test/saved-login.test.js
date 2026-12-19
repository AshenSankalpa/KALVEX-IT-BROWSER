const test = require('node:test');
const assert = require('node:assert');
const { createSavedLogin, pickLogin } = require('../saved-login');

// Reversible stand-in for safeStorage (the real one is tested in e2e/).
const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from(text, 'utf8').map((b) => b ^ 0x5a),
  decryptString: (buffer) => Buffer.from(buffer.map((b) => b ^ 0x5a)).toString('utf8')
};

function setup(overrides) {
  const data = new Map();
  const store = { get: (k) => data.get(k), set: (k, v) => data.set(k, v), delete: (k) => data.delete(k) };
  return { data, login: createSavedLogin({ safeStorage: { ...safeStorage, ...overrides }, getStore: () => store }) };
}

const decrypted = (data) => JSON.parse(safeStorage.decryptString(Buffer.from(data.get('login'), 'base64')));

test('keeps only the username and password, never a PIN', () => {
  const { data, login } = setup();
  const input = { username: 'shop@example.com', password: 'test-pass', pin: '4821', PIN: '4821', securityPin: '4821', extra: { pin: '4821' } };
  assert.deepStrictEqual(login.save(input), { success: true });
  assert.deepStrictEqual(Object.keys(decrypted(data)), ['username', 'password']);
  assert.ok(!JSON.stringify(decrypted(data)).includes('4821'));
  assert.deepStrictEqual(login.load().credentials, { username: 'shop@example.com', password: 'test-pass' });
});

test('a PIN already in the file is never handed back', () => {
  const { data, login } = setup();
  data.set('login', safeStorage.encryptString(JSON.stringify({ username: 'u', password: 'p', pin: '4821' })).toString('base64'));
  assert.deepStrictEqual(login.load().credentials, { username: 'u', password: 'p' });
});

test('a PIN on its own is not a login', () => {
  const { data, login } = setup();
  assert.strictEqual(login.save({ pin: '4821' }).success, false);
  assert.strictEqual(login.save({ username: 'u', pin: '4821' }).success, false);
  assert.strictEqual(data.size, 0);
  assert.strictEqual(pickLogin(null), null);
  assert.strictEqual(pickLogin({ username: 'u', password: 1234 }), null);
});

test('nothing is written when Windows cannot encrypt', () => {
  const { data, login } = setup({ isEncryptionAvailable: () => false });
  assert.strictEqual(login.save({ username: 'u', password: 'p' }).success, false);
  assert.strictEqual(data.size, 0);
});

test('unchecking clears it, and an unreadable entry is removed', () => {
  const { data, login } = setup();
  login.save({ username: 'u', password: 'p' });
  login.clear();
  assert.strictEqual(login.load().credentials, null);
  data.set('login', 'not-encrypted-by-us');
  assert.strictEqual(login.load().credentials, null);
  assert.strictEqual(data.size, 0);
});
