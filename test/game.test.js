import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as G from '../shared/game.js';

const R = G.PLAYER_RADIUS;
const UP = -Math.PI / 2, DOWN = Math.PI / 2;
const COOLDOWN = G.ticks(G.FIRE_COOLDOWN);

function playing({ roundTick = 0 } = {}) {
  const s = G.createState();
  for (const p of s.players) p.active = true;
  G.startMatch(s);
  while (s.phase !== 'playing') G.step(s);
  s.roundTick = roundTick;
  return s;
}

function solo(x, y) {
  const s = G.createState();
  s.players[0].active = true;
  Object.assign(s.players[0], { x, y, touching: false, air: 100 });
  return s;
}

const run = (s, n, events = []) => { while (n-- > 0) G.step(s, [], events); return events; };

function killPlayer(s, victim) {
  const foe = s.players[victim];
  const angle = 0;
  s.bullets.push({ id: 1000 + victim, owner: 1 - victim, x: foe.x - 30, y: foe.y, dx: Math.cos(angle), dy: Math.sin(angle) });
}

function seeded(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Distance from a point to a box, 0 when inside. */
const boxDistance = (x, y, b) => Math.hypot(
  Math.max(b.x - x, 0, x - b.x - b.w), Math.max(b.y - y, 0, y - b.y - b.h));

test('recoil pushes opposite to the shot', () => {
  for (let a = -3; a <= 3; a += 0.5) {
    const s = solo(600, 300);
    G.step(s, [{ player: 0, seq: 1, angle: a }]);
    const { vx, vy, lastSeq } = s.players[0];
    assert.ok(Math.abs(vx + Math.cos(a) * G.RECOIL) < 1e-6);
    assert.ok(Math.abs(vy - G.GRAVITY * G.DT + Math.sin(a) * G.RECOIL) < 1e-6);
    assert.equal(lastSeq, 1);
  }
});

test('three shots in the air, then none until contact, and landing reloads', () => {
  const s = solo(600, 300);
  const events = [];
  let seq = 0, landedAt = -1;
  for (let i = 0; i < 1200 && landedAt < 0; i++) {
    const before = events.length;
    G.step(s, [{ player: 0, seq: ++seq, angle: i % 2 ? 0 : Math.PI }], events);
    if (events.slice(before).some((e) => e.type === 'land')) landedAt = i;
  }
  assert.ok(landedAt > 0, 'landed');
  assert.equal(events.filter((e) => e.type === 'shot').length, 3);
  assert.equal(s.players[0].ammo, G.MAX_AMMO);
  assert.ok(events.find((e) => e.type === 'land').reloaded);
});

test('shots respect the cooldown', () => {
  const s = solo(600, 300);
  const events = [];
  for (let i = 0; i < 2 * COOLDOWN; i++) G.step(s, [{ player: 0, seq: i + 1, angle: 0 }], events);
  const [first, second] = events.filter((e) => e.type === 'shot').map((e) => e.tick);
  // The sim forgives up to 4 ticks for shots that crossed the network late.
  assert.ok(second - first >= COOLDOWN - 4 && second - first <= COOLDOWN, `${second - first} ticks apart`);
});

test('bracing against a surface cannot fire endlessly', () => {
  const places = { floor: [600, 882], platform: [395, 450], ceiling: [600, 18], wall: [18, 450], corner: [18, 882] };
  for (const [name, [x, y]] of Object.entries(places)) {
    for (let step = 0; step < 24; step++) {
      const s = solo(x, y);
      const angle = step * Math.PI / 12;
      let seq = 0, last = -Infinity, streak = 0, longest = 0;
      for (let t = 0; t < G.ticks(10); t++) {
        const shots = G.canShoot(s, s.players[0]) ? [{ player: 0, seq: ++seq, angle }] : [];
        if (shots.length) {
          streak = t - last <= COOLDOWN + 2 ? streak + 1 : 1;
          longest = Math.max(longest, streak);
          last = t;
        }
        G.step(s, shots);
      }
      assert.ok(longest <= 3 * G.MAX_AMMO,
        `${name}, holding fire at ${step * 15} degrees: ${longest} shots in a row without running dry`);
    }
  }
});

test('own bullets never hit', () => {
  const s = playing();
  Object.assign(s.players[1], { x: 1500, y: 100 });
  const p = s.players[0];
  for (let i = 0; i < 50; i++) {
    s.bullets = [{ id: 1, owner: 0, x: p.x - 30, y: p.y, dx: 1, dy: 0 }];
    run(s, 4);
    assert.ok(p.alive);
  }
  assert.equal(s.phase, 'playing');
});

test('one hit ends the round and the next starts in under a second', () => {
  const s = playing();
  killPlayer(s, 1);
  const events = run(s, 5);
  assert.deepEqual(s.scores, [1, 0]);
  assert.equal(s.phase, 'roundEnd');
  assert.equal(events.filter((e) => e.type === 'death').length, 1);
  assert.equal(events.find((e) => e.type === 'roundEnd').winner, 0);
  let n = 0;
  while (s.phase !== 'playing') { G.step(s); n++; assert.ok(n < 1000); }
  assert.ok((n + 5) * G.DT < 1);
  assert.equal(s.round, 2);
  assert.ok(s.players.every((p) => p.alive && p.ammo === G.MAX_AMMO));
  assert.equal(s.bullets.length, 0);
});

test('first to five wins the match', () => {
  const s = playing();
  const events = [];
  for (let i = 1; i <= G.WINS_NEEDED; i++) {
    killPlayer(s, 0);
    run(s, 3, events);
    assert.deepEqual(s.scores, [0, i]);
    run(s, G.ticks(2), events);
    assert.equal(s.phase, i < G.WINS_NEEDED ? 'playing' : 'matchOver');
  }
  assert.equal(events.filter((e) => e.type === 'matchOver').length, 1);
  assert.equal(events.find((e) => e.type === 'matchOver').winner, 1);
  G.startMatch(s);
  assert.deepEqual(s.scores, [0, 0]);
  assert.equal(s.phase, 'countdown');
});

test('simultaneous deaths are a draw', () => {
  const s = playing();
  killPlayer(s, 0);
  killPlayer(s, 1);
  const events = run(s, 3);
  assert.equal(events.filter((e) => e.type === 'death').length, 2);
  assert.equal(s.winner, -1);
  assert.deepEqual(s.scores, [0, 0]);
  run(s, G.ticks(1));
  assert.equal(s.phase, 'playing');
});

test('clients predicting never decide deaths', () => {
  const s = playing();
  killPlayer(s, 1);
  for (let i = 0; i < 10; i++) G.step(s, [], null, true);
  assert.ok(s.players[1].alive);
  assert.equal(s.phase, 'playing');
});

test('edges are harmless for 20 s, then deadly and closing', () => {
  const s = playing({ roundTick: G.ticks(G.CLOSE_DELAY) - 100 });
  const events = [];
  const hugWall = () => Object.assign(s.players[0], { x: R, y: 700, vx: -50, vy: 0 });
  while (s.roundTick < G.ticks(G.CLOSE_DELAY) - 1) {
    hugWall();
    G.step(s, [], events);
    assert.ok(s.players[0].alive);
    assert.deepEqual(G.edgesAt(s), { l: 0, t: 0, r: G.WIDTH, b: G.HEIGHT, deadly: false });
  }
  hugWall();
  G.step(s, [], events);
  assert.ok(!s.players[0].alive);
  assert.equal(events.find((e) => e.type === 'death').cause, 'edge');
  assert.ok(events.some((e) => e.type === 'closing'));

  const at = (seconds) => G.edgesAt({ phase: 'playing', roundTick: G.ticks(seconds) });
  let before = at(G.CLOSE_DELAY);
  for (let t = G.CLOSE_DELAY + 1; t <= G.CLOSE_DELAY + G.CLOSE_DURATION; t++) {
    const e = at(t);
    assert.ok(e.deadly && e.l > before.l && e.t > before.t && e.r < before.r && e.b < before.b);
    before = e;
  }
  assert.deepEqual(at(500), { ...G.FINAL_EDGES, deadly: true });
});

test('platforms stay inside the final edges with room to stand', () => {
  for (const b of G.PLATFORMS) {
    assert.ok(b.x - R > G.FINAL_EDGES.l && b.x + b.w + R < G.FINAL_EDGES.r);
    assert.ok(b.y - 2 * R > G.FINAL_EDGES.t && b.y + b.h < G.FINAL_EDGES.b);
  }
});

test('players resting on platforms survive the full close', () => {
  const spots = G.PLATFORMS.flatMap((b) => [b.x + 1, b.x + b.w / 2, b.x + b.w - 1].map((x) => ({ x, y: b.y - R })));
  for (let i = 0; i < spots.length; i++) {
    const s = playing({ roundTick: G.ticks(G.CLOSE_DELAY) - 10 });
    Object.assign(s.players[0], spots[i]);
    Object.assign(s.players[1], spots[(i + 3) % spots.length]);
    run(s, G.ticks(G.CLOSE_DURATION + 2));
    assert.equal(s.phase, 'playing', `spot ${i}`);
    assert.deepEqual(s.scores, [0, 0]);
  }
});

test('bullets never pass through platforms', () => {
  const random = seeded(1);
  for (let i = 0; i < 3000; i++) {
    const s = G.createState();
    const x = random() * G.WIDTH, y = random() * G.HEIGHT, a = random() * 2 * Math.PI;
    if (G.PLATFORMS.some((b) => boxDistance(x, y, b) < R)) continue;
    s.bullets.push({ id: 1, owner: 0, x, y, dx: Math.cos(a), dy: Math.sin(a) });
    let from = { x, y };
    for (let t = 0; s.bullets.length; t++) {
      assert.ok(t < 200, 'bullet left the arena');
      G.step(s);
      const to = s.bullets[0];
      if (!to) break;
      for (let k = 0; k <= 16; k++) {
        const px = from.x + (to.x - from.x) * k / 16, py = from.y + (to.y - from.y) * k / 16;
        assert.ok(G.PLATFORMS.every((b) => boxDistance(px, py, b) > 0));
      }
      from = { x: to.x, y: to.y };
    }
  }
});

test('bullets never pass through players', () => {
  const random = seeded(2);
  let tried = 0;
  while (tried < 1500) {
    const from = { x: 20 + random() * 1560, y: 20 + random() * 860 };
    const foe = { x: 20 + random() * 1560, y: 20 + random() * 860 };
    const d = Math.hypot(foe.x - from.x, foe.y - from.y);
    if (d < 2 * R + 1) continue;
    const a = Math.atan2(foe.y - from.y, foe.x - from.x) + (random() * 2 - 1) * Math.asin(0.98 * R / d);
    const clear = Array.from({ length: Math.ceil(d / 4) }, (_, k) => k * 4)
      .every((k) => G.PLATFORMS.every((b) => boxDistance(from.x + Math.cos(a) * k, from.y + Math.sin(a) * k, b) > 8));
    if (!clear || G.PLATFORMS.some((b) => boxDistance(foe.x, foe.y, b) <= R + 1)) continue;
    tried++;
    const s = playing();
    const pin = () => {
      Object.assign(s.players[0], { ...from, vx: 0, vy: 0 });
      Object.assign(s.players[1], { ...foe, vx: 0, vy: 0 });
    };
    s.bullets.push({ id: 1, owner: 0, ...from, dx: Math.cos(a), dy: Math.sin(a) });
    for (let t = 0; s.phase === 'playing' && t < 130; t++) { pin(); G.step(s); }
    assert.equal(s.winner, 0, `missed from ${JSON.stringify(from)} to ${JSON.stringify(foe)} at ${a}`);
  }
});

test('fuzz: several minutes of random shots keep the state sane', () => {
  let shots = 0, deaths = 0, matches = 0;
  for (let seed = 1; seed <= 6; seed++) {
    const random = seeded(seed);
    const s = playing();
    let seq = 0;
    for (let i = 0; i < G.ticks(90); i++) {
      const volley = [];
      for (const player of [0, 1]) {
        if (random() < 0.03 * seed) volley.push({ player, seq: ++seq, angle: (random() - 0.5) * 20 });
      }
      const events = [];
      G.step(s, volley, events);
      shots += events.filter((e) => e.type === 'shot').length;
      deaths += events.filter((e) => e.type === 'death').length;
      if (s.phase === 'matchOver') { matches++; G.startMatch(s); }

      const where = () => `seed ${seed} tick ${i}: ${JSON.stringify(s)}`;
      const edges = G.edgesAt(s);
      for (const p of s.players) {
        for (const key of ['x', 'y', 'vx', 'vy', 'aim']) assert.ok(Number.isFinite(p[key]), where());
        assert.ok(p.ammo >= 0 && p.ammo <= G.MAX_AMMO, where());
        assert.ok(p.x >= R - 0.01 && p.x <= G.WIDTH - R + 0.01 && p.y >= R - 0.01 && p.y <= G.HEIGHT - R + 0.01, `outside, ${where()}`);
        const depth = Math.max(...G.PLATFORMS.map((b) => R - boxDistance(p.x, p.y, b)));
        assert.ok(depth < 0.01, `${depth}px into a platform, ${where()}`);
      }
      for (const b of s.bullets) {
        assert.ok(b.x >= edges.l && b.x <= edges.r && b.y >= edges.t && b.y <= edges.b, where());
      }
      assert.ok(s.bullets.length < 60, where());
    }
  }
  assert.ok(shots > 500 && deaths > 20 && matches > 0, `shots ${shots}, deaths ${deaths}, matches ${matches}`);
});

const only = (s, i) => { s.players[1 - i].active = false; return s; };
const give = (s, i, type) => { s.pickup = { type, x: s.players[i].x, y: s.players[i].y }; const e = []; G.step(s, [], e); return e; };

test('pickups appear, stay reachable, and are taken by touching them', () => {
  for (const p of G.PICKUP_SPOTS) {
    const m = R + G.PICKUP_RADIUS;
    assert.ok(p.x - m > G.FINAL_EDGES.l && p.x + m < G.FINAL_EDGES.r && p.y - G.PICKUP_RADIUS > G.FINAL_EDGES.t && p.y + G.PICKUP_RADIUS < G.FINAL_EDGES.b);
    for (const q of G.PLATFORMS) {
      assert.ok(p.x + 20 < q.x || p.x - 20 > q.x + q.w || p.y + 20 < q.y || p.y - 20 > q.y + q.h, `clear of platforms: ${p.x},${p.y}`);
    }
  }
  const s = playing();
  const events = run(s, G.ticks(G.FIRST_PICKUP) + 1);
  assert.equal(events.filter((e) => e.type === 'pickupSpawn').length, 1);
  assert.ok(G.PICKUPS.includes(s.pickup.type));
  const type = s.pickup.type;
  Object.assign(s.players[1], { x: s.pickup.x, y: s.pickup.y });
  const [got] = run(s, 1).filter((e) => e.type === 'pickup');
  assert.equal(got.player, 1);
  assert.equal(got.kind, type);
  assert.equal(s.pickup, null);
});

test('clients never invent pickups', () => {
  const s = playing();
  for (let i = 0; i < G.ticks(8); i++) G.step(s, [], null, true);
  assert.equal(s.pickup, null);
});

test('a shield absorbs one hit, then the next one kills', () => {
  const s = playing();
  give(s, 1, 'shield');
  killPlayer(s, 1);
  const events = run(s, 3);
  assert.ok(events.some((e) => e.type === 'shieldBreak'));
  assert.ok(s.players[1].alive && !s.players[1].shield);
  killPlayer(s, 1);
  run(s, 3);
  assert.ok(s.players[1].alive, 'short grace');
  run(s, G.ticks(G.SHIELD_GRACE));
  killPlayer(s, 1);
  run(s, 3);
  assert.ok(!s.players[1].alive);
});

test('a shield does not help against the edges', () => {
  const s = playing({ roundTick: G.ticks(G.CLOSE_DELAY) + 10 });
  s.players[0].shield = true;
  Object.assign(s.players[0], { x: 5, y: 450 });
  run(s, 2);
  assert.ok(!s.players[0].alive);
});

test('triple fires three bullets for its shots, with the usual recoil', () => {
  const plain = solo(600, 300), s = solo(600, 300);
  give(s, 0, 'triple');
  G.step(plain);
  for (const g of [plain, s]) G.step(g, [{ player: 0, seq: 1, angle: 0 }]);
  assert.equal(s.bullets.length, 3);
  assert.equal(new Set(s.bullets.map((b) => b.id)).size, 3);
  assert.equal(s.players[0].vx, plain.players[0].vx);
  for (let n = 2; n <= G.TRIPLE_SHOTS; n++) {
    run(s, COOLDOWN);
    G.step(s, [{ player: 0, seq: n, angle: 0 }]);
  }
  assert.equal(s.players[0].power, null);
});

test('bouncing bullets reflect the set number of times and stay out of platforms', () => {
  for (let i = 0; i < 400; i++) {
    const s = only(playing(), 0), a = i * 0.7391;
    Object.assign(s.players[0], { x: 60 + (i * 37) % 200, y: 60 + (i * 53) % 780 });
    s.bullets = [{ id: 1, owner: 0, x: s.players[0].x, y: s.players[0].y, dx: Math.cos(a), dy: Math.sin(a), bounces: G.BOUNCES }];
    const events = [];
    for (let t = 0; s.bullets.length && t < 1000; t++) {
      G.step(s, [], events);
      for (const b of s.bullets) {
        assert.ok(b.x > 4 && b.x < G.WIDTH - 4 && b.y > 4 && b.y < G.HEIGHT - 4);
        assert.ok(!G.PLATFORMS.some((q) => b.x > q.x && b.x < q.x + q.w && b.y > q.y && b.y < q.y + q.h));
      }
    }
    assert.equal(events.filter((e) => e.type === 'impact').length, G.BOUNCES + 1);
  }
});

test('endless ammo lasts its time, then normal ammo counts again', () => {
  const s = solo(800, 250);
  give(s, 0, 'endless');
  let seq = 0, fired = 0;
  const until = s.tick + G.ticks(G.ENDLESS_TIME) - 2;
  while (s.tick < until) {
    const e = [];
    G.step(s, G.canShoot(s, s.players[0]) ? [{ player: 0, seq: ++seq, angle: seq % 2 ? UP : DOWN }] : [], e);
    fired += e.filter((x) => x.type === 'shot').length;
    assert.equal(s.players[0].ammo, G.MAX_AMMO);
  }
  assert.ok(fired > 20);
  run(s, 4);
  assert.equal(s.players[0].power, null);
});

test('a new round clears pickups and powers', () => {
  const s = playing();
  give(s, 0, 'shield');
  give(s, 0, 'triple');
  killPlayer(s, 1);
  run(s, 3);
  run(s, G.ticks(G.ROUND_END_TIME));
  assert.equal(s.phase, 'playing');
  assert.ok(!s.players[0].shield && s.players[0].power === null && s.pickup === null);
});
