import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TICK_RATE, WINS_NEEDED, ticks } from '../shared/game.js';
import { Room } from '../server/room.js';

class FakeClient {
  got = [];
  send(text, droppable) { this.got.push({ ...JSON.parse(text), droppable }); }
  last(type) { return this.got.filter((m) => m.t === type).at(-1); }
}

function setup(clients = 2, { ready = true } = {}) {
  const room = new Room(() => ['http://192.168.1.5:3000']);
  const all = Array.from({ length: clients }, () => new FakeClient());
  const tell = (i, msg) => room.message(all[i], typeof msg === 'string' ? msg : JSON.stringify(msg));
  all.forEach((client) => room.join(client));
  if (ready) { tell(0, { t: 'ready' }); tell(1, { t: 'ready' }); }
  const stepTo = (phase) => {
    for (let i = 0; room.state.phase !== phase; i++) { assert.ok(i < 1000, `never reached ${phase}`); room.step(); }
  };
  return { room, all, tell, stepTo };
}

/** Puts player 1 in front of player 0 and lets player 0 shoot them. */
function winRound({ room, tell, stepTo }, seq) {
  stepTo('playing');
  Object.assign(room.state.players[1], { x: room.state.players[0].x + 150, y: room.state.players[0].y - 10 });
  tell(0, { t: 'fire', seq, tick: 0, angle: 0 });
  stepTo('roundEnd');
}

test('slots, lobby and spectators', () => {
  const { room, all, tell } = setup(3, { ready: false });
  assert.deepEqual(all.map((c) => c.got[0].id), [0, 1, -1]);
  assert.deepEqual(all[0].got[0].urls, ['http://192.168.1.5:3000']);
  assert.equal(all[0].got[1].t, 'lobby');
  assert.deepEqual(all[2].last('lobby').connected, [true, true]);

  tell(0, { t: 'ready' });
  assert.deepEqual(all[1].last('lobby').ready, [true, false]);
  assert.deepEqual(room.state.players.map((p) => p.active), [true, false]);
  assert.equal(room.state.phase, 'warmup');
  tell(1, { t: 'ready' });
  assert.equal(room.state.phase, 'countdown');
  tell(2, { t: 'ready' });
  assert.equal(all[2].last('welcome').id, -1, 'no free seat to take');
});

test('leaving frees the slot, promotes a spectator and returns the other to warmup', () => {
  const { room, all, tell, stepTo } = setup(3);
  stepTo('playing');
  tell(0, { t: 'fire', seq: 1, tick: 0, angle: 0 });
  tell(0, { t: 'fire', seq: 2, tick: 1e9, angle: 0 });
  room.step();
  assert.equal(room.state.players[0].lastSeq, 1);
  room.leave(all[0]);
  assert.equal(room.state.phase, 'warmup');
  assert.deepEqual(room.state.players.map((p) => [p.active, p.lastSeq]), [[false, 0], [true, 0]]);
  assert.equal(all[2].last('welcome').id, 0);
  assert.deepEqual(all[1].last('lobby'), { t: 'lobby', connected: [true, true], ready: [false, true], rematch: [false, false], droppable: false });
  for (let i = 0; i < TICK_RATE; i++) room.step();
  assert.equal(room.state.players[0].lastSeq, 0, 'the old player\'s queued shots are gone');
  tell(2, { t: 'ready' });
  assert.equal(room.state.phase, 'countdown');

  room.leave(all[1]);
  room.leave(all[2]);
  const late = new FakeClient();
  room.join(late);
  assert.equal(late.got[0].id, 0);
});

test('a whole match, then a rematch only when both agree', () => {
  const game = setup();
  const { room, all, tell, stepTo } = game;
  tell(0, { t: 'rematch' });
  assert.equal(all[0].last('lobby').rematch[0], false);
  for (let i = 1; i <= WINS_NEEDED; i++) {
    winRound(game, i);
    assert.deepEqual(room.state.scores, [i, 0]);
  }
  stepTo('matchOver');
  tell(1, { t: 'rematch' });
  assert.deepEqual(all[0].last('lobby').rematch, [false, true]);
  assert.equal(room.state.phase, 'matchOver');
  tell(0, { t: 'rematch' });
  assert.equal(room.state.phase, 'countdown');
  assert.deepEqual(room.state.scores, [0, 0]);
  assert.deepEqual(all[0].last('lobby').rematch, [false, false]);
});

