// One match: who sits in which slot, incoming messages, and the authoritative state.
// A client is anything with send(text, droppable).
import { TICK_RATE, createState, enterWarmup, spawnPlayer, startMatch, step } from '../shared/game.js';

const SNAPSHOT_EVERY = 2;               // ticks
const MAX_LEAD = TICK_RATE / 2;         // how far in the future a shot may be scheduled
const MAX_PENDING = 16;

const emptySlot = () => ({ client: null, ready: false, rematch: false, shots: [], lastSeq: 0 });

export class Room {
  state = createState();
  slots = [emptySlot(), emptySlot()];
  spectators = new Set();
  waiting = new Set();                  // spectators who pressed Play
  #events = [];

  constructor(getUrls = () => []) { this.getUrls = getUrls; }

  join(client) {
    const id = this.slots.findIndex((slot) => !slot.client);
    if (id >= 0) this.slots[id].client = client;
    else this.spectators.add(client);
    this.#welcome(client, id);
    this.#sendLobby();
  }

  leave(client) {
    this.waiting.delete(client);
    if (this.spectators.delete(client)) return;
    const id = this.#slotOf(client);
    if (id < 0) return;
    this.slots[id] = emptySlot();
    this.slots[1 - id].rematch = false;
    Object.assign(this.state.players[id], { active: false, lastSeq: 0 });
    if (this.state.phase !== 'warmup') enterWarmup(this.state);

    const [next] = [...this.waiting, ...this.spectators];
    if (next) {
      this.spectators.delete(next);
      this.waiting.delete(next);
      this.slots[id].client = next;
      this.#welcome(next, id);
    }
    this.#sendLobby();
  }

  message(client, text) {
    let msg;
    try { msg = JSON.parse(text); } catch { return; }
    if (msg === null || typeof msg !== 'object') return;
    if (msg.t === 'ping') {
      if (Number.isFinite(msg.c)) client.send(JSON.stringify({ t: 'pong', c: msg.c }));
      return;
    }
    const id = this.#slotOf(client);
    if (id < 0) {
      if (msg.t === 'ready') this.#claimSeat(client);
      return;
    }
    if (msg.t === 'fire') this.#fire(this.slots[id], msg);
    else if (msg.t === 'aim') { if (Number.isFinite(msg.a)) this.state.players[id].aim = msg.a; }
    else if (msg.t === 'ready') this.#ready(id);
    else if (msg.t === 'rematch') this.#rematch(id);
  }

  step() {
    const now = this.state.tick + 1;
    const shots = [];
    this.slots.forEach(({ shots: pending }, player) => {
      while (pending.length && pending[0].tick <= now) {
        const { seq, angle } = pending.shift();
        shots.push({ player, seq, angle });
      }
    });
    step(this.state, shots, this.#events);
    if (this.state.tick % SNAPSHOT_EVERY === 0) {
      this.#broadcast({ t: 'snap', s: this.state, e: this.#events }, true);
      this.#events = [];
    }
  }

  #fire(slot, { seq, tick, angle }) {
    if (!Number.isSafeInteger(seq) || !Number.isFinite(tick) || !Number.isFinite(angle)) return;
    if (seq <= slot.lastSeq || slot.shots.length >= MAX_PENDING) return;
    slot.lastSeq = seq;
    slot.shots.push({ seq, angle, tick: Math.min(tick, this.state.tick + MAX_LEAD) });
  }

  /** Someone who pressed Play takes the seat of a tab still sitting on the start screen. */
  #claimSeat(client) {
    const id = this.slots.findIndex((slot) => !slot.ready);
    if (id < 0) { this.waiting.add(client); return; }
    const idle = this.slots[id].client;
    this.spectators.delete(client);
    this.spectators.add(idle);
    this.slots[id] = { ...emptySlot(), client };
    this.state.players[id].lastSeq = 0;
    this.#welcome(idle, -1);
    this.#welcome(client, id);
    this.#ready(id);
  }

  #ready(id) {
    if (this.slots[id].ready) return;
    this.slots[id].ready = true;
    this.state.players[id].active = true;
    spawnPlayer(this.state, id);
    if (this.slots.every((slot) => slot.ready)) startMatch(this.state);
    this.#sendLobby();
  }

  #rematch(id) {
    if (this.state.phase !== 'matchOver' || this.slots[id].rematch) return;
    this.slots[id].rematch = true;
    if (this.slots.every((slot) => slot.rematch)) {
      for (const slot of this.slots) slot.rematch = false;
      startMatch(this.state);
    }
    this.#sendLobby();
  }

  #slotOf(client) { return this.slots.findIndex((slot) => slot.client === client); }

  #welcome(client, id) {
    client.send(JSON.stringify({ t: 'welcome', id, urls: this.getUrls() }));
  }

  #sendLobby() {
    this.#broadcast({
      t: 'lobby',
      connected: this.slots.map((slot) => slot.client !== null),
      ready: this.slots.map((slot) => slot.ready),
      rematch: this.slots.map((slot) => slot.rematch),
    });
  }

  #broadcast(msg, droppable = false) {
    const clients = [...this.slots.map((slot) => slot.client), ...this.spectators].filter(Boolean);
    if (!clients.length) return;
    const text = JSON.stringify(msg);
    for (const client of clients) client.send(text, droppable);
  }
}
