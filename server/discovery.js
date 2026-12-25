// Finds a running game on the local network: the joiner broadcasts a question, hosts answer.
import { createSocket } from 'node:dgram';
import { networkInterfaces } from 'node:os';

export const DISCOVERY_PORT = 47820;
const QUESTION = 'recoil:find:1';
const ANSWER = /^recoil:here:1:(\d{1,5})$/;

/** Answers searches with this game's port. Never keeps the process alive or breaks the game. */
export function announce(gamePort, port = DISCOVERY_PORT) {
  const socket = createSocket('udp4');
  socket.on('error', () => socket.close());          // e.g. another game on this computer already answers
  socket.on('message', (msg, from) => {
    if (msg.toString() === QUESTION) socket.send(`recoil:here:1:${gamePort}`, from.port, from.address, () => {});
  });
  socket.bind(port);
  socket.unref();
  return socket;
}

/** Resolves to { address, port, local } of the first game that answers, or null. */
export function findGame({ timeout = 1200, port = DISCOVERY_PORT } = {}) {
  return new Promise((resolve) => {
    const own = Object.values(networkInterfaces()).flat().filter((a) => a.family === 'IPv4' || a.family === 4);
    // Windows sends 255.255.255.255 out of one adapter only, so also ask every subnet by name.
    const targets = new Set(['255.255.255.255', ...own.map(broadcastAddress)]);
    const socket = createSocket('udp4');
    const timers = [];
    const finish = (found) => {
      timers.forEach(clearTimeout);
      try { socket.close(); } catch { /* already closed */ }
      resolve(found);
    };
    socket.on('error', () => finish(null));
    socket.on('message', (msg, from) => {
      const gamePort = Number(ANSWER.exec(msg.toString())?.[1]);
      if (gamePort > 0 && gamePort < 65536) {
        finish({ address: from.address, port: gamePort, local: own.some((a) => a.address === from.address) });
      }
    });
    socket.bind(0, () => {
      socket.setBroadcast(true);
      const ask = () => { for (const to of targets) socket.send(QUESTION, port, to, () => {}); };
      ask();
      timers.push(setTimeout(ask, timeout / 4), setTimeout(ask, timeout / 2), setTimeout(finish, timeout, null));
    });
  });
}

export function broadcastAddress({ address, netmask }) {
  const mask = netmask.split('.').map(Number);
  return address.split('.').map((n, i) => (Number(n) | (~mask[i] & 255))).join('.');
}
