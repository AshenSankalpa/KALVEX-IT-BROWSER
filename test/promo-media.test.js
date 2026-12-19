const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPromoMedia, registerPromoMediaIpc, parseRange } = require('../promo-media');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'virel-media-'));
const MP4 = Buffer.concat([Buffer.from('\0\0\0\x18ftypisom', 'latin1'), Buffer.alloc(3 * 1024 * 1024, 7), Buffer.from('END!')]);
const file = (name, content) => {
  const full = path.join(dir, name);
  fs.writeFileSync(full, content);
  return full;
};

function setup() {
  const data = new Map();
  const store = { get: (k) => data.get(k), set: (k, v) => data.set(k, v), delete: (k) => data.delete(k) };
  return { media: createPromoMedia({ getStore: () => store }), data };
}
const get = (media, url, range, method = 'GET') => media.serve(new Request(url, { method, headers: range ? { range } : {} }));
const body = async (res) => Buffer.from(await res.arrayBuffer());

test('only the five kinds of file are accepted, and only if the content matches', async () => {
  const { media } = setup();
  const good = [['a.png', '\x89PNG\r\n'], ['a.JPG', '\xff\xd8\xff\xe0'], ['a.jpeg', '\xff\xd8\xff\xe1'],
    ['a.webp', 'RIFF\0\0\0\0WEBPVP8 '], ['a.webm', '\x1a\x45\xdf\xa3'], ['a.mp4', '\0\0\0\x18ftypmp42']];
  for (const [name, head] of good) assert.ok((await media.choose(file(name, Buffer.from(head, 'latin1')))).success, name);
  for (const [name, content] of [['a.txt', 'x'], ['b.svg', '<svg/>'], ['b.mp4', 'MZ not a video'], ['c.png', '']]) {
    assert.strictEqual((await media.choose(file(name, content))).success, false, name);
  }
  assert.strictEqual((await media.choose(path.join(dir, 'gone.png'))).success, false);
  assert.strictEqual((await media.current()).media.name, 'a.mp4'); // a refused file changes nothing
});

test('a large video is served whole or by range', async () => {
  const { media } = setup();
  const { media: chosen } = await media.choose(file('big.mp4', MP4));
  assert.strictEqual(chosen.type, 'video');
  assert.strictEqual(chosen.size, MP4.length);
  assert.match(chosen.url, /^kalvex-media:\/\/promo\/[0-9a-f]{24}$/);

  const whole = await get(media, chosen.url);
  assert.strictEqual(whole.status, 200);
  assert.strictEqual(whole.headers.get('content-type'), 'video/mp4');
  assert.strictEqual(whole.headers.get('accept-ranges'), 'bytes');
  assert.ok((await body(whole)).equals(MP4));

  for (const [range, start, end] of [['bytes=0-99', 0, 99], ['bytes=1000000-', 1000000, MP4.length - 1],
    ['bytes=-4', MP4.length - 4, MP4.length - 1], ['bytes=5-999999999', 5, MP4.length - 1]]) {
    const part = await get(media, chosen.url, range);
    assert.strictEqual(part.status, 206, range);
    assert.strictEqual(part.headers.get('content-range'), `bytes ${start}-${end}/${MP4.length}`);
    assert.strictEqual(part.headers.get('content-length'), String(end - start + 1));
    assert.ok((await body(part)).equals(MP4.subarray(start, end + 1)), range);
  }
  const past = await get(media, chosen.url, `bytes=${MP4.length}-`);
  assert.strictEqual(past.status, 416);
  assert.strictEqual(past.headers.get('content-range'), `bytes */${MP4.length}`);
  assert.strictEqual((await get(media, chosen.url, null, 'HEAD')).body, null);
  assert.strictEqual((await get(media, chosen.url, null, 'POST')).status, 405);
  assert.strictEqual(parseRange('bytes=9-1', 100), null);
  assert.strictEqual(parseRange('bytes=0-1,5-6', 100), null);
});

test('no other file can be reached through the address', async () => {
  const { media } = setup();
  const { media: chosen } = await media.choose(file('one.png', Buffer.from('\x89PNG', 'latin1')));
  file('secret.png', Buffer.from('\x89PNGsecret', 'latin1'));
  for (const url of ['kalvex-media://promo/secret.png', 'kalvex-media://promo/../secret.png',
    `${chosen.url}/../secret.png`, 'kalvex-media://promo/%2e%2e%2fsecret.png', 'kalvex-media://promo/C:/Windows/win.ini',
    chosen.url.replace('//promo/', '//other/'), 'kalvex-media://promo/']) {
    assert.strictEqual((await get(media, url)).status, 404, url);
  }
});

test('a moved file is reported, answers 404, and works again when it is back', async () => {
  const { media } = setup();
  const source = file('moving.png', Buffer.from('\x89PNG', 'latin1'));
  const { media: chosen } = await media.choose(source);
  fs.renameSync(source, `${source}.bak`);
  assert.deepStrictEqual(await media.current(), { media: null, missing: true });
  assert.strictEqual((await get(media, chosen.url)).status, 404);
  fs.renameSync(`${source}.bak`, source);
  assert.strictEqual((await media.current()).media.url, chosen.url);
  media.clear();
  assert.deepStrictEqual(await media.current(), { media: null, missing: false });
  assert.strictEqual((await get(media, chosen.url)).status, 404);
});

test('the page calls are refused to anyone but the POS page', async () => {
  const { media, data } = setup();
  const handlers = {};
  let allowed = false;
  let picked = null;
  registerPromoMediaIpc({ handle: (n, f) => { handlers[n] = f; } }, media, { allowed: () => allowed, pickFile: async () => picked });
  for (const channel of Object.keys(handlers)) assert.strictEqual((await handlers[channel]({})).success, false, channel);
  assert.strictEqual(data.size, 0);
  allowed = true;
  assert.deepStrictEqual(await handlers['promo-media-pick']({}), { success: false, canceled: true });
  picked = file('pick.png', Buffer.from('\x89PNG', 'latin1'));
  assert.strictEqual((await handlers['promo-media-pick']({})).media.name, 'pick.png');
  assert.strictEqual((await handlers['promo-media-get']({})).media.type, 'image');
  assert.deepStrictEqual(await handlers['promo-media-clear']({}), { success: true });
});
