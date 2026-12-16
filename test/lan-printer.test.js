const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const lan = require('../lan-printer');

test('only local network addresses are accepted', async () => {
  for (const ip of ['10.0.0.5', '172.16.1.9', '172.31.255.1', '192.168.1.50', '169.254.10.1']) {
    assert.ok(lan.isLocalNetworkAddress(ip), ip);
  }
  for (const ip of ['127.0.0.1', '8.8.8.8', '172.32.0.1', '192.169.1.1', '0.0.0.0', '::1', 'printer']) {
    assert.ok(!lan.isLocalNetworkAddress(ip), ip);
  }
  assert.strictEqual((await lan.sendRaw('8.8.8.8', '9100', Buffer.from('x'))).success, false);
  assert.strictEqual((await lan.probe('127.0.0.1', '9100')).success, false);
});

test('rejects a bad address or port', () => {
  assert.throws(() => lan.normalizeAddress('', '9100'));
  assert.throws(() => lan.normalizeAddress('192.168.1.50', '70000'));
  assert.throws(() => lan.normalizeAddress('http://x', '9100'));
  assert.deepStrictEqual(lan.normalizeAddress(' 192.168.1.50 ', ''), { host: '192.168.1.50', port: 9100 });
});

test('delivers the bytes, and a probe sends none', async () => {
  const received = [];
  const server = net.createServer((socket) => {
    const chunks = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('end', () => { received.push(Buffer.concat(chunks)); socket.end(); });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const resolve = async () => ({ ip: '127.0.0.1', port: server.address().port, label: 'test printer' });
  try {
    assert.strictEqual((await lan.probe('x', 1, { resolve })).success, true);
    assert.strictEqual((await lan.sendRaw('x', 1, Buffer.from([27, 64, 65]), { resolve })).success, true);
    await new Promise((r) => setTimeout(r, 200));
    assert.deepStrictEqual(received.map((b) => [...b]), [[], [27, 64, 65]]);
  } finally {
    server.close();
  }
});
