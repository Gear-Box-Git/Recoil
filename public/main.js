import { canShoot, edgesAt, timeScale } from '/shared/game.js';
import { createAudio } from './audio.js';
import { SERVER_URL, createNet } from './net.js';
import { createOnline } from './online.js';
import { createPointer } from './pointer.js';
import { createRenderer } from './render.js';
import { createSettings } from './settings.js';

const CLICK_BUFFER = 0.12;     // a click this long before you can shoot still counts, seconds
const NAMES = ['CYAN', 'MAGENTA'];
const COLORS = ['var(--cyan)', 'var(--pink)'];

const $ = (id) => document.getElementById(id);
const canvas = $('arena');
const renderer = createRenderer(canvas);
const audio = createAudio();

let connected = false, joined = false, left = false, urls = [];
let lobby = { connected: [false, false], ready: [false, false], rematch: [false, false] };
let clickAt = -Infinity;
let escAt = -Infinity;
let mouseFreed = false;        // the player left with Esc or switched windows

const settings = createSettings({ onToggle: () => { mouseFreed = false; refresh(); } });
const pointer = createPointer(canvas, {
  sensitivity: () => settings.sensitivity,
  onLost() {
    mouseFreed = true;
    if (document.hasFocus()) {                     // Esc: some browsers then also deliver the key press, some do not
      escAt = performance.now();
      settings.open();
    }
    refresh();
  },
});

const view = { state: null, me: -1, now: 0, aim: 0, mouse: { x: 0, y: 0 }, players: [], bullets: [],
  edges: null, timeScale: 1, showCursor: false };

const net = createNet({
  onEvent(ev) {
    renderer.handleEvent(ev, view);
    audio.play(ev, net.me);
  },
  onWelcome(msg) {
    urls = msg.urls;
    left = false;
    if (joined) net.send({ t: 'ready' });      // reconnected, or a watcher who got a seat
    refresh();
  },
  onLobby(msg) {
    const foe = 1 - net.me;
    if (net.me >= 0 && lobby.connected[foe] && !msg.connected[foe] && lobby.ready[foe]) left = true;
    if (msg.connected[foe]) left = false;
    lobby = msg;
    refresh();
  },
  onStatus(up) { connected = up; refresh(); },
});

const online = createOnline({ net, serverUrl: SERVER_URL, onChange: refresh, onReturn() { joined = left = false; settings.close(); } });

// ---- screens around the arena ----------------------------------------------
let screenKey = '', holding = false;

function show(id, text) {
  const el = $(id);
  el.hidden = !text;
  if (text) el.textContent = text;
}

function refresh() {
  const { phase, winner, scores } = net.state;
  const me = net.me, foe = 1 - me;
  const over = connected && phase === 'matchOver' && (joined || me < 0);
  const watching = me < 0 && joined;
  const link = urls[0] ?? location.origin;
  const where = online.code ? `with code ${online.code}` : `at ${link}`;

  $('start').hidden = joined;
  $('play').disabled = !connected;
  $('play').textContent = connected && me < 0 ? 'Watch' : 'Play';
  $('lobby').textContent = !connected ? 'Connecting to the game...'
    : me < 0 ? 'Two players are already in. You can watch until a spot opens.'
    : lobby.ready[foe] ? 'Your opponent is ready.'
    : lobby.connected[foe] ? 'Your opponent is here.' : 'Waiting for an opponent to join.';
  $('share').hidden = !connected || online.isGuest || me < 0 || lobby.connected[foe];
  online.render(connected && me >= 0 && !lobby.connected[foe]);
  $('share').querySelector('code').textContent = link;

  $('over').hidden = !over || !joined;
  if (over) {
    $('winner').textContent = me < 0 ? `${NAMES[winner]} WINS` : winner === me ? 'YOU WIN' : 'YOU LOSE';
    $('winner').style.color = COLORS[winner];
    $('final').textContent = `${NAMES[0]} ${scores[0]} : ${scores[1]} ${NAMES[1]}`;
    $('rematch').hidden = me < 0;
    $('rematch').disabled = me >= 0 && lobby.rematch[me];
    $('rematchNote').textContent = me < 0 ? '' : lobby.rematch[me] ? 'Waiting for your opponent...'
      : lobby.rematch[foe] ? 'Your opponent wants a rematch.' : '';
  }

  const waiting = joined && me >= 0 && phase === 'warmup';
  show('banner', !joined ? '' : !connected ? 'Connection lost. Reconnecting...'
    : waiting && left ? `Opponent left. They can rejoin ${where}`
    : waiting && lobby.connected[foe] ? 'Opponent is on the start screen. Practise while you wait.'
    : waiting ? `Practise while you wait. Opponent joins ${where}`
    : watching && phase === 'warmup' ? 'Watching. Waiting for a match to start.'
    : mouseFreed && !settings.isOpen && settings.lockMouse && !over && !watching ? 'Click to keep the mouse in the game.' : '');

  const playing = joined && connected && !over && !watching;
  view.showCursor = playing && !settings.isOpen;
  document.body.classList.toggle('playing', view.showCursor);
  const hold = view.showCursor && settings.lockMouse && !mouseFreed;
  if (hold !== holding) { holding = hold; pointer.capture(hold); }
}

