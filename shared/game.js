// ============================================================================
//  TUNING: change these, restart the server, refresh both browsers.
//  Distances are in arena pixels (the arena is 1600 x 900), times in seconds.
// ============================================================================
export const GRAVITY = 430;             // downward pull, px/s^2 (low = floaty)
export const RECOIL = 560;              // speed added opposite to each shot, px/s
export const BULLET_SPEED = 1900;       // px/s
export const MAX_AMMO = 3;              // shots per reload

export const MAX_SPEED = 1050;          // player speed cap, px/s
export const RECOIL_BRAKE = 0.45;       // 0..1, how much of the speed *against* a new shot's push is cancelled first
export const FIRE_COOLDOWN = 0.11;      // minimum time between shots
export const BOUNCE = 0.38;             // speed kept when bouncing off a surface
export const SURFACE_FRICTION = 5;      // how quickly you stop sliding along a surface
export const REST_RELOAD = 0.35;        // landing reloads at once; staying put on a surface reloads after this long
export const MIN_AIR_TIME = 0.25;       // a landing after a shorter hop than this counts as staying put

// Pickups. Fly through one to take it. Taking another replaces the last one, except the shield, which is kept as well.
export const PICKUPS = ['shield', 'triple', 'bounce', 'endless'];   // remove any you dislike; [] turns pickups off
export const FIRST_PICKUP = 2;          // time into the round before the first one appears
export const NEXT_PICKUP = 5;           // time after one is taken before the next appears
export const PICKUP_RADIUS = 20;
export const TRIPLE_SHOTS = 3;          // triple: shots that fire three bullets
export const TRIPLE_SPREAD = 0.15;      // angle between those bullets, radians
export const BOUNCE_SHOTS = 3;          // bounce: shots whose bullets bounce off surfaces
export const BOUNCES = 2;               // times each of those bullets bounces
export const ENDLESS_TIME = 4;          // endless: shooting uses no ammo for this long
export const SHIELD_GRACE = 0.3;        // after a shield breaks, bullets cannot hurt you for this long

export const WINS_NEEDED = 5;
export const CLOSE_DELAY = 20;          // the edges turn deadly and start moving after this long
export const CLOSE_WARNING = 3;         // heads-up before that happens
export const CLOSE_DURATION = 20;       // time the edges take to reach FINAL_EDGES
export const ROUND_END_TIME = 0.9;      // hit -> next round (must stay under 1)
export const MATCH_END_TIME = 1.5;      // final hit -> winner screen
export const SLOWMO_TIME = 0.5;         // slow motion after the winning hit
export const SLOWMO_SCALE = 0.18;
export const COUNTDOWN_STEP = 0.6;      // match start: 3, 2, 1

export const PLAYER_RADIUS = 18;
export const BULLET_RADIUS = 5;

// ============================================================================
//  ARENA
// ============================================================================
export const WIDTH = 1600;
export const HEIGHT = 900;
export const PLATFORMS = [
  { x: 310, y: 468, w: 170, h: 22 },    // left (player 1 spawn)
  { x: 1120, y: 468, w: 170, h: 22 },   // right (player 2 spawn)
  { x: 730, y: 405, w: 140, h: 90 },    // centre block, hides the spawns from each other
  { x: 700, y: 214, w: 200, h: 22 },    // top
  { x: 700, y: 676, w: 200, h: 22 },    // bottom
];
// Where the edges stop. Every platform stays inside, so platforms are always safe.
export const FINAL_EDGES = { l: 240, t: 125, r: 1360, b: 775 };
// Places a pickup can appear. All stay inside FINAL_EDGES, clear of platforms.
export const PICKUP_SPOTS = [
  { x: 800, y: 320 }, { x: 800, y: 585 }, { x: 800, y: 170 }, { x: 800, y: 735 },
  { x: 560, y: 320 }, { x: 1040, y: 320 }, { x: 560, y: 620 }, { x: 1040, y: 620 },
];
export const SPAWNS = [
  { x: 395, y: 468 - PLAYER_RADIUS, aim: 0 },
  { x: 1205, y: 468 - PLAYER_RADIUS, aim: Math.PI },
];

export const TICK_RATE = 120;
export const DT = 1 / TICK_RATE;
export const ticks = (seconds) => Math.round(seconds * TICK_RATE);

// ============================================================================
//  SIMULATION: plain-JSON state, run by the server (truth) and by each client
//  (prediction). Phases: warmup -> countdown -> playing <-> roundEnd -> matchOver
// ============================================================================
function makePlayer(id) {
  return { id, active: false, x: 0, y: 0, vx: 0, vy: 0, aim: 0, ammo: MAX_AMMO, alive: true,
    cooldown: 0, touching: true, air: 0, rest: 0, lastSeq: 0,
    shield: false, grace: 0, power: null, powerLeft: 0 };   // powerLeft: shots, or ticks for 'endless'
}

