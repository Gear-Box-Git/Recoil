// Connection to the server plus client-side prediction.
//
// The client runs the same simulation slightly ahead of the server, so your own shots take
// effect on the frame you click and still reach the server before the tick they belong to.
// Every snapshot replaces the past; the ticks since then are replayed on top of it.
import { BULLET_SPEED, DT, TICK_RATE, createState, step, timeScale } from '/shared/game.js';

const SAFETY_TICKS = 4;        // extra lead on top of the round trip
const LOST_AFTER = 2500;       // silence from the server that counts as a dead connection, ms
const FRIEND_PATIENCE = 40000; // reaching someone over the internet takes longer; the link gives up by itself, ms
const RESYNC_TICKS = 30;       // clock error beyond which we jump instead of easing
const EASE_RATE = 18;          // how fast corrections to drawn positions fade, 1/s
const TELEPORT = 220;          // corrections larger than this are not smoothed

export const SERVER_URL = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;

export function createNet({ onEvent, onLobby, onWelcome, onStatus }) {
  let link = null, up = false, heard = 0, retry;
  let openLink = openSocket;             // how to reach the game: this page's server, or a friend's
  let me = -1, seq = 0, rtt = 0.01;
  let base = null, fresh = false;        // newest snapshot, and whether it still needs replaying
  let clock = 0;                         // the tick we should be showing, fractional
  let shown = 0;                         // newest tick whose predicted events were played
  let pending = [];                      // my shots the server has not confirmed yet
  let serverEvents = [];
  const offset = [{ x: 0, y: 0 }, { x: 0, y: 0 }];

  const net = {
    state: createState(),
    players: [{ x: 0, y: 0 }, { x: 0, y: 0 }],
    bullets: [],
    get me() { return me; },
    send,
    fire,
    update,
    use,
  };

  function openSocket({ onOpen, onMessage, onClose }) {
    const ws = new WebSocket(SERVER_URL);
    ws.onopen = onOpen;
    ws.onclose = onClose;
    ws.onmessage = (e) => onMessage(e.data);
    return { send: (text) => ws.send(text), close: () => ws.close() };
  }

  function connect() {
    const mine = {};                                   // a dropped link may still report things: ignore those
    const ifCurrent = (run) => (arg) => { if (link === mine) run(arg); };
    link = mine;
    heard = performance.now() + (openLink === openSocket ? 0 : FRIEND_PATIENCE);
    Object.assign(mine, openLink({
      onOpen: ifCurrent(() => { up = true; heard = performance.now(); onStatus(true); ping(); }),
      onMessage: ifCurrent((text) => { heard = performance.now(); receive(JSON.parse(text)); }),
      onClose: ifCurrent(lost),
    }));
  }

  function drop() {
    const old = link;
    link = null;
    up = false;
    base = null;
    clearTimeout(retry);
    old?.close?.();                                    // may take minutes when the network is dead
    onStatus(false);
  }

  function lost() {
    drop();
    if (!link) retry = setTimeout(connect, 1000);        // unless closing it already led somewhere else
  }

  /** Switch to the game behind `open`, or back to this page's own server with null. */
  function use(open) {
    openLink = open ?? openSocket;
    drop();
    connect();
  }

  function heartbeat() {
    if (link && performance.now() - heard > LOST_AFTER) lost();
    else ping();
  }

  function send(msg) { if (up) link.send(JSON.stringify(msg)); }
  function ping() { send({ t: 'ping', c: performance.now() }); }

  function receive(msg) {
    if (msg.t === 'snap') {
      if (!base) clock = msg.s.tick - 2 * RESYNC_TICKS;    // forces a jump
      if (!base || msg.s.tick > base.tick) {               // over the internet they can arrive out of order
        base = msg.s;
        fresh = true;
      }
      if (!document.hidden) serverEvents.push(...msg.e);
    } else if (msg.t === 'pong') {
      const sample = (performance.now() - msg.c) / 1000;
      rtt += (Math.min(sample, 0.25) - rtt) * (sample > rtt ? 0.3 : 0.1);
    } else if (msg.t === 'welcome') {
      me = msg.id;
      seq = 0;
      pending = [];
      base = null;
      onWelcome(msg);
    } else if (msg.t === 'lobby') onLobby(msg);
  }

  function lead() { return rtt * TICK_RATE + SAFETY_TICKS; }

  /** Shoot on the next simulated tick. */
  function fire(angle) {
    const shot = { player: me, seq: ++seq, tick: net.state.tick + 1, angle };
    pending.push(shot);
    send({ t: 'fire', seq: shot.seq, tick: shot.tick, angle });
  }

  function advance(state, target, events) {
    while (state.tick < target) {
      const tick = state.tick + 1;
      const shots = me < 0 ? [] : pending.filter((s) => s.tick <= tick && s.seq > state.players[me].lastSeq);
      step(state, shots, tick > shown ? events : null, true);
    }
  }

  /** Runs once per drawn frame. */
  function update(dt) {
    if (!base) return;
    clock += dt * TICK_RATE;
    if (fresh) {
      // Once per frame, against the newest snapshot only: after a stall the stale ones arrive in a burst.
      const error = base.tick + lead() - clock;
      if (Math.abs(error) > RESYNC_TICKS) { clock += error; shown = base.tick; }
      else clock += error * 0.15;
    }
    const target = Math.max(Math.floor(clock), shown);
    const events = [];
    if (fresh) {
      fresh = false;
      const old = net.state;
      net.state = structuredClone(base);
      if (me >= 0) pending = pending.filter((s) => s.seq > base.players[me].lastSeq);
      advance(net.state, target, events);
      // Whatever the server changed about the past shows up as a position error: fade it out.
      const comparable = target - old.tick >= 0 && target - old.tick < RESYNC_TICKS;
      if (comparable) advance(old, target, null);
      net.state.players.forEach((p, i) => {
        const q = old.players[i], o = offset[i];
        o.x += q.x - p.x;
        o.y += q.y - p.y;
        const same = comparable && old.round === net.state.round && p.active && q.active && p.alive;
        if (!same || Math.hypot(o.x, o.y) > TELEPORT) o.x = o.y = 0;
      });
    } else advance(net.state, target, events);
    shown = target;

    // Draw between ticks by running the current velocities forward by the leftover fraction.
    const { state } = net;
    const ahead = Math.min(1, Math.max(0, clock - state.tick)) * DT * timeScale(state);
    const fade = Math.exp(-EASE_RATE * dt);
    state.players.forEach((p, i) => {
      const o = offset[i];
      o.x *= fade;
      o.y *= fade;
      net.players[i].x = p.x + p.vx * ahead + o.x;
      net.players[i].y = p.y + p.vy * ahead + o.y;
    });
    net.bullets = state.bullets.map((b) => ({
      ...b, x: b.x + b.dx * BULLET_SPEED * ahead, y: b.y + b.dy * BULLET_SPEED * ahead }));

    // My own shots, impacts and landings play from the prediction, everything else from the server.
    for (const e of events) if (isMine(e)) onEvent(e);
    for (const e of serverEvents) if (!isMine(e)) onEvent(e);
    serverEvents = [];
  }

  function isMine(e) {
    return me >= 0 && ((e.type === 'shot' || e.type === 'land') && e.player === me || e.type === 'impact' && e.owner === me);
  }

  connect();
  setInterval(heartbeat, 250);
  return net;
}
