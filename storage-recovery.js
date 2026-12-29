// When the POS page cannot save the till, copy the browser's data aside. It
// only ever copies: the live profile is never moved, deleted or swapped for an
// empty one, so nothing the POS can still read is lost.

const fs = require('fs');
const path = require('path');

const FOLDERS = ['IndexedDB', 'Local Storage'];
const KEEP = 3;
const EVERY_MS = 30 * 60 * 1000;
const SPARE_BYTES = 500 * 1024 * 1024; // a copy must never be what fills the disk
const NAME = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;
const PENDING = 'pending';

// A file that is locked or damaged is skipped and counted; the rest is copied.
async function walk(from, onFile) {
  let entries;
  try {
    entries = await fs.promises.readdir(from, { withFileTypes: true });
  } catch (err) {
    return;
  }
  for (const entry of entries) {
    const full = path.join(from, entry.name);
    if (entry.isDirectory()) await walk(full, onFile);
    else if (entry.isFile() && entry.name !== 'LOCK') await onFile(full);
  }
}

async function freeBytes(folder) {
  const stats = await fs.promises.statfs(folder);
  return stats.bavail * stats.bsize;
}

function createStorageRecovery({ userData, root, log = () => {}, now = () => new Date(), free = freeBytes }) {
  const pending = path.join(root, PENDING);
  let lastAt = 0;
  let running = null;

  async function copy() {
    await fs.promises.mkdir(root, { recursive: true });
    const files = [];
    let size = 0;
    for (const name of FOLDERS) {
      await walk(path.join(userData, name), async (file) => {
        files.push(file);
        size += (await fs.promises.stat(file).catch(() => ({ size: 0 }))).size;
      });
    }
    if (files.length === 0) return { success: false, error: 'nothing to copy' };
    const room = await free(root).catch(() => Infinity);
    if (room < size + SPARE_BYTES) return { success: false, error: 'not enough free disk space' };

    const target = path.join(root, now().toISOString().replace(/[:.]/g, '-'));
    let copied = 0;
    let skipped = 0;
    for (const file of files) {
      const to = path.join(target, path.relative(userData, file));
      try {
        await fs.promises.mkdir(path.dirname(to), { recursive: true });
        await fs.promises.copyFile(file, to);
        copied += 1;
      } catch (err) {
        skipped += 1;
      }
    }
    if (copied === 0) return { success: false, error: 'no file could be copied' };

    // Older copies go only after a new one exists.
    const older = (await fs.promises.readdir(root)).filter((n) => NAME.test(n)).sort().slice(0, -KEEP);
    for (const name of older) await fs.promises.rm(path.join(root, name), { recursive: true, force: true });
    return { success: true, folder: target, copied, skipped };
  }

  async function run() {
    let result;
    try {
      result = await copy();
    } catch (err) {
      result = { success: false, error: err.code || err.message };
    }
    log('storage-backup', { success: result.success, copied: result.copied, skipped: result.skipped, error: result.error });
    return result;
  }

  function backup() {
    if (running) return running;
    if (lastAt && now().getTime() - lastAt < EVERY_MS) return Promise.resolve({ success: false, error: 'copied recently' });
    running = run().then((result) => {
      if (result.success) lastAt = now().getTime();
      running = null;
      return result;
    });
    return running;
  }

  // Also copy at the next start, before the page has the files open.
  function markForNextStart() {
    try {
      fs.mkdirSync(root, { recursive: true });
      fs.writeFileSync(pending, '');
    } catch (err) { /* the disk may be full; the copy made now still counts */ }
  }

  async function runPending() {
    if (!fs.existsSync(pending)) return null;
    const result = await run();
    if (result.success) fs.rmSync(pending, { force: true });
    return result;
  }

  function isWritable() {
    const probe = path.join(userData, '.write-check');
    try {
      fs.writeFileSync(probe, 'ok');
      fs.rmSync(probe, { force: true });
      return true;
    } catch (err) {
      return false;
    }
  }

  return { backup, markForNextStart, runPending, isWritable };
}

const REASONS = new Set(['quota', 'unavailable', 'unreadable']);

function registerStorageFailureIpc(ipc, { recovery, flush, log = () => {} }) {
  ipc.handle('storage-failure', async (event, info) => {
    const reason = REASONS.has(info?.reason) ? info.reason : 'unavailable';
    log('storage-failure', { reason });
    recovery.markForNextStart();
    try {
      flush();
    } catch (err) { /* the copy still has what reached the disk */ }
    const result = await recovery.backup();
    return { success: true, backedUp: result.success };
  });
}

module.exports = { createStorageRecovery, registerStorageFailureIpc };