export function createState() {
  const s = { tick: 0, phase: 'warmup', phaseTick: 0, roundTick: 0, round: 0,
    players: [makePlayer(0), makePlayer(1)], bullets: [], scores: [0, 0], winner: -1,
    pickup: null, pickupIn: ticks(FIRST_PICKUP) };             // pickup: { type, x, y }
  s.players.forEach((_, i) => spawnPlayer(s, i));
  return s;
}

export function spawnPlayer(s, i) {
  const { x, y, aim } = SPAWNS[i];
  Object.assign(s.players[i], { x, y, vx: 0, vy: 0, aim, ammo: MAX_AMMO, alive: true,
    cooldown: 0, touching: true, air: 0, rest: 0, shield: false, grace: 0, power: null, powerLeft: 0 });
}

function setPhase(s, phase) { s.phase = phase; s.phaseTick = 0; }

function resetRound(s) {
  spawnPlayer(s, 0);
  spawnPlayer(s, 1);
  s.bullets = [];
  s.roundTick = 0;
  s.winner = -1;
  s.pickup = null;
  s.pickupIn = ticks(FIRST_PICKUP);
}

/** Free flight while waiting for an opponent: no hits, no closing edges. */
export function enterWarmup(s) {
  resetRound(s);
  s.scores = [0, 0];
  s.round = 0;
  setPhase(s, 'warmup');
}

/** Resets scores and begins the 3-2-1 countdown. */
export function startMatch(s) {
  resetRound(s);
  s.scores = [0, 0];
  s.round = 1;
  setPhase(s, 'countdown');
}

/** Current arena edges, and whether touching them kills. */
export function edgesAt(s) {
  const t = s.phase === 'playing' || s.phase === 'roundEnd' ? s.roundTick * DT - CLOSE_DELAY : -1;
  if (t < 0) return { l: 0, t: 0, r: WIDTH, b: HEIGHT, deadly: false };
  const p = Math.min(1, t / CLOSE_DURATION);
  return { l: FINAL_EDGES.l * p, t: FINAL_EDGES.t * p,
    r: WIDTH + (FINAL_EDGES.r - WIDTH) * p, b: HEIGHT + (FINAL_EDGES.b - HEIGHT) * p, deadly: true };
}

/** 1 normally, below 1 during the slow motion that follows a winning hit. */
export function timeScale(s) {
  if (s.phase !== 'roundEnd') return 1;
  const over = s.phaseTick * DT - SLOWMO_TIME;
  if (over <= 0) return SLOWMO_SCALE;
  return Math.min(1, SLOWMO_SCALE + (1 - SLOWMO_SCALE) * (over / 0.2));
}

const LATE_SHOT_GRACE = 4;   // ticks

export const canShoot = (s, p, grace = 0) =>
  (s.phase === 'playing' || s.phase === 'warmup') && p.active && p.alive && p.cooldown <= grace && p.ammo > 0;

/**
 * Advance one tick.
 * @param shots   [{ player, seq, angle }] to fire on this tick
 * @param events  array that receives { type, ... } for effects and sound (optional)
 * @param predict true on clients: never decide deaths, only the server does that
 */
