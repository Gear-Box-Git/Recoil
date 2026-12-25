import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { TICK_RATE } from '../shared/game.js';
import { Room } from './room.js';
import { acceptUpgrade, refuseUpgrade } from './ws.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TICK_MS = 1000 / TICK_RATE;
const MAX_BACKLOG_MS = 250;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
};

/** File on disk for a request URL, or null if it is malformed or outside public/ and shared/. */
export function resolveFile(url) {
  let name;
  try { name = decodeURIComponent(url.split(/[?#]/)[0]); } catch { return null; }
  if (!name.startsWith('/') || /[\0\\:]/.test(name)) return null;
  name = path.posix.normalize(name);
  if (name.endsWith('/')) name += 'index.html';
  return path.join(ROOT, name.startsWith('/shared/') ? '' : 'public', name);
}

async function serveStatic(req, res) {
  const reply = (status, type, body, headers = {}) => {
    res.writeHead(status, { 'Content-Type': type, 'Content-Length': body.length,
      'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', ...headers });
    res.end(req.method === 'HEAD' ? undefined : body);
  };
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return reply(405, MIME['.txt'], 'Method not allowed', { Allow: 'GET, HEAD' });
  }
  const file = resolveFile(req.url);
  if (!file) return reply(400, MIME['.txt'], 'Bad request');
  let body;
  try { body = await readFile(file); } catch { return reply(404, MIME['.txt'], 'Not found'); }
  reply(200, MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream', body);
}

/** advance(now) runs the ticks due by now and returns the ms until the next one. */
export function createTicker(tick, start) {
  let last = start, backlog = 0;
  return (now) => {
    backlog += now - last;
    last = now;
    if (backlog > MAX_BACKLOG_MS) backlog = TICK_MS;    // long stall: resume, do not fast-forward
    while (backlog >= TICK_MS) {
      backlog -= TICK_MS;
      tick();
    }
    return TICK_MS - backlog;
  };
}

const VIRTUAL = /docker|veth|virbr|^br-|vmware|vmnet|virtualbox|vbox|hyper-v|wsl|tailscale|zerotier|hamachi|bluetooth|^tun|^tap|^utun/i;

/** http URLs of this machine's IPv4 addresses, the most likely LAN address first. */
export function lanUrls(port, interfaces = networkInterfaces()) {
  const rank = (name, address) => {
    const kind = [/^192\.168\./, /^10\./, /^172\.(1[6-9]|2\d|3[01])\./].findIndex((re) => re.test(address));
    const virtual = VIRTUAL.test(name) || address.startsWith('192.168.56.');   // VirtualBox's default network
    return (kind < 0 ? 3 : kind) + (address.startsWith('169.254.') ? 1 : 0) + (virtual ? 10 : 0);
  };
  return Object.entries(interfaces)
    .flatMap(([name, list = []]) => list
      .filter((a) => !a.internal && (a.family === 'IPv4' || a.family === 4))
      .map((a) => ({ address: a.address, rank: rank(name, a.address) })))
    .sort((a, b) => a.rank - b.rank)
    .map(({ address }) => `http://${address}:${port}`);
}

/** Starts the game server. Resolves to { port, room, close() }; rejects if it cannot listen. */
export function start({ port = 3000 } = {}) {
  let boundPort = port;
  const room = new Room(() => lanUrls(boundPort));
  const connections = new Set();
  let timer;

  const server = createServer(serveStatic);
  server.on('upgrade', (req, socket, head) => {
    if (req.url.split('?')[0] !== '/ws') return refuseUpgrade(socket, '404 Not Found');
    const connection = acceptUpgrade(req, socket);
    if (!connection) return;
    connections.add(connection);
    connection.onmessage = (text) => room.message(connection, text);
    connection.onclose = () => {
      connections.delete(connection);
      room.leave(connection);
    };
    room.join(connection);
    if (head.length) connection.receive(head);
  });

  const close = () => new Promise((resolve) => {
    clearTimeout(timer);
    for (const connection of connections) connection.terminate();
    server.close(resolve);
    server.closeAllConnections?.();
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, () => {
      server.off('error', reject);
      server.on('error', (err) => console.error(`Server error: ${err.message}`));
      boundPort = server.address().port;
      const advance = createTicker(() => room.step(), performance.now());
      const loop = () => { timer = setTimeout(loop, Math.max(1, advance(performance.now()))); };
      loop();
      resolve({ port: boundPort, room, close });
    });
  });
}

function banner(port) {
  const [best, ...others] = lanUrls(port);
  const lines = ['', '  RECOIL is running', '', `  You:       http://localhost:${port}`];
  if (best) {
    lines.push(`  Opponent:  ${best}`, '', '  Send the Opponent link to someone on the same Wi-Fi or network.');
    if (others.length) lines.push('  If it does not open for them, try:', ...others.map((url) => `             ${url}`));
    lines.push('  If your firewall asks, allow Node.js on private networks.');
  } else {
    lines.push('', '  No network found. Connect to Wi-Fi or a LAN and restart to play against someone.');
  }
  lines.push('', '  Press Ctrl+C to stop.', '');
  return lines.join('\n');
}

async function main() {
  const wanted = process.argv[2] ?? process.env.PORT ?? '3000';
  const port = Number(wanted);
  if (!/^\d+$/.test(wanted) || port > 65535) {
    console.error(`"${wanted}" is not a valid port. Usage: node server/index.js [port]`);
    process.exit(1);
  }
  try {
    console.log(banner((await start({ port })).port));
  } catch (err) {
    if (err.code === 'EADDRINUSE') {
      console.error(`Port ${port} is already in use. Is Recoil already running? `
        + `Close it, or pick another port: node server/index.js ${port === 65535 ? 3000 : port + 1}`);
    } else {
      console.error(`Could not start on port ${port}: ${err.message}`);
    }
    process.exit(1);
  }
}

function isMain() {
  try {
    return createRequire(import.meta.url).resolve(path.resolve(process.argv[1])) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}
if (isMain()) main();
