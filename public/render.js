// Canvas 2D renderer. Glows are pre-rendered sprites drawn additively, so a frame
// is a few hundred cheap drawImage calls and no per-frame shadowBlur.
import {
  WIDTH, HEIGHT, PLATFORMS, PLAYER_RADIUS, MAX_AMMO, WINS_NEEDED,
  CLOSE_DELAY, CLOSE_WARNING, DT, MAX_SPEED,
  PICKUP_RADIUS, TRIPLE_SHOTS, TRIPLE_SPREAD, BOUNCE_SHOTS, ENDLESS_TIME, TICK_RATE,
} from '../shared/game.js';

// ---- look & feel -----------------------------------------------------------
const SHAKE = 1;                 // screen shake strength, 0 turns it off
const SHAKE_MAX = 13;            // furthest the picture may move, arena px
const PARTICLE_CAP = 420;
const TRAIL_TIME = 0.24;         // seconds of player motion trail
const STREAK_LENGTH = 170;       // bullet streak, arena px
const MARGIN = 4;                // CSS px kept free around everything
const GUTTER = 40;               // room to aim past the top and sides, arena px
const BOARD = 124;               // scoreboard strip under the arena; also room to aim below the floor, arena px
const MAX_DPR = 2;

const BG = '#07080f';
const SURFACE = '#8ea2ff';       // safe things: platforms, and edges before they close
const FONT = '"Segoe UI", Inter, system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif';
const NAMES = ['CYAN', 'MAGENTA'];

// Colour indexes used by sprites, particles and rings. 0 and 1 are the players.
const COLORS = ['#22e6ff', '#ff3d9a', '#ffffff', '#ff4b2b', '#8ea2ff', '#ff7a1a', '#5dff9b', '#ffd84a', '#b98cff', '#f4f7ff'];
const WHITE = 2, RED = 3, BLUE = 4, ORANGE = 5;
const PICKUP_COLOR = { shield: 6, triple: 7, bounce: 8, endless: 9 };
const PICKUP_NAME = { shield: 'SHIELD', triple: 'TRIPLE SHOT', bounce: 'BOUNCING BULLETS', endless: 'ENDLESS AMMO' };

const TAU = Math.PI * 2;
const TEXT_Y = 322;              // banners sit in the gap above the centre block
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const rand = (lo, hi) => lo + Math.random() * (hi - lo);
const easeOut = (t) => 1 - (1 - t) * (1 - t) * (1 - t);

// ---- pre-rendered sprites --------------------------------------------------
function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const rgba = (hex, a) => `rgba(${rgb(hex).join(',')},${a})`;

function glowSprite(hex) {
  const c = makeCanvas(128, 128), g = c.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (let i = 0; i <= 10; i++) grad.addColorStop(i / 10, rgba(hex, ((1 - i / 10) ** 2.4).toFixed(4)));
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  return c;
}