export function step(s, shots = [], events = null, predict = false) {
  const emit = (type, data) => events && events.push({ type, tick: s.tick, ...data });
  s.tick++;
  s.phaseTick++;

  if (s.phase === 'countdown') {
    const n = ticks(COUNTDOWN_STEP);
    if (s.phaseTick >= n * 3) {
      setPhase(s, 'playing');
      emit('roundStart', { round: s.round });
    } else if ((s.phaseTick - 1) % n === 0) emit('countdown', { n: 3 - (s.phaseTick - 1) / n });
  } else if (s.phase === 'roundEnd') {
    const matchWon = Math.max(...s.scores) >= WINS_NEEDED;
    if (s.phaseTick >= ticks(matchWon ? MATCH_END_TIME : ROUND_END_TIME)) {
      if (matchWon) {
        setPhase(s, 'matchOver');
        emit('matchOver', { winner: s.winner });
      } else {
        resetRound(s);
        s.round++;
        setPhase(s, 'playing');
        emit('roundStart', { round: s.round });
      }
    }
  }

  if (s.phase === 'playing') {
    s.roundTick++;
    if (s.roundTick === ticks(CLOSE_DELAY - CLOSE_WARNING)) emit('closeWarning');
    if (s.roundTick === ticks(CLOSE_DELAY)) emit('closing');
  }

  for (const shot of shots) fire(s, shot, emit);

  const dt = DT * timeScale(s);
  const edges = edgesAt(s);
  const deaths = [];
  for (const p of s.players) if (p.active && p.alive) movePlayer(p, edges, dt, emit, deaths);
  if (collidePlayers(s)) for (const p of s.players) keepOutside(p, edges);
  if (s.phase === 'playing' || s.phase === 'warmup') updatePickup(s, emit, predict);
  moveBullets(s, edges, dt, emit, deaths, predict);

  if (s.phase === 'playing' && !predict && deaths.length) {
    const dead = [false, false];
    for (const d of deaths) {
      if (dead[d.player]) continue;
      dead[d.player] = true;
      s.players[d.player].alive = false;
      emit('death', d);
    }
    s.winner = dead[0] && dead[1] ? -1 : dead[0] ? 1 : 0;   // both on one tick = draw, replay the round
    if (s.winner >= 0) s.scores[s.winner]++;
    setPhase(s, 'roundEnd');
    emit('roundEnd', { winner: s.winner, match: Math.max(...s.scores) >= WINS_NEEDED });
  }
}

function fire(s, { player, seq, angle }, emit) {
  const p = s.players[player];
  p.lastSeq = Math.max(p.lastSeq, seq);
  // Clients time their own shots. A shot that reached the server late starts its cooldown late,
  // so forgive a few ticks rather than swallow the next one.
  if (!canShoot(s, p, LATE_SHOT_GRACE)) return;
  const dx = Math.cos(angle), dy = Math.sin(angle);
  p.aim = angle;
  const power = p.power;
  if (power !== 'endless') p.ammo--;
  if ((power === 'triple' || power === 'bounce') && --p.powerLeft <= 0) p.power = null;
  p.cooldown = ticks(FIRE_COOLDOWN);
  p.rest = 0;
  // Cancel part of any motion toward the shot, so a save against a fast fall still feels strong.
  const against = p.vx * dx + p.vy * dy;
  const push = RECOIL + Math.max(0, against) * RECOIL_BRAKE;
  p.vx -= dx * push;
  p.vy -= dy * push;
  const speed = Math.hypot(p.vx, p.vy);
  if (speed > MAX_SPEED) { p.vx *= MAX_SPEED / speed; p.vy *= MAX_SPEED / speed; }
  // The id comes from the shot, so prediction and server agree on which bullet is which.
  // Starts at the player's centre so a muzzle poking through a wall cannot shoot through it.
  for (const side of power === 'triple' ? [0, -1, 1] : [0]) {
    const a = angle + side * TRIPLE_SPREAD;
    s.bullets.push({ id: (seq * 2 + player) * 3 + side + 1, owner: player, x: p.x, y: p.y,
      dx: Math.cos(a), dy: Math.sin(a), bounces: power === 'bounce' ? BOUNCES : 0 });
  }
  emit('shot', { player, x: p.x + dx * PLAYER_RADIUS, y: p.y + dy * PLAYER_RADIUS, angle, ammo: p.ammo, power });
}

