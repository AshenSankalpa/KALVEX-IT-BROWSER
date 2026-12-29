const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createStorageRecovery, registerStorageFailureIpc } = require('../storage-recovery');

function profile() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'virel-rec-'));
  const userData = path.join(base, 'virel-pos');
  const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(userData, rel)), { recursive: true }); fs.writeFileSync(path.join(userData, rel), text); };
  put('IndexedDB/site.leveldb/000003.log', 'held bills');
  put('IndexedDB/site.leveldb/LOCK', '');
  put('Local Storage/leveldb/000001.log', 'mirror');
  put('terminal-login.json', 'login');
  return { base, userData, root: path.join(base, 'virel-pos-recovery') };
}

test('copies the browser data only, keeps the originals and the newest three', async () => {
  const { base, userData, root } = profile();
  let time = Date.UTC(2026, 0, 1);
  const recovery = createStorageRecovery({ userData, root, now: () => new Date(time), free: async () => 1e12 });
  const first = await recovery.backup();
  assert.ok(first.success && first.copied === 2);
  assert.strictEqual(fs.readFileSync(path.join(first.folder, 'IndexedDB/site.leveldb/000003.log'), 'utf8'), 'held bills');
  assert.ok(!fs.existsSync(path.join(first.folder, 'IndexedDB/site.leveldb/LOCK')));
  assert.ok(!fs.existsSync(path.join(first.folder, 'terminal-login.json')));
  assert.strictEqual((await recovery.backup()).success, false, 'not again within half an hour');
  for (let i = 0; i < 4; i += 1) { time += 31 * 60 * 1000; await recovery.backup(); }
  assert.strictEqual(fs.readdirSync(root).length, 3);
  assert.ok(fs.existsSync(path.join(userData, 'IndexedDB/site.leveldb/000003.log')));
  fs.rmSync(base, { recursive: true, force: true });
});

test('a nearly full disk or a missing profile is reported, not thrown', async () => {
  const { base, userData, root } = profile();
  const full = createStorageRecovery({ userData, root, free: async () => 1000 });
  assert.match((await full.backup()).error, /free disk space/);
  const empty = createStorageRecovery({ userData: path.join(base, 'none'), root, free: async () => 1e12 });
  assert.strictEqual((await empty.backup()).success, false);
  const blocked = createStorageRecovery({ userData, root: path.join(userData, 'terminal-login.json', 'x') });
  assert.strictEqual((await blocked.backup()).success, false);
  blocked.markForNextStart();
  fs.rmSync(base, { recursive: true, force: true });
});

test('a reported failure is copied now and again at the next start', async () => {
  const { base, userData, root } = profile();
  const recovery = createStorageRecovery({ userData, root, free: async () => 1e12 });
  let handler;
  const logged = [];
  registerStorageFailureIpc({ handle: (channel, fn) => { handler = fn; } },
    { recovery, flush: () => { throw new Error('no'); }, log: (name, fields) => logged.push(fields.reason) });
  assert.deepStrictEqual(await handler({}, { reason: 'Customer 0771234567' }), { success: true, backedUp: true });
  assert.deepStrictEqual(logged, ['unavailable']);
  assert.ok(fs.existsSync(path.join(root, 'pending')));
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.strictEqual((await recovery.runPending()).success, true);
  assert.strictEqual(await recovery.runPending(), null);
  assert.ok(recovery.isWritable());
  fs.rmSync(base, { recursive: true, force: true });
});
