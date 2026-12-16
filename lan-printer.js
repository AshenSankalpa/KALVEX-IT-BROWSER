// Raw ESC/POS to a network printer (TCP, usually port 9100). Adapted from the
// offline desktop app's lanPrinter.js. No Electron imports.
//
// Unlike that app, the page here is remote, so only addresses on the local
// network are accepted.

const net = require('net');
const dns = require('dns');

const DEFAULT_PORT = 9100;
const HOST_RE = /^(?=.{1,253}$)([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
const MAX_BYTES = 2 * 1024 * 1024;

function isLocalNetworkAddress(address) {
  if (!net.isIPv4(address)) return false;
  const [a, b] = address.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

// Returns { host, port } or throws an Error whose message is shown to the user.
function normalizeAddress(host, port) {
  const h = String(host ?? '').trim();
  if (!h) throw new Error("Enter the printer's IP address (for example 192.168.1.50).");
  if (!HOST_RE.test(h)) throw new Error(`"${h}" is not a valid IP address or host name.`);
  const raw = String(port ?? '').trim();
  const p = raw === '' ? DEFAULT_PORT : Number(raw);
  if (!Number.isInteger(p) || p < 1 || p > 65535) throw new Error(`"${raw}" is not a valid port (usually 9100).`);
  return { host: h, port: p };
}

// The checked IP is what gets connected to, so a name cannot resolve differently
// between the check and the connection.
async function resolveLocal(host, port) {
  const address = normalizeAddress(host, port);
  const ip = net.isIPv4(address.host) ? address.host : (await dns.promises.lookup(address.host, { family: 4 })).address;
  if (!isLocalNetworkAddress(ip)) throw new Error(`${address.host} is not a printer on the local network.`);
  return { ip, port: address.port, label: `${address.host}:${address.port}` };
}

function describe(err, label) {
  const code = err && err.code;
  if (code === 'ECONNREFUSED') return `${label} refused the connection.`;
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return `${label} is unreachable. Check the cable or Wi-Fi and the IP address.`;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `Could not find ${label} on the network.`;
  if (code === 'ETIMEDOUT') return `${label} did not answer. Is the printer switched on?`;
  return (err && err.message) || 'Unknown network error';
}

function connect(ip, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    const timer = setTimeout(() => {
      socket.destroy();
      reject(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }));
    }, timeoutMs);
    socket.once('error', (err) => { clearTimeout(timer); socket.destroy(); reject(err); });
    socket.connect({ host: ip, port }, () => { clearTimeout(timer); resolve(socket); });
  });
}

// Resolves once the bytes are flushed to the printer.
function send(socket, buffer, label, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };
    const timer = setTimeout(() => done({ success: false, message: `${label} stopped accepting data.` }), timeoutMs);
    socket.once('error', (err) => done({ success: false, message: describe(err, label) }));
    socket.end(buffer, () => done({ success: true, message: `Sent ${buffer.length} bytes to ${label}` }));
  });
}

// Opens a connection and closes it: no bytes are sent, so nothing prints.
async function probe(host, port, { resolve = resolveLocal, timeoutMs = 3000 } = {}) {
  let target;
  try {
    target = await resolve(host, port);
    const started = Date.now();
    const socket = await connect(target.ip, target.port, timeoutMs);
    socket.end();
    socket.destroy();
    return { success: true, message: `Connected to ${target.label}`, latencyMs: Date.now() - started };
  } catch (err) {
    return { success: false, message: describe(err, target?.label || String(host)) };
  }
}

async function sendRaw(host, port, data, { resolve = resolveLocal, timeoutMs = 8000 } = {}) {
  const buffer = Buffer.from(data || []);
  if (buffer.length === 0 || buffer.length > MAX_BYTES) return { success: false, message: 'Nothing that can be sent.' };
  let target;
  try {
    target = await resolve(host, port);
    const socket = await connect(target.ip, target.port, Math.min(timeoutMs, 4000));
    return await send(socket, buffer, target.label, timeoutMs);
  } catch (err) {
    return { success: false, message: describe(err, target?.label || String(host)) };
  }
}

module.exports = { probe, sendRaw, normalizeAddress, isLocalNetworkAddress, resolveLocal, DEFAULT_PORT };