function movePlayer(p, edges, dt, emit, deaths) {
  if (p.cooldown > 0) p.cooldown--;
  if (p.grace > 0) p.grace--;
  if (p.power === 'endless' && --p.powerLeft <= 0) p.power = null;
  p.vy += GRAVITY * dt;
  p.x += p.vx * dt;
  p.y += p.vy * dt;

  let touched = false, impact = 0, hx = 0, hy = 0;
  const contact = (nx, ny, depth) => {            // n points away from the surface
    p.x += nx * depth;
    p.y += ny * depth;
    const vn = p.vx * nx + p.vy * ny;
    touched = true;
    hx = p.x - nx * PLAYER_RADIUS;
    hy = p.y - ny * PLAYER_RADIUS;
    if (vn < 0) {
      impact = Math.max(impact, -vn);
      const bounce = -vn > 60 ? BOUNCE : 0;       // settle instead of jittering
      p.vx -= nx * vn * (1 + bounce);
      p.vy -= ny * vn * (1 + bounce);
    }
    const keep = Math.exp(-SURFACE_FRICTION * dt);
    const n2 = p.vx * nx + p.vy * ny;
    const tx = p.vx - nx * n2, ty = p.vy - ny * n2;
    p.vx = nx * n2 + tx * keep;
    p.vy = ny * n2 + ty * keep;
  };

  for (const b of PLATFORMS) {
    const cx = Math.max(b.x, Math.min(p.x, b.x + b.w));
    const cy = Math.max(b.y, Math.min(p.y, b.y + b.h));
    const dx = p.x - cx, dy = p.y - cy;
    const d = Math.hypot(dx, dy);
    if (d >= PLAYER_RADIUS) continue;
    if (d > 0) contact(dx / d, dy / d, PLAYER_RADIUS - d);
    else {                                        // centre inside the platform: leave by the nearest side
      const out = [[p.x - b.x, -1, 0], [b.x + b.w - p.x, 1, 0], [p.y - b.y, 0, -1], [b.y + b.h - p.y, 0, 1]]
        .sort((a, c) => a[0] - c[0])[0];
      contact(out[1], out[2], out[0] + PLAYER_RADIUS);
    }
  }

  const hits = [
    [edges.l + PLAYER_RADIUS - p.x, 1, 0], [p.x - (edges.r - PLAYER_RADIUS), -1, 0],
    [edges.t + PLAYER_RADIUS - p.y, 0, 1], [p.y - (edges.b - PLAYER_RADIUS), 0, -1],
  ];
  for (const [depth, nx, ny] of hits) {
    if (depth < 0) continue;
    if (edges.deadly) deaths.push({ player: p.id, cause: 'edge', x: p.x, y: p.y, angle: Math.atan2(ny, nx) });
    contact(nx, ny, depth);
  }

  if (touched) {
    // A fresh landing reloads instantly. Staying on a surface needs a short rest,
    // so nobody can brace against a wall and fire forever.
    const landed = !p.touching && p.air >= ticks(MIN_AIR_TIME);
    p.rest++;
    const reloaded = p.ammo < MAX_AMMO && (landed || p.rest >= ticks(REST_RELOAD));
    if (reloaded) p.ammo = MAX_AMMO;
    if (reloaded || (landed && impact > 60)) emit('land', { player: p.id, x: hx, y: hy, impact, reloaded });
    p.air = 0;
  } else {
    p.air++;
    if (p.air >= 5) p.rest = 0;
  }
  if (touched || p.air >= 5) p.touching = touched;
}

function collidePlayers(s) {
  const [a, b] = s.players;
  if (!a.active || !b.active || !a.alive || !b.alive) return false;
  const dx = b.x - a.x, dy = b.y - a.y;
  const d = Math.hypot(dx, dy) || 1;
  const overlap = PLAYER_RADIUS * 2 - d;
  if (overlap <= 0) return false;
  const nx = dx / d, ny = dy / d;
  a.x -= nx * overlap / 2; a.y -= ny * overlap / 2;
  b.x += nx * overlap / 2; b.y += ny * overlap / 2;
  const closing = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
  if (closing <= 0) return true;
  a.vx -= nx * closing; a.vy -= ny * closing;     // equal masses: swap speed along the normal
  b.vx += nx * closing; b.vy += ny * closing;
  return true;
}

/** Pickups appear only on the server, but both sides take them so the effect is instant. */
function updatePickup(s, emit, predict) {
  if (!s.pickup) {
    if (predict || !PICKUPS.length || --s.pickupIn > 0) return;
    const type = PICKUPS[Math.floor(Math.random() * PICKUPS.length)];
    const { x, y } = pickupSpot(s);
    s.pickup = { type, x, y };
    emit('pickupSpawn', { kind: type, x, y });
    return;
  }
  const { type, x, y } = s.pickup;
  const reach = PLAYER_RADIUS + PICKUP_RADIUS;
  const [taker] = s.players
    .filter((p) => p.active && p.alive && Math.hypot(p.x - x, p.y - y) < reach)
    .sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y));
  if (!taker) return;
  if (type === 'shield') taker.shield = true;
  else {
    taker.power = type;
    taker.powerLeft = type === 'triple' ? TRIPLE_SHOTS : type === 'bounce' ? BOUNCE_SHOTS : ticks(ENDLESS_TIME);
    if (type === 'endless') taker.ammo = MAX_AMMO;
  }
  s.pickup = null;
  s.pickupIn = ticks(NEXT_PICKUP);
  emit('pickup', { player: taker.id, kind: type, x, y });
}

/** A random one of the three spots that are most evenly far from both players. */
function pickupSpot(s) {
  const players = s.players.filter((p) => p.active && p.alive);
  const rated = PICKUP_SPOTS.map((spot) => {
    const d = players.map((p) => Math.hypot(p.x - spot.x, p.y - spot.y));
    const near = Math.min(...d);
    return { spot, unfair: Math.max(...d) - near + (near < 160 ? 1000 : 0) };
  }).sort((a, b) => a.unfair - b.unfair);
  return rated[Math.floor(Math.random() * 3)].spot;
}

