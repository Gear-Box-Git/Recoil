// Tiny WebSocket client for the tests (Node 18 has no global one).
import { connect } from 'node:net';
import { randomBytes } from 'node:crypto';

export function maskedFrame(opcode, data = '', { fin = true, lengthBytes } = {}) {
  const payload = Buffer.from(data);
  const n = payload.length;
  const size = lengthBytes ?? (n < 126 ? 0 : n < 65536 ? 2 : 8);
  const head = Buffer.alloc(2 + size);
  head[0] = (fin ? 0x80 : 0) | opcode;
  head[1] = 0x80 | (size === 0 ? n : size === 2 ? 126 : 127);
  if (size === 2) head.writeUInt16BE(n, 2);
  if (size === 8) head.writeBigUInt64BE(BigInt(n), 2);
  const mask = randomBytes(4);
  return Buffer.concat([head, mask, payload.map((byte, i) => byte ^ mask[i & 3])]);
}

/** Splits complete unmasked server frames off the front of buf. */
export function readFrames(buf) {
  const frames = [];
  for (;;) {
    if (buf.length < 2) break;
    let n = buf[1] & 0x7f, at = 2;
    if (n === 126) { if (buf.length < 4) break; n = buf.readUInt16BE(2); at = 4; }
    else if (n === 127) { if (buf.length < 10) break; n = Number(buf.readBigUInt64BE(2)); at = 10; }
    if (buf.length < at + n) break;
    frames.push({ opcode: buf[0] & 0x0f, payload: buf.subarray(at, at + n) });
    buf = buf.subarray(at + n);
  }
  return { frames, rest: buf };
}

export class TestClient {
  frames = [];
  closed = false;
  #waiters = new Set();

  static open(port, { path = '/ws', extra = Buffer.alloc(0) } = {}) {
    const client = new TestClient();
    return new Promise((resolve, reject) => {
      const socket = client.socket = connect(port, '127.0.0.1');
      let buf = Buffer.alloc(0), upgraded = false;
      socket.on('error', reject);
      socket.on('close', () => { client.closed = true; client.#check(); });
      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        if (!upgraded) {
          const end = buf.indexOf('\r\n\r\n');
          if (end < 0) return;
          client.response = buf.subarray(0, end).toString();
          buf = buf.subarray(end + 4);
          upgraded = true;
          if (!client.response.startsWith('HTTP/1.1 101')) return reject(new Error(client.response));
          resolve(client);
        }
        const { frames, rest } = readFrames(buf);
        buf = rest;
        for (const frame of frames) {
          if (frame.opcode === 9) socket.write(maskedFrame(10, frame.payload));
          if (frame.opcode === 1) frame.msg = JSON.parse(frame.payload);
          client.frames.push(frame);
        }
        client.#check();
      });
      socket.write(Buffer.concat([Buffer.from(`GET ${path} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\n`
        + 'Connection: keep-alive, Upgrade\r\nSec-WebSocket-Version: 13\r\n'
        + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n'), extra]));
    });
  }

  send(msg) { this.socket.write(maskedFrame(1, JSON.stringify(msg))); }

  /** Resolves with the first truthy result of find(client), checked on every arrival. */
  until(find, what = find.toString()) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.#waiters.delete(check); reject(new Error(`timed out: ${what}`)); }, 4000);
      const check = () => {
        const found = find(this);
        if (!found) return;
        clearTimeout(timer);
        this.#waiters.delete(check);
        resolve(found);
      };
      this.#waiters.add(check);
      check();
    });
  }

  /** Next message (sent from now on, or among those already received with from = 0) matching type and test. */
  next(type, test = () => true, from = this.frames.length) {
    return this.until(() => this.frames.slice(from).find((f) => f.msg?.t === type && test(f.msg))?.msg, `message ${type} ${test}`);
  }

  #check() { for (const waiter of [...this.#waiters]) waiter(); }
}