function join() {
  if (joined || !connected) return;
  joined = true;
  audio.unlock();
  net.send({ t: 'ready' });
  document.activeElement?.blur();
  refresh();
}

function rematch() {
  if (joined && net.state.phase === 'matchOver') net.send({ t: 'rematch' });
}

// ---- input -------------------------------------------------------------------
$('play').addEventListener('click', join);
$('rematch').addEventListener('click', rematch);
addEventListener('pointerdown', (e) => {
  audio.unlock();
  if (e.button !== 0 || e.target !== canvas || !joined || net.me < 0) return;
  e.preventDefault();
  if (mouseFreed || (holding && !pointer.captured)) { mouseFreed = holding = false; refresh(); }
  clickAt = performance.now();
  trackAim();
  const p = net.state.players[net.me];
  if (net.state.phase === 'playing' && p.alive && p.ammo === 0) {
    const ev = { type: 'empty', player: net.me, x: p.x, y: p.y };
    renderer.handleEvent(ev, view);
    audio.play(ev, net.me);
  }
  tryFire();
});
addEventListener('contextmenu', (e) => { if (e.target === canvas) e.preventDefault(); });
addEventListener('keydown', (e) => {
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.target.id === 'address') return;
  audio.unlock();
  if (e.code === 'KeyR') rematch();
  else if (e.code === 'KeyM') audio.toggleMute();
  else if (e.code === 'KeyF') settings.toggleFullscreen();
  else if (e.code === 'Escape' && performance.now() - escAt > 300) {
    if (settings.isOpen) settings.close();
    else settings.open();
  }
});

function trackAim() {
  view.mouse = renderer.toWorld(pointer.x, pointer.y);
  if (net.me < 0) return;
  const p = net.players[net.me];
  view.aim = Math.atan2(view.mouse.y - p.y, view.mouse.x - p.x);
}

function tryFire() {
  if (net.me < 0 || (performance.now() - clickAt) / 1000 > CLICK_BUFFER) return;
  if (!canShoot(net.state, net.state.players[net.me])) return;
  clickAt = -Infinity;
  net.fire(view.aim);
}

// ---- frame loop ----------------------------------------------------------------
let last = performance.now(), aimSent = 0;

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.25, Math.max(0, (now - last) / 1000));
  last = now;

  view.me = net.me;
  view.now = now / 1000;
  net.update(dt);
  view.state = net.state;
  view.players = net.players;
  view.bullets = net.bullets;
  view.edges = edgesAt(net.state);
  view.timeScale = timeScale(net.state);
  trackAim();
  tryFire();
  if (joined && net.me >= 0 && now - aimSent > 15) {
    aimSent = now;
    net.send({ t: 'aim', a: view.aim });
  }

  const key = `${net.state.phase} ${net.me} ${net.state.scores}`;
  if (key !== screenKey) { screenKey = key; refresh(); }
  renderer.draw(view, dt);
}
view.state = net.state;
view.players = net.players;
requestAnimationFrame(frame);
