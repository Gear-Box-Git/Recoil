import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { request } from 'node:http';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MATCH_END_TIME, WINS_NEEDED, ticks } from '../shared/game.js';
import { createTicker, lanUrls, resolveFile, start } from '../server/index.js';
import { TestClient, maskedFrame } from './client.js';

let server;
before(async () => { server = await start({ port: 0 }); });
after(() => server.close());

const get = (path, method = 'GET') => new Promise((resolve, reject) => {
  request({ port: server.port, host: '127.0.0.1', path, method, agent: false }, (res) => {
    let body = '';
    res.on('data', (chunk) => { body += chunk; });
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
  }).on('error', reject).end();
});

const fastForward = (phase) => {
  for (let i = 0; server.room.state.phase !== phase; i++) {
    assert.ok(i < 1000, `never reached ${phase}`);
    server.room.step();
  }
};

test('serves shared/ with the right headers and nothing outside', async () => {
  const js = await get('/shared/game.js?v=1');
  assert.equal(js.status, 200);
  assert.match(js.headers['content-type'], /^text\/javascript/);
  assert.equal(js.headers['cache-control'], 'no-cache');
  assert.equal(js.body, await readFile(new URL('../shared/game.js', import.meta.url), 'utf8'));
  const head = await get('/shared/game.js', 'HEAD');
  assert.equal(head.body, '');
  assert.equal(head.headers['content-length'], js.headers['content-length']);

  for (const path of ['/../package.json', '/shared/../package.json', '/shared/%2e%2e/package.json', '/shared/..%2fpackage.json',
    '/shared/..%5cpackage.json', '/%2e%2e%2f%2e%2e%2fetc/passwd', '/C:/x', '/%00', '/%zz', '/server/index.js', '/shared', '/shared/', '/nope']) {
    const { status } = await get(path);
    assert.ok(status === 404 || status === 400, `${path} gave ${status}`);
  }
  assert.equal((await get('/', 'POST')).status, 405);
  assert.match(resolveFile('/'), /public[\\/]index\.html$/);
});

test('refuses bad upgrades', async () => {
  await assert.rejects(TestClient.open(server.port, { path: '/other' }), /404/);
  const { status } = await get('/ws');
  assert.equal(status, 404);
});

test('two players over real sockets: ready, fight, win, rematch, leave', async () => {
  const early = maskedFrame(1, JSON.stringify({ t: 'ping', c: 7 }));      // sent along with the handshake
  const a = await TestClient.open(server.port, { extra: early });
  assert.match(a.response, /Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=/);
  assert.equal((await a.next('welcome', undefined, 0)).id, 0);
  await a.next('pong', (m) => m.c === 7, 0);
  const b = await TestClient.open(server.port);
  assert.equal((await b.next('welcome', undefined, 0)).id, 1);

  a.send({ t: 'ready' });
  await b.next('lobby', (m) => m.ready[0], 0);
  b.send({ t: 'ready' });
  await a.next('snap', (m) => m.s.phase === 'countdown');
  fastForward('playing');
  await b.next('snap', (m) => m.s.phase === 'playing');

  const { players, scores } = server.room.state;
  scores[1] = WINS_NEEDED - 2;
  for (const seq of [1, 2]) {
    Object.assign(players[0], { x: players[1].x - 150, y: players[1].y - 10 });
    const dead = a.next('snap', (m) => m.e.some((e) => e.type === 'death' && e.player === 0));
    b.send({ t: 'fire', seq, tick: server.room.state.tick, angle: Math.PI });
    const { s } = await dead;
    assert.equal(s.players[1].lastSeq, seq);
    assert.equal(s.scores[1], WINS_NEEDED - 2 + seq);
    if (seq === 1) fastForward('playing');
  }
  const over = b.next('snap', (m) => m.e.some((e) => e.type === 'matchOver' && e.winner === 1));
  for (let i = 0; i < ticks(MATCH_END_TIME) - 20; i++) server.room.step();
  await over;

  a.send({ t: 'rematch' });
  await b.next('lobby', (m) => m.rematch[0]);
  b.send({ t: 'rematch' });
  assert.deepEqual((await a.next('snap', (m) => m.s.phase === 'countdown')).s.scores, [0, 0]);

  const watcher = await TestClient.open(server.port);
  assert.equal((await watcher.next('welcome', undefined, 0)).id, -1);
  const promoted = watcher.next('welcome');
  a.socket.destroy();
  assert.equal((await promoted).id, 0);
  await b.next('snap', (m) => m.s.phase === 'warmup' && !m.s.players[0].active);

  b.socket.write(maskedFrame(8, Buffer.from([0x03, 0xe8])));
  await b.until((c) => c.closed && c.frames.some((f) => f.opcode === 8));
  await watcher.next('lobby', (m) => !m.connected[1], 0);
  watcher.socket.destroy();
});

test('garbage from one client does not disturb the server', async () => {
  const c = await TestClient.open(server.port);
  for (const text of ['{', 'null', '[1]', '{"t":"fire","seq":"x"}', '\0']) c.socket.write(maskedFrame(1, text));
  c.send({ t: 'ping', c: 1 });
  await c.next('pong', undefined, 0);
  c.socket.write(maskedFrame(1, 'x'.repeat(20000)));
  await c.until(() => c.closed);
});

test('the loop keeps 120 Hz through jitter and drops long stalls', () => {
  let n = 0;
  const advance = createTicker(() => n++, 0);
  let now = 0;
  for (let i = 0; now < 10000; i++) { now += [1, 16, 4, 33, 0, 120][i % 6]; advance(now); }
  assert.ok(Math.abs(n - now * 0.12) <= 1, `${n} ticks in ${now} ms`);
  n = 0;
  advance(now + 60000);
  assert.ok(n <= 1);
  advance(now + 60100);
  assert.ok(n >= 11 && n <= 13);
});

test('real LAN addresses come first, virtual adapters last', () => {
  const v4 = (address, internal = false) => [{ address, internal, family: 'IPv4' }];
  const urls = lanUrls(3000, {
    lo: v4('127.0.0.1', true),
    'vEthernet (WSL)': v4('172.20.0.1'),
    docker0: v4('172.17.0.1'),
    eth1: v4('10.0.0.4'),
    'Wi-Fi': [{ address: 'fe80::1', internal: false, family: 'IPv6' }, ...v4('192.168.1.5')],
  });
  assert.deepEqual(urls.slice(0, 2), ['http://192.168.1.5:3000', 'http://10.0.0.4:3000']);
  assert.equal(urls.length, 4);
});

test('the command prints a banner, and explains a port that is in use', async () => {
  const script = fileURLToPath(new URL('../server/index.js', import.meta.url));
  const launch = (port) => {
    const child = spawn(process.execPath, [script, String(port)]);
    child.output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => { child.output += d; });
    return child;
  };
  const busy = launch(server.port);
  const code = await new Promise((resolve) => busy.on('close', resolve));
  assert.equal(code, 1);
  assert.match(busy.output, /already in use/);

  const ok = launch(0);
  await new Promise((resolve) => ok.stdout.once('data', resolve));
  assert.match(ok.output, /http:\/\/localhost:\d+/);
  ok.kill();
});
