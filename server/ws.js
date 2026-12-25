// Minimal server side of RFC 6455 (WebSocket): text messages only, no extensions.
import { createHash } from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE = 16 * 1024;
const BACKED_UP = 16 * 1024;            // unsent bytes above which droppable messages are skipped
const HOPELESS = 1024 * 1024;           // unsent bytes above which the peer is dropped
const HEARTBEAT_MS = 1000;
const MAX_MISSED_BEATS = 4;

const OP = { CONT: 0, TEXT: 1, BINARY: 2, CLOSE: 8, PING: 9, PONG: 10 };

export function acceptKey(key) {
  return createHash('sha1').update(key + GUID).digest('base64');
}

export function encodeFrame(opcode, payload) {
  const n = payload.length;
  let head;
  if (n < 126) {
    head = Buffer.from([0x80 | opcode, n]);
  } else if (n < 65536) {
    head = Buffer.alloc(4);
    head[1] = 126;
    head.writeUInt16BE(n, 2);
  } else {
    head = Buffer.alloc(10);
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(n), 2);
  }
  head[0] = 0x80 | opcode;
  return Buffer.concat([head, payload]);
}

class ProtocolError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/** Turns client bytes, in chunks of any size, into onFrame(opcode, payload) calls with whole messages. */
export class FrameParser {
  #buffer = Buffer.alloc(0);
  #parts = null;                        // payloads of an unfinished fragmented message
  #partsLength = 0;
  #opcode = 0;

  constructor(onFrame) { this.onFrame = onFrame; }

  push(chunk) {
    this.#buffer = this.#buffer.length ? Buffer.concat([this.#buffer, chunk]) : chunk;
    while (this.#readFrame());
  }

  #readFrame() {
    const buf = this.#buffer;
    if (buf.length < 2) return false;
    const fin = (buf[0] & 0x80) !== 0;
    const opcode = buf[0] & 0x0f;
    const control = opcode >= 8;
    let length = buf[1] & 0x7f;
    let offset = 2;

    if (buf[0] & 0x70) throw new ProtocolError(1002, 'reserved bits set');
    if (!Object.values(OP).includes(opcode)) throw new ProtocolError(1002, 'unknown opcode');
    if (!(buf[1] & 0x80)) throw new ProtocolError(1002, 'client frames must be masked');
    if (control && (!fin || length > 125)) throw new ProtocolError(1002, 'bad control frame');
    if (!control && (opcode === OP.CONT) !== (this.#parts !== null)) {
      throw new ProtocolError(1002, 'bad fragmentation');
    }

    if (length === 126) {
      if (buf.length < 4) return false;
      length = buf.readUInt16BE(2);
      offset = 4;
    } else if (length === 127) {
      if (buf.length < 10) return false;
      length = Number(buf.readBigUInt64BE(2));
      offset = 10;
    }
    if (!control && this.#partsLength + length > MAX_MESSAGE) throw new ProtocolError(1009, 'message too big');

    const end = offset + 4 + length;
    if (buf.length < end) return false;
    const mask = buf.subarray(offset, offset + 4);
    const payload = Buffer.from(buf.subarray(offset + 4, end));
    for (let i = 0; i < length; i++) payload[i] ^= mask[i & 3];
    this.#buffer = buf.subarray(end);

    if (control) {
      this.onFrame(opcode, payload);
      return true;
    }
    if (opcode !== OP.CONT) {
      this.#opcode = opcode;
      this.#parts = [];
    }
    this.#parts.push(payload);
    this.#partsLength += length;
    if (fin) {
      const message = Buffer.concat(this.#parts);
      this.#parts = null;
      this.#partsLength = 0;
      this.onFrame(this.#opcode, message);
    }
    return true;
  }
}

export class Connection {
  onmessage = () => {};
  onclose = () => {};
  #open = true;
  #missed = 0;

  constructor(socket, heartbeatMs = HEARTBEAT_MS) {
    this.socket = socket;
    this.parser = new FrameParser((opcode, payload) => this.#frame(opcode, payload));
    socket.setNoDelay(true);
    socket.setTimeout(0);
    socket.on('data', (chunk) => this.receive(chunk));
    socket.on('error', () => this.terminate());
    socket.on('end', () => this.terminate());
    socket.on('close', () => this.#closed());
    this.heartbeat = setInterval(() => {
      if (++this.#missed > MAX_MISSED_BEATS) this.terminate();
      else this.#write(OP.PING, Buffer.alloc(0));
    }, heartbeatMs);
  }

  receive(chunk) {
    if (!this.#open) return;
    this.#missed = 0;
    try {
      this.parser.push(chunk);
    } catch (err) {
      if (!(err instanceof ProtocolError)) throw err;
      this.close(err.code, err.message);
    }
  }

  /** Droppable messages are skipped while the peer is too slow to keep up. */
  send(text, droppable = false) {
    if (droppable && this.socket.writableLength > BACKED_UP) return;
    this.#write(OP.TEXT, Buffer.from(text));
  }

  close(code = 1000, reason = '') {
    if (!this.#open) return;
    const payload = Buffer.alloc(2 + Buffer.byteLength(reason));
    payload.writeUInt16BE(code);
    payload.write(reason, 2);
    this.#finish(payload);
  }

  terminate() {
    this.socket.destroy();
    this.#closed();
  }

  #frame(opcode, payload) {
    if (!this.#open) return;
    if (opcode === OP.TEXT) {
      let text;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(payload);
      } catch {
        throw new ProtocolError(1007, 'invalid UTF-8');
      }
      this.onmessage(text);
    } else if (opcode === OP.BINARY) {
      throw new ProtocolError(1003, 'text only');
    } else if (opcode === OP.PING) {
      this.#write(OP.PONG, payload);
    } else if (opcode === OP.CLOSE) {
      if (payload.length === 1) throw new ProtocolError(1002, 'bad close frame');
      this.#finish(payload.subarray(0, 2));
    }
  }

  #write(opcode, payload) {
    if (!this.#open || !this.socket.writable) return;
    this.socket.write(encodeFrame(opcode, payload));
    if (this.socket.writableLength > HOPELESS) this.terminate();
  }

  #finish(closePayload) {
    if (this.socket.writable) this.socket.end(encodeFrame(OP.CLOSE, closePayload));
    setTimeout(() => this.socket.destroy(), 1000).unref();
    this.#closed();
  }

  #closed() {
    if (!this.#open) return;
    this.#open = false;
    clearInterval(this.heartbeat);
    this.onclose();
  }
}

/** Answers an HTTP 'upgrade' request. Returns a Connection, or null if the request was refused. */
export function acceptUpgrade(req, socket) {
  const { upgrade = '', connection = '' } = req.headers;
  const key = req.headers['sec-websocket-key'] ?? '';
  const valid = req.method === 'GET' && upgrade.toLowerCase() === 'websocket'
    && /\bupgrade\b/i.test(connection) && /^[A-Za-z0-9+/]{22}==$/.test(key);
  if (!valid) return refuseUpgrade(socket, '400 Bad Request');
  if (req.headers['sec-websocket-version'] !== '13') {
    return refuseUpgrade(socket, '426 Upgrade Required', 'Sec-WebSocket-Version: 13\r\n');
  }
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
    + `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`);
  return new Connection(socket);
}

export function refuseUpgrade(socket, status, headers = '') {
  socket.on('error', () => socket.destroy());
  socket.end(`HTTP/1.1 ${status}\r\n${headers}Connection: close\r\nContent-Length: 0\r\n\r\n`, () => socket.destroy());
  return null;
}