function moveBullets(s, edges, dt, emit, deaths, predict) {
  const r = BULLET_RADIUS;
  s.bullets = s.bullets.filter((b) => {
    const mx = b.dx * BULLET_SPEED * dt, my = b.dy * BULLET_SPEED * dt;
    let t = Infinity, flip = 'x', victim = null;     // flip: which direction a bounce reverses
    const surface = (at, axis) => { if (at < t) { t = at; flip = axis; } };
    if (mx < 0) surface((edges.l + r - b.x) / mx, 'x');
    if (mx > 0) surface((edges.r - r - b.x) / mx, 'x');
    if (my < 0) surface((edges.t + r - b.y) / my, 'y');
    if (my > 0) surface((edges.b - r - b.y) / my, 'y');
    for (const q of PLATFORMS) {
      const at = rayBox(b.x, b.y, mx, my, q.x - r, q.y - r, q.x + q.w + r, q.y + q.h + r);
      if (at === Infinity) continue;
      const x = b.x + mx * at;                    // on a left or right face, or else on the top or bottom
      const side = Math.min(Math.abs(x - (q.x - r)), Math.abs(x - (q.x + q.w + r))) < 1e-6;
      surface(at, side ? 'x' : 'y');
    }
    const foe = s.players[1 - b.owner];           // only ever test the opponent: your own bullets pass through you
    if (s.phase === 'playing' && foe.active && foe.alive) {
      const th = rayCircle(b.x, b.y, mx, my, foe.x, foe.y, PLAYER_RADIUS + r);
      if (th <= t) { t = th; victim = foe; }
    }
    t = Math.max(0, t);
    if (t > 1) { b.x += mx; b.y += my; return true; }
    const x = b.x + mx * t, y = b.y + my * t, angle = Math.atan2(b.dy, b.dx);
    if (victim) {
      if (victim.grace > 0) return false;
      if (victim.shield) {
        if (!predict) {
          victim.shield = false;
          victim.grace = ticks(SHIELD_GRACE);
          emit('shieldBreak', { player: victim.id, x: victim.x, y: victim.y, angle });
        }
      } else deaths.push({ player: victim.id, cause: 'bullet', x: victim.x, y: victim.y, angle });
      return false;
    }
    emit('impact', { owner: b.owner, x, y, angle });
    if (!(b.bounces > 0)) return false;
    b.bounces--;
    if (flip === 'x') b.dx = -b.dx; else b.dy = -b.dy;
    b.x = x + b.dx * 0.01;                        // just off the surface, so it is not hit again
    b.y = y + b.dy * 0.01;
    return true;
  });
}

/** Fraction of the move (mx,my) at which a point enters the box, or Infinity. */
function rayBox(x, y, mx, my, x0, y0, x1, y1) {
  let near = -Infinity, far = Infinity;
  for (const [p, m, lo, hi] of [[x, mx, x0, x1], [y, my, y0, y1]]) {
    if (m === 0) { if (p <= lo || p >= hi) return Infinity; continue; }
    const a = (lo - p) / m, b = (hi - p) / m;
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
  }
  return near < far && far > 0 && near <= 1 ? Math.max(0, near) : Infinity;
}

/** Fraction of the move at which a point enters the circle, or Infinity. */
function rayCircle(x, y, mx, my, cx, cy, r) {
  const fx = x - cx, fy = y - cy;
  const c = fx * fx + fy * fy - r * r;
  if (c <= 0) return 0;
  const a = mx * mx + my * my, b = fx * mx + fy * my;
  const disc = b * b - a * c;
  if (a === 0 || b >= 0 || disc < 0) return Infinity;
  const t = (-b - Math.sqrt(disc)) / a;
  return t <= 1 ? t : Infinity;
}

function keepOutside(p, edges) {
  for (const b of PLATFORMS) {
    const cx = Math.max(b.x, Math.min(p.x, b.x + b.w)), cy = Math.max(b.y, Math.min(p.y, b.y + b.h));
    const dx = p.x - cx, dy = p.y - cy, d = Math.hypot(dx, dy);
    if (d > 0 && d < PLAYER_RADIUS) { p.x = cx + dx / d * PLAYER_RADIUS; p.y = cy + dy / d * PLAYER_RADIUS; }
  }
  p.x = Math.max(edges.l + PLAYER_RADIUS, Math.min(edges.r - PLAYER_RADIUS, p.x));
  p.y = Math.max(edges.t + PLAYER_RADIUS, Math.min(edges.b - PLAYER_RADIUS, p.y));
}
