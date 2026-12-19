// The shop's own promo picture or video for the customer display, played from
// this computer so it costs no internet data. The one file the cashier picked
// is served at kalvex-media://promo/<id>; a request never names a path. No
// Electron imports.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');

const SCHEME = 'kalvex-media';
// bypassCSP: the POS page's security policy does not list this scheme.
const MEDIA_PRIVILEGES = { scheme: SCHEME, privileges: { standard: true, secure: true, stream: true, bypassCSP: true } };

const at = (head, offset, text) => head.toString('latin1', offset, offset + text.length) === text;
const TYPES = {
  '.png': { type: 'image', mime: 'image/png', is: (h) => at(h, 0, '\x89PNG') },
  '.jpg': { type: 'image', mime: 'image/jpeg', is: (h) => at(h, 0, '\xff\xd8\xff') },
  '.webp': { type: 'image', mime: 'image/webp', is: (h) => at(h, 0, 'RIFF') && at(h, 8, 'WEBP') },
  '.mp4': { type: 'video', mime: 'video/mp4', is: (h) => at(h, 4, 'ftyp') },
  '.webm': { type: 'video', mime: 'video/webm', is: (h) => at(h, 0, '\x1a\x45\xdf\xa3') }
};
TYPES['.jpeg'] = TYPES['.jpg'];
const EXTENSIONS = Object.keys(TYPES).map((ext) => ext.slice(1));

// One "bytes=" range: { start, end }, null to send the whole file, or false
// when it lies outside the file.
function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec((header || '').trim());
  if (!match || (!match[1] && !match[2])) return null;
  if (!match[1]) {
    const last = Number(match[2]);
    return last > 0 && size > 0 ? { start: Math.max(0, size - last), end: size - 1 } : false;
  }
  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (match[2] && Number(match[2]) < start) return null;
  return start < size ? { start, end } : false;
}

// getStore() -> an electron-store (or anything with get / set / delete)
function createPromoMedia({ getStore }) {
  const saved = () => {
    const entry = getStore().get('media');
    return entry && typeof entry.path === 'string' && TYPES[path.extname(entry.path).toLowerCase()] ? entry : null;
  };
  const statFile = async (file) => {
    const stat = await fs.promises.stat(file);
    if (!stat.isFile() || stat.size === 0) throw new Error('not a readable file');
    return stat;
  };

  // Remembers a file the cashier picked. Its content has to match its name.
  async function choose(file) {
    const kind = TYPES[path.extname(String(file)).toLowerCase()];
    if (!kind) return { success: false, error: `Choose a ${EXTENSIONS.join(', ')} file.` };
    let handle;
    try {
      await statFile(file);
      handle = await fs.promises.open(file, 'r');
      const head = Buffer.alloc(12);
      await handle.read(head, 0, head.length, 0);
      if (!kind.is(head)) return { success: false, error: 'That file is not the kind its name says.' };
    } catch (err) {
      return { success: false, error: 'That file cannot be read.' };
    } finally {
      await handle?.close();
    }
    getStore().set('media', { path: path.resolve(file), id: crypto.randomBytes(12).toString('hex') });
    return { success: true, ...(await current()) };
  }

  // { media: { url, type, name, size } | null, missing }. missing: a file was
  // chosen but cannot be read now; it is used again if it comes back.
  async function current() {
    const entry = saved();
    if (!entry) return { media: null, missing: false };
    try {
      const { size } = await statFile(entry.path);
      const { type } = TYPES[path.extname(entry.path).toLowerCase()];
      return { media: { url: `${SCHEME}://promo/${entry.id}`, type, name: path.basename(entry.path), size }, missing: false };
    } catch (err) {
      return { media: null, missing: true };
    }
  }

  function clear() {
    getStore().delete('media');
    return { success: true };
  }

  async function serve(request) {
    const refuse = (status, headers) => new Response(null, { status, headers });
    if (request.method !== 'GET' && request.method !== 'HEAD') return refuse(405);
    let handle;
    try {
      const entry = saved();
      const url = new URL(request.url);
      if (!entry || url.hostname !== 'promo' || url.pathname !== `/${entry.id}`) return refuse(404);
      handle = await fs.promises.open(entry.path, 'r');
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size === 0) throw new Error('not a readable file');

      const range = parseRange(request.headers.get('range'), stat.size);
      if (range === false) {
        await handle.close();
        return refuse(416, { 'content-range': `bytes */${stat.size}` });
      }
      const { start, end } = range || { start: 0, end: stat.size - 1 };
      const headers = {
        'content-type': TYPES[path.extname(entry.path).toLowerCase()].mime,
        'content-length': String(end - start + 1),
        'accept-ranges': 'bytes',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff'
      };
      if (range) headers['content-range'] = `bytes ${start}-${end}/${stat.size}`;
      const status = range ? 206 : 200;
      if (request.method === 'HEAD') {
        await handle.close();
        return new Response(null, { status, headers });
      }
      return new Response(Readable.toWeb(handle.createReadStream({ start, end })), { status, headers });
    } catch (err) {
      await handle?.close().catch(() => {});
      return refuse(404);
    }
  }

  return { choose, current, clear, serve };
}

// For the POS page only. pickFile() -> the chosen path, or null if cancelled.
function registerPromoMediaIpc(ipcMain, media, { allowed, pickFile }) {
  const handle = (channel, run) => ipcMain.handle(channel, async (event) => {
    if (!allowed(event)) return { success: false, error: 'Not allowed.' };
    try {
      return await run();
    } catch (err) {
      console.error(`[Media] ${channel} failed:`, err.message);
      return { success: false, error: 'The promo media setting could not be changed.' };
    }
  });
  handle('promo-media-get', async () => ({ success: true, ...(await media.current()) }));
  handle('promo-media-pick', async () => {
    const file = await pickFile(EXTENSIONS);
    return file ? media.choose(file) : { success: false, canceled: true };
  });
  handle('promo-media-clear', async () => media.clear());
}

module.exports = { SCHEME, MEDIA_PRIVILEGES, createPromoMedia, registerPromoMediaIpc, parseRange };