// A comet pointing right: white-hot head, coloured tapering tail.
const STREAK_W = 256, STREAK_H = 48, STREAK_HEAD = 236;
function streakSprite(hex) {
  const c = makeCanvas(STREAK_W, STREAK_H), g = c.getContext('2d');
  const img = g.createImageData(STREAK_W, STREAK_H);
  const col = rgb(hex);
  for (let y = 0; y < STREAK_H; y++) {
    for (let x = 0; x < STREAK_W; x++) {
      const t = Math.min(1, x / STREAK_HEAD);
      const past = Math.max(0, x - STREAK_HEAD);
      const d = Math.hypot(past, y - STREAK_H / 2 + 0.5);
      const half = 0.8 + 5.2 * t;
      const core = Math.exp(-((d / half) ** 4)) * t ** 1.6;
      const halo = Math.max(0, Math.exp(-((d / (half * 1.9)) ** 2)) - 0.012) * t ** 2 * 0.55;
      const white = core * t ** 2;
      const i = (y * STREAK_W + x) * 4;
      for (let k = 0; k < 3; k++) img.data[i + k] = col[k] + (255 - col[k]) * white;
      img.data[i + 3] = 255 * Math.min(1, core + halo);
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

// Edge glow: bright on the left side, fading to the right.
function stripSprite(hex) {
  const c = makeCanvas(64, 4), g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 64, 0);
  for (let i = 0; i <= 8; i++) grad.addColorStop(i / 8, rgba(hex, ((1 - i / 8) ** 2.2).toFixed(4)));
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 4);
  return c;
}

function hatchTile() {
  const n = 64, c = makeCanvas(n, n), g = c.getContext('2d');
  g.fillStyle = '#1e070b';
  g.fillRect(0, 0, n, n);
  g.strokeStyle = '#5f1b18';
  g.lineWidth = 14;
  g.beginPath();
  for (let i = -1; i <= 1; i++) {
    g.moveTo(i * n - 16, n + 16);
    g.lineTo(i * n + n + 16, -16);
  }
  g.stroke();
  return c;
}

// ============================================================================
export function createRenderer(canvas) {
  const stage = canvas.parentElement;    // the canvas always fills it
  const ctx = canvas.getContext('2d', { alpha: false });
  const glows = COLORS.map(glowSprite);
  const streaks = COLORS.map(streakSprite);
  const strips = COLORS.map(stripSprite);
  const hatch = ctx.createPattern(hatchTile(), 'repeat');
  hatch.setTransform(new DOMMatrix().scale(0.5));
  const calm = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  // ---- letterbox -----------------------------------------------------------
  let cssW = 0, cssH = 0, dpr = 0, left = 0, top = 0;
  let scale = 1, offX = 0, offY = 0;     // world -> CSS px
  let S = 1, X = 0, Y = 0;               // world -> device px, including shake
  let backdrop = null;

  function resize() {
    cssW = Math.max(1, stage.clientWidth);
    cssH = Math.max(1, stage.clientHeight);
    dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    canvas.style.width = cssW + 'px';
    canvas.style.height = cssH + 'px';
    const box = canvas.getBoundingClientRect();
    left = box.left;
    top = box.top;
    scale = Math.max(0.05, Math.min((cssW - MARGIN * 2) / (WIDTH + GUTTER * 2),
      (cssH - MARGIN * 2) / (GUTTER + HEIGHT + BOARD)));
    offX = (cssW - WIDTH * scale) / 2;
    offY = (cssH - (GUTTER + HEIGHT + BOARD) * scale) / 2 + GUTTER * scale;
    backdrop = paintBackdrop();
  }

  function toWorld(clientX, clientY) {
    return { x: (clientX - left - offX) / scale, y: (clientY - top - offY) / scale };
  }

  // Everything that never changes: grid, vignette, platforms.
  function paintBackdrop() {
    const c = makeCanvas(canvas.width, canvas.height), g = c.getContext('2d', { alpha: false });
    g.fillStyle = BG;
    g.fillRect(0, 0, c.width, c.height);
    const s = scale * dpr;
    g.setTransform(s, 0, 0, s, offX * dpr, offY * dpr);

    const light = g.createRadialGradient(WIDTH / 2, HEIGHT / 2, 60, WIDTH / 2, HEIGHT / 2, 980);
    light.addColorStop(0, '#11152a');
    light.addColorStop(0.6, '#0a0c19');
    light.addColorStop(1, '#07080f');
    g.fillStyle = light;
    g.fillRect(0, 0, WIDTH, HEIGHT);

    for (const [gap, alpha] of [[50, 0.035], [200, 0.05]]) {
      g.strokeStyle = rgba(SURFACE, alpha);
      g.lineWidth = 1 / s * Math.max(1, dpr);
      g.beginPath();
      for (let x = gap; x < WIDTH; x += gap) { g.moveTo(x, 0); g.lineTo(x, HEIGHT); }
      for (let y = gap; y < HEIGHT; y += gap) { g.moveTo(0, y); g.lineTo(WIDTH, y); }
      g.stroke();
    }

    g.lineJoin = 'round';
    for (const p of PLATFORMS) {
      g.save();
      g.shadowColor = SURFACE;                        // only here, once per resize
      g.shadowBlur = 26 * s;
      g.fillStyle = '#0d1020';
      g.fillRect(p.x, p.y, p.w, p.h);
      g.restore();
      const fill = g.createLinearGradient(0, p.y, 0, p.y + p.h);
      fill.addColorStop(0, '#1d2447');
      fill.addColorStop(1, '#0e1226');
      g.fillStyle = fill;
      g.fillRect(p.x, p.y, p.w, p.h);
      for (const [w, col] of [[7, rgba(SURFACE, 0.16)], [4, rgba(SURFACE, 0.3)], [2, '#c3ceff']]) {
        g.strokeStyle = col;
        g.lineWidth = w;
        g.strokeRect(p.x + 1, p.y + 1, p.w - 2, p.h - 2);
      }
    }
    return c;
  }

  // ---- drawing helpers -----------------------------------------------------
  const world = () => ctx.setTransform(S, 0, 0, S, X, Y);

  function glow(color, x, y, r, alpha) {
    if (alpha <= 0.004) return;
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.drawImage(glows[color], x - r, y - r, r * 2, r * 2);
  }

  // Head at (x,y), pointing along the unit vector (dx,dy). Leaves its transform set.
  function streak(color, x, y, dx, dy, len, width, alpha) {
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.setTransform(S * dx, S * dy, -S * dy, S * dx, X + S * x, Y + S * y);
    const w = len * STREAK_W / STREAK_HEAD;
    ctx.drawImage(streaks[color], -len, -width / 2, w, width);
  }

  function text(str, x, y, size, color, alpha, spacing = 0, weight = 800) {
    if (alpha <= 0) return;
    ctx.font = `${weight} ${size}px ${FONT}`;
    if ('letterSpacing' in ctx) ctx.letterSpacing = spacing + 'px';
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.fillStyle = color;
    ctx.fillText(str, x + spacing / 2, y);
  }

  // ---- particles: one fixed pool, oldest replaced first ----------------------
  const SPARK = 0, PUFF = 1;
  const parts = Array.from({ length: PARTICLE_CAP }, () => (
    { kind: 0, color: 0, x: 0, y: 0, vx: 0, vy: 0, life: 0, max: 1, size: 1, drag: 0, grav: 0 }));
  let nextPart = 0;

  function emit(kind, color, x, y, angle, speed, life, size, drag, grav) {
    const p = parts[nextPart];
    nextPart = (nextPart + 1) % PARTICLE_CAP;
    p.kind = kind; p.color = color; p.x = x; p.y = y;
    p.vx = Math.cos(angle) * speed; p.vy = Math.sin(angle) * speed;
    p.life = p.max = life; p.size = size; p.drag = drag; p.grav = grav;
  }

  function sparks(n, color, x, y, angle, spread, slow, fast, life, size, drag = 5, grav = 300) {
    for (let i = 0; i < n; i++) {
      emit(SPARK, i % 4 === 3 ? WHITE : color, x, y, angle + rand(-spread, spread), rand(slow, fast),
        life * rand(0.45, 1), size * rand(0.6, 1.15), drag, grav);
    }
  }

  function drawParticles(dt) {
    for (const p of parts) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) continue;
      const k = Math.exp(-p.drag * dt);
      p.vx *= k;
      p.vy = p.vy * k + p.grav * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      const f = p.life / p.max;
      if (p.kind === SPARK) {
        const v = Math.hypot(p.vx, p.vy) || 1;
        streak(p.color, p.x, p.y, p.vx / v, p.vy / v, clamp(v * 0.06, p.size * 3, 85),
          p.size * 2.7 * (0.4 + 0.6 * f), Math.min(1, f * 1.8));
      } else {
        world();
        glow(p.color, p.x, p.y, p.size * (1.6 - f * 0.9), f * f * 0.32);
      }
    }
    world();
  }

  // ---- expanding rings -----------------------------------------------------
  const rings = Array.from({ length: 20 }, () => ({ x: 0, y: 0, r0: 0, r1: 0, life: 0, max: 1, width: 1, color: 0 }));
  let nextRing = 0;

  function ring(color, x, y, r0, r1, life, width) {
    const r = rings[nextRing];
    nextRing = (nextRing + 1) % rings.length;
    r.x = x; r.y = y; r.r0 = r0; r.r1 = r1; r.life = r.max = life; r.width = width; r.color = color;
  }

  function drawRings(dt) {
    for (const r of rings) {
      if (r.life <= 0) continue;
      r.life -= dt;
      if (r.life <= 0) continue;
      const f = r.life / r.max;
      ctx.strokeStyle = COLORS[r.color];
      ctx.beginPath();
      ctx.arc(r.x, r.y, r.r0 + (r.r1 - r.r0) * easeOut(1 - f), 0, TAU);
      ctx.lineWidth = r.width * f * 3.5;
      ctx.globalAlpha = f * 0.14;
      ctx.stroke();
      ctx.lineWidth = r.width * f + 0.5;
      ctx.globalAlpha = f;
      ctx.stroke();
    }
  }

  // ---- shake: a directional kick plus a short rumble, in real time -------------
  let rumble = 0, kickX = 0, kickY = 0, shakeTime = 0;

  function shake(amount, dx = 0, dy = 0, kick = 0) {
    rumble = Math.min(1, Math.max(rumble, amount));
    kickX += dx * kick;
    kickY += dy * kick;
  }

  function placeCamera(dt) {
    let sx = 0, sy = 0;
    const fade = Math.exp(-16 * dt);
    kickX *= fade;
    kickY *= fade;
    rumble *= Math.exp(-7 * dt);
    shakeTime += dt;
    const strength = calm.matches ? 0 : SHAKE;
    if (strength && rumble + Math.abs(kickX) + Math.abs(kickY) > 0.01) {
      const r = rumble * 11, t = shakeTime;
      sx = strength * (kickX + r * (Math.sin(t * 71) * 0.6 + Math.sin(t * 113 + 1) * 0.4));
      sy = strength * (kickY + r * (Math.sin(t * 83 + 2) * 0.6 + Math.sin(t * 127) * 0.4));
      const over = Math.hypot(sx, sy) / (SHAKE_MAX * strength);
      if (over > 1) { sx /= over; sy /= over; }
    }
    S = scale * dpr;
    X = (offX + sx * scale) * dpr;
    Y = (offY + sy * scale) * dpr;
  }

  // ---- per-player effects ----------------------------------------------------
  const TRAIL_CAP = 72;
  const makeFx = () => ({
    kick: 0, muzzle: 0, muzzleAngle: 0, guard: 0, reload: 0, empty: 0, ammo: MAX_AMMO, spent: 0,
    tx: new Float32Array(TRAIL_CAP), ty: new Float32Array(TRAIL_CAP), age: new Float32Array(TRAIL_CAP),
    head: 0, count: 0,
  });
  const fx = [makeFx(), makeFx()];
  let youTag = 2;                        // seconds the "YOU" label over my player stays

  function pushTrail(f, x, y, dt) {
    if (f.count) {
      // A jump this big is a respawn or a correction, not motion.
      if (Math.hypot(x - f.tx[f.head], y - f.ty[f.head]) > 60 + MAX_SPEED * 2 * dt) f.count = 0;
      for (let i = 0; i < f.count; i++) f.age[(f.head - i + TRAIL_CAP) % TRAIL_CAP] += dt;
      while (f.count && f.age[(f.head - f.count + 1 + TRAIL_CAP) % TRAIL_CAP] > TRAIL_TIME) f.count--;
    }
    f.head = (f.head + 1) % TRAIL_CAP;
    f.tx[f.head] = x;
    f.ty[f.head] = y;
    f.age[f.head] = 0;
    f.count = Math.min(TRAIL_CAP, f.count + 1);
  }

  // A tapered ribbon through the recent positions.
  function drawTrail(f, color, half, alpha) {
    if (f.count < 3) return;
    ctx.beginPath();
    for (let side = 1; side >= -1; side -= 2) {
      for (let k = 0; k < f.count; k++) {
        const n = side > 0 ? k : f.count - 1 - k;
        const i = (f.head - n + TRAIL_CAP) % TRAIL_CAP;
        const a = (f.head - Math.max(0, n - 1) + TRAIL_CAP) % TRAIL_CAP;
        const b = (f.head - Math.min(f.count - 1, n + 1) + TRAIL_CAP) % TRAIL_CAP;
        const dx = f.tx[a] - f.tx[b], dy = f.ty[a] - f.ty[b];
        const d = Math.hypot(dx, dy);
        const w = d > 0.01 ? side * half * (1 - f.age[i] / TRAIL_TIME) / d : 0;
        ctx.lineTo(f.tx[i] - dy * w, f.ty[i] + dx * w);
      }
    }
    ctx.globalAlpha = alpha;
    ctx.fillStyle = COLORS[color];
    ctx.fill();
  }

  function drawPlayer(i, view, dt, realDt) {
    const p = view.state.players[i], f = fx[i];
    if (!p.active || !p.alive) { f.count = 0; f.muzzle = f.reload = f.kick = 0; return; }
    const { x, y } = view.players[i];
    const mine = i === view.me;
    const aim = mine ? view.aim : p.aim;
    const color = COLORS[i];

    pushTrail(f, x, y, dt);
    f.kick *= Math.exp(-13 * dt);
    f.reload = Math.max(0, f.reload - dt * 3.6);
    f.empty = Math.max(0, f.empty - realDt * 5);
    f.muzzle = Math.max(0, f.muzzle - dt / 0.075);
    if (p.ammo < f.ammo) f.spent = 1;
    f.ammo = p.ammo;
    f.spent = Math.max(0, f.spent - dt * 6);

    ctx.globalCompositeOperation = 'lighter';
    drawTrail(f, i, PLAYER_RADIUS * 0.95, 0.16);
    drawTrail(f, i, PLAYER_RADIUS * 0.5, 0.22);
    glow(i, x, y, 62, 0.42 + f.reload * 0.4);

    const c = Math.cos(aim), s = Math.sin(aim), k = f.kick;
    const bx = x - c * 7 * k, by = y - s * 7 * k;      // the body jumps back from the shot
    const squash = 1 - 0.24 * k, stretch = 1 + 0.17 * k;
    ctx.globalCompositeOperation = 'source-over';
    ctx.setTransform(S * c * squash, S * s * squash, -S * s * stretch, S * c * stretch, X + S * bx, Y + S * by);

    // Barrel, sliding into the body when it fires.
    const tip = PLAYER_RADIUS + 14 - 8 * k;
    ctx.lineCap = 'butt';
    ctx.globalAlpha = 1;
    ctx.strokeStyle = color;
    ctx.lineWidth = 11;
    ctx.beginPath();
    ctx.moveTo(PLAYER_RADIUS - 3, 0);
    ctx.lineTo(tip, 0);
    ctx.stroke();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(PLAYER_RADIUS - 2, 0);
    ctx.lineTo(tip - 2, 0);
    ctx.stroke();

    // Body: its fill is brighter with more ammo, hollow when empty.
    const R = PLAYER_RADIUS - 1.5;
    ctx.beginPath();
    ctx.arc(0, 0, R, 0, TAU);
    ctx.fillStyle = '#080a14';
    ctx.fill();
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.1 + 0.4 * (p.ammo / MAX_AMMO);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = color;
    ctx.lineWidth = 3.4;
    ctx.stroke();
    if (f.reload > 0) {
      ctx.fillStyle = '#fff';
      ctx.globalAlpha = f.reload * f.reload * 0.85;
      ctx.fill();
    }

    // Ammo: thick segments around the back, facing away from the barrel.
    const seg = 0.72, gap = 0.2, rr = PLAYER_RADIUS + 8.5;
    const start = Math.PI - ((MAX_AMMO - 1) / 2) * (seg + gap);
    for (let n = 0; n < MAX_AMMO; n++) {
      const mid = start + n * (seg + gap), full = n < p.ammo, justSpent = n === p.ammo ? f.spent : 0;
      ctx.beginPath();
      ctx.arc(0, 0, rr + justSpent * 7, mid - seg / 2, mid + seg / 2);
      ctx.lineWidth = full ? 6.5 : 2.5;
      ctx.strokeStyle = f.empty > 0 ? COLORS[RED] : color;
      ctx.globalAlpha = full ? 1 : Math.max(0.3, justSpent, f.empty);
      ctx.stroke();
      if (full) {
        ctx.lineWidth = 2.6;
        ctx.strokeStyle = '#fff';
        ctx.globalAlpha = 0.85;
        ctx.stroke();
      }
    }
    world();

    if (f.muzzle > 0) {
      ctx.globalCompositeOperation = 'lighter';
      const mc = Math.cos(f.muzzleAngle), ms = Math.sin(f.muzzleAngle), m = f.muzzle;
      const mx = x + mc * 32, my = y + ms * 32;
      glow(i, mx, my, 40 + 46 * m, m);
      glow(WHITE, mx, my, 15 + 14 * m, m);
      // Three petals: long one forward, short ones to the sides.
      streak(i, mx + mc * 48 * m, my + ms * 48 * m, mc, ms, 52, 40 * m, m);
      for (let side = -1; side <= 1; side += 2) {
        const dx = mc * 0.5 - ms * 0.866 * side, dy = ms * 0.5 + mc * 0.866 * side;
        streak(i, mx + dx * 27 * m, my + dy * 27 * m, dx, dy, 28, 26 * m, m);
      }
      world();
    }
    ctx.globalCompositeOperation = 'source-over';
    drawCarried(p, f, x, y, dt);

    if (mine) {
      const up = y - PLAYER_RADIUS - 27;
      ctx.fillStyle = '#fff';
      ctx.globalAlpha = 0.85;
      ctx.beginPath();
      ctx.moveTo(x - 6.5, up);
      ctx.lineTo(x + 6.5, up);
      ctx.lineTo(x, up + 7.5);
      ctx.fill();
      text('YOU', x, up - 13, 16, '#fff', youTag * 2, 2);
    }
  }

  // ---- pickups -----------------------------------------------------------------
  /** Line icons, drawn around the origin about 20 px wide in the current stroke style. */
  function icon(kind) {
    ctx.beginPath();
    if (kind === 'shield') {
      ctx.moveTo(0, -10); ctx.lineTo(8, -7); ctx.lineTo(8, 0);
      ctx.quadraticCurveTo(7, 7, 0, 11); ctx.quadraticCurveTo(-7, 7, -8, 0);
      ctx.lineTo(-8, -7); ctx.closePath();
    } else if (kind === 'triple') {
      for (const a of [-0.5, 0, 0.5]) { ctx.moveTo(-11 + 6 * Math.cos(a), 6 * Math.sin(a)); ctx.lineTo(-11 + 22 * Math.cos(a), 22 * Math.sin(a)); }
    } else if (kind === 'bounce') {
      ctx.moveTo(-10, -8); ctx.lineTo(-3, 6); ctx.lineTo(4, -5); ctx.lineTo(10, 6);
      ctx.moveTo(-10, 10); ctx.lineTo(10, 10);
    } else {
      for (let i = 0; i <= 40; i++) {
        const t = i / 40 * TAU, d = 1 + Math.sin(t) ** 2;
        ctx.lineTo(11 * Math.cos(t) / d, 15 * Math.sin(t) * Math.cos(t) / d);
      }
      ctx.closePath();
    }
    ctx.stroke();
  }

  let pickupAge = 0, pickupKey = '';

  function drawPickup(view, dt) {
    const q = view.state.pickup;
    if (!q) { pickupKey = ''; return; }
    const key = `${q.type}${q.x},${q.y}`;
    if (key !== pickupKey) { pickupKey = key; pickupAge = 0; }
    pickupAge += dt;
    const c = PICKUP_COLOR[q.type], grow = easeOut(Math.min(1, pickupAge / 0.3));
    const y = q.y + Math.sin(pickupAge * 2.6) * 4;
    ctx.globalCompositeOperation = 'lighter';
    glow(c, q.x, y, 74 + 8 * Math.sin(pickupAge * 4), 0.5 * grow);
    ctx.globalCompositeOperation = 'source-over';
    ctx.setTransform(S * grow, 0, 0, S * grow, X + S * q.x, Y + S * y);
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = pickupAge * 0.7 + i / 6 * TAU;
      ctx.lineTo(Math.cos(a) * (PICKUP_RADIUS + 4), Math.sin(a) * (PICKUP_RADIUS + 4));
    }
    ctx.closePath();
    ctx.globalAlpha = 0.9;
    ctx.fillStyle = '#0b0e1c';
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.lineJoin = ctx.lineCap = 'round';
    ctx.strokeStyle = COLORS[c];
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2.4;
    ctx.setTransform(S * grow * 1.2, 0, 0, S * grow * 1.2, X + S * q.x, Y + S * y);
    icon(q.type);
    ctx.lineCap = 'butt';
    world();
  }

  /** What a player is carrying: a hexagon for the shield, and the power with its uses left below them. */
  function drawCarried(p, f, x, y, dt) {
    f.guard = Math.max(0, f.guard - dt * 3);
    ctx.lineJoin = ctx.lineCap = 'round';
    if (p.shield || f.guard > 0) {
      const r = PLAYER_RADIUS + 19 + (p.shield ? 0 : (1 - f.guard) * 26);
      ctx.beginPath();
      for (let i = 0; i < 6; i++) ctx.lineTo(x + Math.cos(i / 6 * TAU + 0.52) * r, y + Math.sin(i / 6 * TAU + 0.52) * r);
      ctx.closePath();
      ctx.strokeStyle = ctx.fillStyle = COLORS[PICKUP_COLOR.shield];
      ctx.globalAlpha = p.shield ? 0.1 : f.guard * 0.2;
      ctx.fill();
      ctx.lineWidth = 9;
      ctx.globalAlpha *= 2;
      ctx.stroke();
      ctx.lineWidth = 3;
      ctx.globalAlpha = p.shield ? 0.95 : f.guard;
      ctx.stroke();
    }
    if (p.power) {
      const c = COLORS[PICKUP_COLOR[p.power]], below = y + PLAYER_RADIUS + 36;
      ctx.globalAlpha = 1;
      ctx.strokeStyle = ctx.fillStyle = c;
      ctx.lineWidth = 3;
      const s = S * 1.05, left = p.power === 'endless' ? x : x - 14;
      ctx.setTransform(s, 0, 0, s, X + S * left, Y + S * below);
      icon(p.power);
      world();
      if (p.power === 'endless') {
        const w = 40 * p.powerLeft / (ENDLESS_TIME * TICK_RATE);
        ctx.fillRect(x - w / 2, below + 12, w, 3.5);
      } else {
        const max = p.power === 'triple' ? TRIPLE_SHOTS : BOUNCE_SHOTS;
        for (let n = 0; n < max; n++) {
          ctx.globalAlpha = n < p.powerLeft ? 1 : 0.25;
          ctx.fillRect(x + 4 + n * 9, below - 6, 5, 12);
        }
      }
    }
    ctx.lineCap = 'butt';
    ctx.globalAlpha = 1;
  }

  // Short-lived name of what was just picked up.
  const label = { text: '', x: 0, y: 0, color: '#fff', life: 0 };

  function drawLabel(dt) {
    if (label.life <= 0) return;
    label.life -= dt;
    text(label.text, clamp(label.x, 180, WIDTH - 180), label.y - 44 - (1.1 - label.life) * 26, 24, label.color, label.life * 2.5, 2);
  }

  // ---- bullets ---------------------------------------------------------------
  const tracked = new Map();             // bullet id -> last drawn position and streak length
  let frame = 0;

  function drawBullets(view, dt) {
    frame++;
    for (const b of view.bullets) {
      let t = tracked.get(b.id);
      if (!t) {
        // Start with only the distance already covered in front of the shooter's muzzle.
        const o = view.players[b.owner];
        const ahead = o ? (b.x - o.x) * b.dx + (b.y - o.y) * b.dy - PLAYER_RADIUS - 12 : 0;
        t = { x: b.x, y: b.y, dx: b.dx, dy: b.dy, owner: b.owner, len: clamp(ahead, 0, STREAK_LENGTH), fade: 1, frame };
        tracked.set(b.id, t);
      } else {
        if (t.dx !== b.dx || t.dy !== b.dy) t.len = 0;    // bounced: start a new streak
        t.len = Math.min(STREAK_LENGTH, t.len + Math.hypot(b.x - t.x, b.y - t.y));
        t.x = b.x; t.y = b.y; t.dx = b.dx; t.dy = b.dy;
        t.fade = 1;
        t.frame = frame;
        t.bounces = b.bounces;
      }
    }
    for (const [id, t] of tracked) {
      if (t.frame !== frame) {           // gone: let the streak collapse into where it ended
        t.fade -= dt / 0.09;
        if (t.fade <= 0) { tracked.delete(id); continue; }
      }
      const live = t.frame === frame, len = Math.max(16, t.len * t.fade);
      streak(t.owner, t.x, t.y, t.dx, t.dy, len, live ? 34 : 26 * t.fade, live ? 1 : t.fade * 0.8);
      world();
      if (live) {
        glow(t.owner, t.x, t.y, 42, 0.6);
        if (t.bounces) glow(PICKUP_COLOR.bounce, t.x, t.y, 60, 0.9);
        glow(WHITE, t.x, t.y, 13, 1);
      }
    }
  }

  // ---- arena edges -----------------------------------------------------------
  let dangerFade = 0;

  function edgeStrips(color, e, depth, alpha) {
    ctx.globalAlpha = alpha;
    const img = strips[color], w = e.r - e.l, h = e.b - e.t;
    ctx.drawImage(img, e.l, e.t, depth, h);
    ctx.setTransform(-S, 0, 0, S, X + S * e.r, Y);
    ctx.drawImage(img, 0, e.t, depth, h);
    ctx.setTransform(0, S, S, 0, X, Y + S * e.t);
    ctx.drawImage(img, 0, e.l, depth, w);
    ctx.setTransform(0, -S, S, 0, X, Y + S * e.b);
    ctx.drawImage(img, 0, e.l, depth, w);
    world();
  }

  function edgeLine(e, color, width, alpha) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.globalAlpha = alpha;
    ctx.strokeRect(e.l, e.t, e.r - e.l, e.b - e.t);
  }

  function drawEdges(view, dt) {
    const e = view.edges, st = view.state;
    const secs = st.roundTick * DT;
    ctx.lineJoin = 'miter';
    if (e.deadly) {
      dangerFade = Math.min(1, dangerFade + dt * 5);
      // Fill what the edges have closed off, but not the scoreboard below.
      const x0 = -8, y0 = -8, x1 = WIDTH + 8, y1 = HEIGHT + 8;
      ctx.globalAlpha = dangerFade;
      ctx.fillStyle = hatch;
      ctx.fillRect(x0, y0, x1 - x0, e.t - y0);
      ctx.fillRect(x0, e.b, x1 - x0, y1 - e.b);
      ctx.fillRect(x0, e.t, e.l - x0, e.b - e.t);
      ctx.fillRect(e.r, e.t, x1 - e.r, e.b - e.t);
      ctx.globalCompositeOperation = 'lighter';
      edgeStrips(RED, e, 74, 0.5 + 0.1 * Math.sin(secs * 5));
      edgeLine(e, COLORS[RED], 16, 0.25);
      ctx.globalCompositeOperation = 'source-over';
      edgeLine(e, COLORS[RED], 8, 1);
      edgeLine(e, '#ffd2c4', 2, 0.9);
      return;
    }
    dangerFade = 0;
    const warnAt = CLOSE_DELAY - CLOSE_WARNING;
    ctx.globalCompositeOperation = 'lighter';
    if ((st.phase === 'playing' || st.phase === 'roundEnd') && secs >= warnAt) {
      // Slow enough (under 2 pulses a second) to be comfortable to look at.
      const pulse = 0.5 - 0.5 * Math.cos((secs - warnAt) / CLOSE_WARNING * TAU * 5);
      edgeStrips(ORANGE, e, 90, 0.18 + 0.5 * pulse);
      edgeLine(e, COLORS[ORANGE], 16, 0.12 + 0.2 * pulse);
      ctx.globalCompositeOperation = 'source-over';
      edgeLine(e, COLORS[ORANGE], 7, 0.5 + 0.5 * pulse);
      edgeLine(e, '#ffd0a0', 2.5, 0.8);
    } else {
      edgeStrips(BLUE, e, 44, 0.2);
      edgeLine(e, SURFACE, 9, 0.16);
      edgeLine(e, SURFACE, 5, 0.3);
      edgeLine(e, '#c3ceff', 2.2, 0.95);
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  // ---- score, clock, banners ---------------------------------------------------
  const pop = [0, 0], shown = [0, 0];

  function drawScore(view, dt) {
    const st = view.state;
    if (st.phase === 'warmup') { shown[0] = shown[1] = 0; return; }
    const mid = WIDTH / 2, y0 = HEIGHT + 20;    // under the arena, out of the way of play
    for (let i = 0; i < 2; i++) {
      const side = i ? 1 : -1, n = st.scores[i];
      if (n > shown[i]) pop[i] = 1;
      shown[i] = n;
      pop[i] = Math.max(0, pop[i] - dt * 2.2);
      const x = mid + side * 118;
      const grow = 1 + 0.4 * pop[i] * pop[i];
      if (pop[i] > 0) {
        ctx.globalCompositeOperation = 'lighter';
        glow(i, x, y0 + 38, 90, pop[i] * 0.6);
        ctx.globalCompositeOperation = 'source-over';
      }
      ctx.setTransform(S * grow, 0, 0, S * grow, X + S * x, Y + S * (y0 + 38));
      text(String(n), 0, 0, 60, COLORS[i], 0.95);
      world();
      for (let k = 0; k < WINS_NEEDED; k++) {
        const on = k < n;
        ctx.globalAlpha = on ? 1 : 0.28;
        ctx.fillStyle = COLORS[i];
        ctx.fillRect(x - 38 + (i ? k : WINS_NEEDED - 1 - k) * 16, y0 + 78, 12, 5);
      }
      if (i === view.me) {
        const tx = x + side * 70;
        ctx.globalAlpha = 0.16;
        ctx.fillRect(tx - 25, y0 + 25, 50, 25);
        text('YOU', tx, y0 + 38.5, 15, COLORS[i], 1, 1.5);
      }
    }
    if (st.phase !== 'playing' && st.phase !== 'roundEnd') return;
    const remaining = CLOSE_DELAY - st.roundTick * DT;
    if (remaining > 0) {
      const soon = remaining <= CLOSE_WARNING;
      text('EDGES CLOSE IN', mid, y0 + 19, 15, soon ? '#ffb45e' : '#a9b4e6', soon ? 1 : 0.7, 1, 700);
      text(String(Math.ceil(remaining)), mid, y0 + 49, 28, soon ? '#ffb45e' : '#c9d1f5', soon ? 1 : 0.8, 0, 700);
    }
  }

  const banner = { big: '', small: '', color: '#fff', size: 0, life: 0, max: 1, punch: 0 };

  function say(big, small, color, size, life, punch = 0.5) {
    banner.big = big; banner.small = small; banner.color = color;
    banner.size = size; banner.life = banner.max = life; banner.punch = punch;
  }

  function drawBanner(view, dt) {
    if (view.state.phase === 'warmup') banner.life = 0;
    if (banner.life <= 0) return;
    banner.life -= dt;
    if (banner.life <= 0) return;
    const t = banner.max - banner.life;
    const appear = Math.min(1, t / 0.1);
    const alpha = appear * Math.min(1, banner.life / 0.22);
    const z = 1 + (calm.matches ? 0 : banner.punch * (1 - easeOut(Math.min(1, t / 0.16))));
    ctx.setTransform(S * z, 0, 0, S * z, X + S * WIDTH / 2, Y + S * TEXT_Y);
    const y = banner.small ? 14 : 0;
    if (banner.small) text(banner.small, 0, -46, 24, '#dfe5ff', alpha * 0.9, 6, 700);
    // Soft outline as a cheap glow.
    ctx.font = `800 ${banner.size}px ${FONT}`;
    const spacing = banner.size * 0.05;
    if ('letterSpacing' in ctx) ctx.letterSpacing = spacing + 'px';
    ctx.strokeStyle = banner.color;
    ctx.lineJoin = 'round';
    for (let w = 26; w >= 6; w -= 5) {
      ctx.lineWidth = w;
      ctx.globalAlpha = alpha * 0.035;
      ctx.strokeText(banner.big, spacing / 2, y);
    }
    text(banner.big, 0, y, banner.size, banner.color, alpha, spacing);
    world();
  }

  // ---- crosshair ---------------------------------------------------------------
  function drawCrosshair(view) {
    if (!view.showCursor || !view.mouse) return;
    // Ignores shake, so it stays exactly under the real pointer.
    S = scale * dpr; X = offX * dpr; Y = offY * dpr;
    world();
    const me = view.me >= 0 ? view.state.players[view.me] : null, f = me ? fx[view.me] : null;
    const { x, y } = view.mouse;
    const open = f ? f.kick * 7 : 0;
    const dry = me && me.ammo === 0;
    const a = 9 + open, b = 17 + open;
    ctx.beginPath();
    ctx.moveTo(x - b, y); ctx.lineTo(x - a, y);
    ctx.moveTo(x + a, y); ctx.lineTo(x + b, y);
    ctx.moveTo(x, y - b); ctx.lineTo(x, y - a);
    ctx.moveTo(x, y + a); ctx.lineTo(x, y + b);
    ctx.lineCap = 'round';
    ctx.globalAlpha = 0.75;
    ctx.strokeStyle = BG;
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.globalAlpha = dry ? 0.6 : 1;
    ctx.strokeStyle = f && f.empty > 0 ? COLORS[RED] : '#fff';
    ctx.lineWidth = 2.6;
    ctx.stroke();
    ctx.lineCap = 'butt';
    ctx.fillStyle = me ? COLORS[view.me] : '#fff';
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.arc(x, y, 2.6, 0, TAU);
    ctx.fill();
    if (!me) return;
    for (let n = 0; n < MAX_AMMO; n++) {
      ctx.globalAlpha = n < me.ammo ? 1 : 0.25;
      ctx.fillRect(x + (n - (MAX_AMMO - 1) / 2) * 10 - 3.5, y + 26, 7, 4);
    }
  }

  // ---- brief, soft colour wash on a hit ------------------------------------------
  const wash = { color: 0, x: 0, y: 0, a: 0 };

  function reset() {
    tracked.clear();
    for (const p of parts) p.life = Math.min(p.life, 0.08);
    for (const r of rings) r.life = 0;
    for (const f of fx) { f.count = 0; f.kick = f.muzzle = f.reload = f.empty = f.spent = 0; f.ammo = MAX_AMMO; }
    wash.a = 0;
    label.life = 0;
    dangerFade = 0;
  }

  // ---- events --------------------------------------------------------------------
  function handleEvent(ev, view) {
    const me = view ? view.me : -1;
    switch (ev.type) {
      case 'shot': {
        const f = fx[ev.player], mine = ev.player === me, a = ev.angle;
        const c = Math.cos(a), s = Math.sin(a);
        const at = view && view.players[ev.player];
        const x = (at ? at.x : ev.x - c * PLAYER_RADIUS), y = (at ? at.y : ev.y - s * PLAYER_RADIUS);
        f.kick = f.muzzle = 1;
        f.muzzleAngle = a;
        if (ev.power === 'triple') for (const side of [-1, 1]) sparks(6, ev.player, x + c * 30, y + s * 30, a + side * TRIPLE_SPREAD, 0.1, 400, 1100, 0.24, 3, 6, 0);
        sparks(mine ? 11 : 8, ev.player, x + c * 32, y + s * 32, a, 0.42, 250, 1050, 0.26, 3.2, 6, 100);
        sparks(5, ev.player, x - c * 20, y - s * 20, a + Math.PI, 0.6, 120, 420, 0.24, 2.4, 6, 0);
        for (let i = 0; i < 4; i++) {
          emit(PUFF, ev.player, x - c * 16, y - s * 16, a + Math.PI + rand(-0.5, 0.5), rand(60, 260), rand(0.25, 0.45), rand(18, 30), 5, -20);
        }
        shake(mine ? 0.3 : 0.12, -c, -s, mine ? 7 : 2.5);
        break;
      }
      case 'impact': {
        const back = ev.angle + Math.PI;
        sparks(11, ev.owner, ev.x, ev.y, back, 1.15, 120, 760, 0.36, 3, 5, 500);
        ring(ev.owner, ev.x, ev.y, 4, 34, 0.2, 3);
        emit(PUFF, WHITE, ev.x, ev.y, back, 20, 0.12, 40, 4, 0);
        emit(PUFF, ev.owner, ev.x, ev.y, back, 40, 0.3, 48, 4, 0);
        shake(0.07);
        break;
      }
      case 'land': {
        const p = view && view.players[ev.player];
        const f = fx[ev.player];
        const n = p ? Math.atan2(p.y - ev.y, p.x - ev.x) : -Math.PI / 2;   // away from the surface
        const force = clamp((ev.impact - 60) / 700, 0, 1);
        if (ev.impact > 60) {
          const count = 3 + Math.round(force * 8);
          for (let side = -1; side <= 1; side += 2) {
            const a = n + side * (Math.PI / 2 - 0.2);
            sparks(count, BLUE, ev.x, ev.y, a, 0.18, 60, 160 + 480 * force, 0.2 + 0.18 * force, 2.4, 6, 0);
            emit(PUFF, BLUE, ev.x, ev.y, a, 60 + 160 * force, 0.35, 18 + 20 * force, 5, 0);
          }
          if (force > 0.35) shake(force * (ev.player === me ? 0.26 : 0.1));
        }
        if (ev.reloaded) {
          f.reload = 1;
          if (p) ring(ev.player, p.x, p.y, PLAYER_RADIUS + 6, 56, 0.3, 3.5);
        }
        break;
      }
      case 'death': {
        const v = ev.player;
        const { x, y } = ev;
        sparks(80, v, x, y, 0, Math.PI, 160, 1500, 0.75, 4.6, 3.4, 260);
        sparks(34, v, x, y, ev.angle, 0.5, 500, 2100, 0.7, 5, 3.2, 200);     // carried along by the hit
        for (let i = 0; i < 10; i++) emit(PUFF, v, x, y, rand(0, TAU), rand(80, 480), rand(0.4, 0.8), rand(40, 80), 3, 0);
        ring(WHITE, x, y, 10, 150, 0.3, 4);
        ring(v, x, y, 14, 290, 0.55, 7);
        ring(v, x, y, 8, 95, 0.4, 3);
        wash.color = v; wash.x = x; wash.y = y; wash.a = 1;
        shake(1, Math.cos(ev.angle), Math.sin(ev.angle), 9);
        break;
      }
      case 'pickupSpawn':
        ring(PICKUP_COLOR[ev.kind], ev.x, ev.y, 70, PICKUP_RADIUS, 0.35, 3);
        break;
      case 'pickup': {
        const c = PICKUP_COLOR[ev.kind];
        sparks(22, c, ev.x, ev.y, 0, Math.PI, 120, 620, 0.45, 3.2, 5, 0);
        ring(c, ev.x, ev.y, 12, 90, 0.4, 5);
        fx[ev.player].reload = 1;
        label.text = PICKUP_NAME[ev.kind]; label.x = ev.x; label.y = ev.y; label.color = COLORS[c]; label.life = 1.1;
        break;
      }
      case 'shieldBreak':
        fx[ev.player].guard = 1;
        sparks(30, PICKUP_COLOR.shield, ev.x, ev.y, ev.angle, 1.3, 200, 1000, 0.45, 3.6, 5, 100);
        ring(PICKUP_COLOR.shield, ev.x, ev.y, 30, 130, 0.35, 5);
        shake(0.4, Math.cos(ev.angle), Math.sin(ev.angle), 6);
        break;
      case 'empty': {
        const f = fx[ev.player];
        const p = view && view.players[ev.player];
        const a = view && ev.player === me ? view.aim : 0;
        f.empty = 1;
        if (p) sparks(3, BLUE, p.x + Math.cos(a) * 32, p.y + Math.sin(a) * 32, a, 0.9, 60, 190, 0.18, 1.8, 6, 200);
        break;
      }
      case 'countdown':
        if (ev.n === 3) { reset(); youTag = 2.4; }
        say(String(ev.n), '', '#ffffff', 150, 0.6, 0.6);
        break;
      case 'roundStart':
        reset();
        youTag = Math.max(youTag, 1.1);
        say('FIRE', `ROUND ${ev.round}`, '#ffffff', 84, 0.75);
        if (view) view.state.players.forEach((p, i) => p.active && ring(i, p.x, p.y, 90, 26, 0.4, 3));
        break;
      case 'roundEnd':
        if (ev.winner < 0) say('DRAW', '', '#ffffff', 92, 0.9);
        else say(`${NAMES[ev.winner]} ${ev.match ? 'WINS' : 'SCORES'}`, '', COLORS[ev.winner], 68, ev.match ? 1.5 : 0.9);
        break;
      case 'closeWarning':
        say('EDGES CLOSING', '', '#ffb45e', 58, 1.6, 0.25);
        break;
      case 'closing':
        shake(0.35);
        break;
    }
  }

  // ---- frame ----------------------------------------------------------------------
  function draw(view, frameDt) {
    if (cssW !== Math.max(1, stage.clientWidth) || cssH !== Math.max(1, stage.clientHeight) ||
      dpr !== Math.min(MAX_DPR, window.devicePixelRatio || 1)) resize();
    const real = clamp(frameDt || 0, 0, 0.05);
    const dt = real * (view.timeScale ?? 1);      // effects follow slow motion

    placeCamera(real);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const px = Math.round(X - offX * dpr), py = Math.round(Y - offY * dpr);
    if (px || py) {
      ctx.fillStyle = BG;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(backdrop, px, py);
    world();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    drawEdges(view, real);
    if (wash.a > 0) {
      ctx.globalCompositeOperation = 'lighter';
      glow(wash.color, wash.x, wash.y, 620, wash.a * wash.a * 0.34);
      ctx.globalCompositeOperation = 'source-over';
      wash.a -= real * 2.2;
    }
    drawScore(view, real);
    drawBanner(view, real);

    drawPickup(view, dt);
    youTag = Math.max(0, youTag - real);
    // Mine last, so it is on top.
    const first = view.me === 0 ? 1 : 0;
    drawPlayer(first, view, dt, real);
    drawPlayer(1 - first, view, dt, real);

    ctx.globalCompositeOperation = 'lighter';
    drawRings(dt);
    drawParticles(dt);
    drawBullets(view, dt);
    ctx.globalCompositeOperation = 'source-over';
    drawLabel(dt);
    drawCrosshair(view);
    ctx.globalAlpha = 1;
  }

  resize();
  return { draw, handleEvent, toWorld, resize };
}