test('shots fire on their tick, late ones at once, always in order', () => {
  const { room, tell, stepTo } = setup();
  stepTo('playing');
  const me = room.state.players[0];
  const start = room.state.tick;
  tell(0, { t: 'fire', seq: 1, tick: start + 5, angle: 0 });
  tell(0, { t: 'fire', seq: 2, tick: start - 50, angle: 0 });
  tell(0, { t: 'fire', seq: 2, tick: start, angle: 0 });
  for (let i = 0; i < 4; i++) { room.step(); assert.equal(me.lastSeq, 0); }
  room.step();
  assert.equal(room.state.tick, start + 5);
  assert.equal(me.lastSeq, 2);
  assert.equal(me.ammo, 2, 'the cooldown swallowed the second shot');

  tell(0, { t: 'fire', seq: 3, tick: 1e12, angle: 0 });
  for (let i = 0; i < TICK_RATE / 2; i++) room.step();
  assert.equal(me.lastSeq, 3, 'clamped to half a second ahead');
});

test('the pending queue is bounded', () => {
  const { room, tell } = setup();
  for (let seq = 1; seq <= 5000; seq++) tell(0, { t: 'fire', seq, tick: 1e9, angle: 0 });
  assert.ok(room.slots[0].shots.length <= 16);
});

test('garbage messages are ignored', () => {
  const { room, all, tell, stepTo } = setup();
  stepTo('playing');
  const bad = ['', '{', 'null', '1', '"x"', '[]', '{}', '{"t":"fire"}', '{"t":"aim","a":null}', '{"t":"aim","a":1e999}',
    '{"t":"fire","seq":1.5,"tick":1,"angle":0}', '{"t":"fire","seq":1,"tick":"1","angle":0}',
    '{"t":"fire","seq":1,"tick":1,"angle":1e999}', '{"t":"fire","seq":-1,"tick":1,"angle":0}',
    '{"t":"fire","seq":0,"tick":1,"angle":0}', '{"t":"__proto__"}', '{"t":"ping","c":{"a":1}}'];
  const before = structuredClone(room.state);
  const count = all[0].got.length;
  for (const text of bad) tell(0, text);
  assert.deepEqual(room.state, before);
  assert.equal(all[0].got.length, count);
  room.step();
  assert.equal(room.state.players[0].lastSeq, 0);
  tell(0, { t: 'aim', a: 1.25 });
  assert.equal(room.state.players[0].aim, 1.25);
  tell(0, { t: 'ping', c: 42.5 });
  assert.equal(all[0].last('pong').c, 42.5);
});

test('snapshots at 60 Hz carry every event', () => {
  const { room, all } = setup();
  for (let i = 0; i < ticks(3); i++) room.step();
  const snaps = all[1].got.filter((m) => m.t === 'snap');
  assert.equal(snaps.length, ticks(3) / 2);
  assert.ok(snaps.every((m) => m.droppable));
  assert.deepEqual(snaps.flatMap((m) => m.e).map((e) => e.n ?? e.type), [3, 2, 1, 'roundStart']);
});

test('pressing Play takes the seat of a tab idling on the start screen', () => {
  const { room, all, tell } = setup(3, { ready: false });
  tell(0, { t: 'ready' });
  tell(2, { t: 'ready' });
  assert.equal(all[2].last('welcome').id, 1);
  assert.equal(all[1].last('welcome').id, -1);
  assert.equal(room.state.phase, 'countdown');
});

test('a freed seat goes first to a spectator who pressed Play', () => {
  const { room, all, tell } = setup(4);
  tell(3, { t: 'ready' });
  room.leave(all[0]);
  assert.equal(all[3].last('welcome').id, 0);
  assert.equal(all[2].last('welcome').id, -1);
});
