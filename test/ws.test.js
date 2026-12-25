import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Connection, FrameParser, acceptKey, encodeFrame } from '../server/ws.js';
import { maskedFrame, readFrames } from './client.js';

class FakeSocket extends EventEmitter {
  written = Buffer.alloc(0);
  writable = true;
  writableLength = 0;
  setNoDelay() {}
  setTimeout() {}
  write(data) { this.written = Buffer.concat([this.written, data]); }
  end(data) { this.write(data); this.writable = false; }
  destroy() { this.destroyed = true; this.writable = false; }
  get frames() { return readFrames(this.written).frames; }
}

function open(heartbeatMs) {
  const socket = new FakeSocket();
  const connection = new Connection(socket, heartbeatMs);
  const messages = [];
  const closes = [];
  connection.onmessage = (text) => messages.push(text);
  connection.onclose = () => closes.push(1);
  return { socket, connection, messages, closes };
}

const closeCode = (socket) => {
  const frame = socket.frames.find((f) => f.opcode === 8);
  return frame && frame.payload.readUInt16BE(0);
};

test('accept key matches the RFC example', () => {
  assert.equal(acceptKey('dGhlIHNhbXBsZSBub25jZQ=='), 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
});

test('all payload length encodings survive any split', () => {
  const texts = ['', 'hi', 'x'.repeat(125), 'y'.repeat(126), 'é'.repeat(3000), 'z'.repeat(16384)];
  const bytes = Buffer.concat([...texts.map((t) => maskedFrame(1, t)), maskedFrame(1, 'long form', { lengthBytes: 8 })]);
  for (const size of [1, 2, 3, 7, 1000, bytes.length]) {
    const got = [];
    const parser = new FrameParser((opcode, payload) => got.push(payload.toString()));
    for (let i = 0; i < bytes.length; i += size) parser.push(bytes.subarray(i, i + size));
    assert.deepEqual(got, [...texts, 'long form'], `chunks of ${size}`);
  }
});

test('server frames use the right length encoding', () => {
  for (const [n, header] of [[0, 2], [125, 2], [126, 4], [65535, 4], [65536, 10]]) {
    const frame = encodeFrame(1, Buffer.alloc(n));
    assert.equal(frame.length, header + n);
    assert.equal(readFrames(frame).frames[0].payload.length, n);
  }
});

test('fragments are joined, with control frames in between', () => {
  const { socket, connection, messages } = open();
  const euro = Buffer.from('€');
  connection.receive(Buffer.concat([
    maskedFrame(1, euro.subarray(0, 1), { fin: false }), maskedFrame(9, 'ping!'),
    maskedFrame(0, euro.subarray(1), { fin: false }), maskedFrame(0, ''), maskedFrame(1, 'next'),
  ]));
  assert.deepEqual(messages, ['€', 'next']);
  assert.deepEqual(socket.frames.map((f) => [f.opcode, f.payload.toString()]), [[10, 'ping!']]);
  connection.terminate();
});

test('close is echoed and reported once', () => {
  const { socket, connection, messages, closes } = open();
  connection.receive(Buffer.concat([maskedFrame(8, Buffer.from([0x03, 0xe9])), maskedFrame(1, 'too late')]));
  socket.emit('close');
  assert.equal(closeCode(socket), 1001);
  assert.equal(closes.length, 1);
  assert.equal(messages.length, 0);
  connection.send('ignored');
});

test('protocol violations close the connection', () => {
  const unmasked = encodeFrame(1, Buffer.from('hi'));
  const reserved = maskedFrame(1, 'hi');
  reserved[0] |= 0x40;
  const cases = {
    unmasked: [unmasked, 1002],
    'reserved bits': [reserved, 1002],
    'unknown opcode': [maskedFrame(3, ''), 1002],
    'long ping': [maskedFrame(9, 'x'.repeat(126)), 1002],
    'fragmented ping': [maskedFrame(9, 'x', { fin: false }), 1002],
    'stray continuation': [maskedFrame(0, 'x'), 1002],
    'interrupted fragments': [Buffer.concat([maskedFrame(1, 'x', { fin: false }), maskedFrame(1, 'y')]), 1002],
    'one byte close': [maskedFrame(8, 'x'), 1002],
    binary: [maskedFrame(2, 'x'), 1003],
    'bad utf-8': [maskedFrame(1, Buffer.from([0xff, 0xfe])), 1007],
    'too big': [maskedFrame(1, 'x'.repeat(16385)).subarray(0, 8), 1009],
    'huge 64-bit length': [Buffer.from([0x81, 0xff, ...Array(8).fill(0xff)]), 1009],
    'too big in fragments': [Buffer.concat([maskedFrame(1, 'x'.repeat(16000), { fin: false }), maskedFrame(0, 'x'.repeat(400))]), 1009],
  };
  for (const [name, [bytes, code]] of Object.entries(cases)) {
    const { socket, connection, messages, closes } = open();
    connection.receive(bytes);
    assert.equal(closeCode(socket), code, name);
    assert.equal(closes.length, 1, name);
    assert.equal(messages.length, 0, name);
  }
});

test('a backed-up client skips droppable messages only', () => {
  const { socket, connection } = open();
  socket.writableLength = 100_000;
  connection.send('snapshot', true);
  connection.send('lobby');
  assert.deepEqual(socket.frames.map((f) => f.payload.toString()), ['lobby']);
  connection.terminate();
});

test('a silent peer is dropped, a talking one is kept', async () => {
  const silent = open(20), alive = open(20);
  const talk = setInterval(() => alive.connection.receive(maskedFrame(10, '')), 10);
  await sleep(250);
  clearInterval(talk);
  assert.ok(silent.socket.destroyed);
  assert.equal(silent.closes.length, 1);
  assert.equal(alive.closes.length, 0);
  assert.ok(alive.socket.frames.some((f) => f.opcode === 9));
  alive.connection.terminate();
});

test('socket errors close quietly', () => {
  const { socket, closes } = open();
  socket.emit('error', new Error('ECONNRESET'));
  socket.emit('close');
  assert.equal(closes.length, 1);
});
