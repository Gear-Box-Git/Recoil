// Every sound is synthesised here from two building blocks: tone() and noise().
import { WIDTH, MAX_AMMO } from '/shared/game.js';

const VOLUME = 0.7;
const MUTE_KEY = 'recoil.muted';
const REPEAT_GAP = 0.04;      // an identical sound is dropped if it repeats within this many seconds
const SILENT = 0.0001;        // exponential ramps cannot reach 0

const num = (v, fallback) => (Number.isFinite(v) ? v : fallback);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function loadMuted() {
  try { return localStorage.getItem(MUTE_KEY) === '1'; } catch { return false; }
}
function saveMuted(muted) {
  try { localStorage.setItem(MUTE_KEY, muted ? '1' : '0'); } catch { /* storage blocked: lasts until reload */ }
}

export function createAudio() {
  let ctx = null, master = null, noiseBuffer = null;
  let muted = loadMuted();
  let unlockedAt = -Infinity;
  const lastPlayed = new Map();

  function build() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    try { ctx = new Ctx({ latencyHint: 'interactive' }); } catch { return; }

    // sounds -> compressor -> soft clipper (can never exceed full scale) -> master volume
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 8;
    comp.ratio.value = 8;
    comp.attack.value = 0.002;
    comp.release.value = 0.12;
    const clip = ctx.createWaveShaper();
    clip.curve = Float32Array.from({ length: 1025 }, (_, i) => Math.tanh((i / 512 - 1) * 1.5));
    const volume = ctx.createGain();
    volume.gain.value = muted ? 0 : VOLUME;
    comp.connect(clip).connect(volume).connect(ctx.destination);
    master = { input: comp, volume };

    noiseBuffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }

  /** One sound effect: its own volume and pan, disconnected once its last source ends. */
  function voice(level, x) {
    const now = ctx.currentTime;
    const out = ctx.createGain();
    out.gain.value = level;
    const nodes = [out];
    if (Number.isFinite(x) && ctx.createStereoPanner) {
      const pan = ctx.createStereoPanner();
      pan.pan.value = clamp((x / WIDTH) * 2 - 1, -1, 1) * 0.7;
      out.connect(pan);
      nodes.push(pan);
    }
    nodes[nodes.length - 1].connect(master.input);
    let playing = 0;

    function start(source, chain, { at = 0, dur, vol, attack = 0.002 }, offset) {
      const t = now + at, end = t + dur;
      const env = ctx.createGain();
      env.gain.setValueAtTime(SILENT, t);
      env.gain.exponentialRampToValueAtTime(vol, t + attack);
      env.gain.exponentialRampToValueAtTime(SILENT, end);
      const all = [source, ...chain, env];
      all.reduce((a, b) => a.connect(b)).connect(out);
      playing++;
      source.onended = () => {
        all.forEach((n) => n.disconnect());
        if (--playing === 0) nodes.forEach((n) => n.disconnect());
      };
      source.start(t, offset);
      source.stop(end + 0.01);
    }

    const sweep = (param, from, to, { at = 0, dur }) => {
      param.setValueAtTime(from, now + at);
      if (to !== from) param.exponentialRampToValueAtTime(to, now + at + dur);
    };

    return {
      /** Oscillator gliding from `from` to `to` Hz. Options: at, dur, vol, attack, type. */
      tone(from, to, opts) {
        const osc = ctx.createOscillator();
        osc.type = opts.type || 'sine';
        sweep(osc.frequency, from, to, opts);
        start(osc, [], opts);
      },
      /** Filtered noise, the filter gliding from `from` to `to` Hz. Options: at, dur, vol, attack, filter, q. */
      noise(from, to, opts) {
        const src = ctx.createBufferSource();
        src.buffer = noiseBuffer;
        src.loop = true;
        const filter = ctx.createBiquadFilter();
        filter.type = opts.filter || 'lowpass';
        filter.Q.value = opts.q ?? 0.7;
        sweep(filter.frequency, from, to, opts);
        start(src, [filter], opts, Math.random() * 0.9);
      },
    };
  }

  /** Plays notes (Hz) one after another. */
  function melody(v, notes, { at = 0, step, dur, vol, type = 'triangle' }) {
    notes.forEach((hz, i) => v.tone(hz, hz, { at: at + i * step, dur, vol, type, attack: 0.005 }));
  }

  const sounds = {
    shot(ev, myId) {
      const mine = myId === -1 || ev.player === myId;   // spectators hear both players in full
      const ammo = clamp(num(ev.ammo, MAX_AMMO - 1), 0, MAX_AMMO - 1);
      const pitch = 1 + (MAX_AMMO - 1 - ammo) * 0.12;
      const v = voice(mine ? 1.3 : 0.75, ev.x);
      v.noise(5200 * pitch, 700, { dur: mine ? 0.11 : 0.08, vol: 0.8, q: 1, filter: mine ? 'lowpass' : 'bandpass' });
      v.tone((mine ? 320 : 430) * pitch, (mine ? 55 : 110) * pitch, { dur: mine ? 0.16 : 0.11, vol: 0.9 });
      if (mine) v.tone(900 * pitch, 180, { dur: 0.05, vol: 0.25, type: 'square' });
    },

    impact(ev) {
      const v = voice(0.45, ev.x);
      v.noise(3800, 2200, { dur: 0.035, vol: 0.9, filter: 'bandpass', q: 1.5 });
      v.tone(1500, 700, { dur: 0.03, vol: 0.3 });
    },

    land(ev, myId) {
      const mine = myId === -1 || ev.player === myId;
      const hit = num(ev.impact, 0);
      const v = voice(mine ? 1 : 0.5, ev.x);
      if (hit > 60 || !ev.reloaded) {
        const vol = 0.15 + 0.6 * clamp(hit / 800, 0, 1);
        v.tone(150, 48, { dur: 0.13, vol });
        v.noise(700, 160, { dur: 0.08, vol: vol * 0.7 });
      }
      if (ev.reloaded) melody(v, [988, 1480], { step: 0.045, dur: 0.075, vol: 0.28 });
    },

    pickupSpawn(ev) {
      melody(voice(0.35, ev.x), [784, 1175], { step: 0.07, dur: 0.14, vol: 0.4, type: 'sine' });
    },

    pickup(ev, myId) {
      const mine = myId === -1 || ev.player === myId;
      if (mine) melody(voice(0.8, ev.x), [659, 880, 1319], { step: 0.055, dur: 0.13, vol: 0.5 });
      else melody(voice(0.5, ev.x), [523, 392], { step: 0.07, dur: 0.13, vol: 0.5 });
    },

    shieldBreak(ev) {
      const v = voice(1, ev.x);
      v.noise(6000, 1200, { dur: 0.22, vol: 0.7, filter: 'bandpass', q: 1.2 });
      v.tone(1760, 520, { dur: 0.25, vol: 0.4, type: 'triangle' });
      v.tone(200, 70, { dur: 0.18, vol: 0.7 });
    },

    empty(ev) {
      const v = voice(1.2, ev.x);
      v.noise(2600, 2600, { dur: 0.02, vol: 0.9, filter: 'bandpass', q: 3 });
      v.noise(1500, 1500, { at: 0.045, dur: 0.02, vol: 0.6, filter: 'bandpass', q: 3 });
    },

    // Long tails: this plays under the slow motion.
    death(ev) {
      const v = voice(1, ev.x);
      v.noise(7000, 90, { dur: 1.1, vol: 0.8 });
      v.tone(130, 28, { dur: 1.2, vol: 1 });
      v.tone(620, 45, { dur: 0.85, vol: 0.25, type: 'sawtooth' });
    },

    countdown() {
      melody(voice(1), [523], { step: 0, dur: 0.14, vol: 0.6 });
    },

    roundStart() {
      const v = voice(0.9);
      v.tone(1047, 1047, { dur: 0.3, vol: 0.6, type: 'triangle', attack: 0.004 });
      v.tone(1568, 1568, { dur: 0.2, vol: 0.2, attack: 0.004 });
    },

    // Waits for the first punch of the death boom to pass.
    roundEnd(ev, myId) {
      const v = voice(0.55);
      const at = 0.3;
      if (myId === -1 || (ev.winner !== 0 && ev.winner !== 1)) melody(v, [440, 440], { at, step: 0.13, dur: 0.16, vol: 0.45 });
      else if (ev.winner === myId) melody(v, [659, 988], { at, step: 0.1, dur: 0.24, vol: 0.6 });
      else melody(v, [330, 233], { at, step: 0.14, dur: 0.28, vol: 0.6 });
    },

    matchOver(ev, myId) {
      const v = voice(0.55);
      if (myId === -1 || ev.winner === myId) {
        melody(v, [523, 659, 784], { step: 0.11, dur: 0.18, vol: 0.55 });
        for (const hz of [523, 784, 1047]) melody(v, [hz], { at: 0.33, step: 0, dur: 0.75, vol: 0.35 });
      } else {
        melody(v, [440, 392, 330], { step: 0.17, dur: 0.24, vol: 0.55 });
        v.tone(262, 247, { at: 0.51, dur: 0.75, vol: 0.55, type: 'triangle', attack: 0.005 });
      }
    },

    closeWarning() {
      melody(voice(0.3), [880, 622, 880, 622, 880, 622], { step: 0.17, dur: 0.18, vol: 0.4, type: 'square' });
    },

    closing() {
      const v = voice(0.5);
      v.noise(90, 320, { dur: 2.4, vol: 0.8, attack: 0.35 });
      v.tone(62, 42, { dur: 2.4, vol: 0.5, attack: 0.25 });
      v.tone(93, 62, { dur: 1.6, vol: 0.2, attack: 0.25, type: 'triangle' });
    },
  };

  return {
    /** Call from a user gesture, as often as you like: starts (or restarts) the audio output. */
    unlock() {
      if (!ctx) build();
      if (!ctx || ctx.state === 'running') return;
      unlockedAt = performance.now();
      ctx.resume()?.catch(() => {});
    },

    play(ev, myId) {
      if (!ctx || muted || !ev || !Object.hasOwn(sounds, ev.type)) return;
      // While suspended the clock stands still and sounds would pile up, so only allow
      // them in the instant between unlock() and the output actually starting.
      if (ctx.state !== 'running' && performance.now() - unlockedAt > 250) return;
      const key = `${ev.type}|${ev.type === 'death' ? '' : ev.player ?? ev.owner}|${!!ev.reloaded}`;
      const now = ctx.currentTime;
      if (now - (lastPlayed.get(key) ?? -Infinity) < REPEAT_GAP) return;
      lastPlayed.set(key, now);
      sounds[ev.type](ev, myId);
    },

    toggleMute() {
      muted = !muted;
      saveMuted(muted);
      if (ctx) master.volume.gain.setTargetAtTime(muted ? 0 : VOLUME, ctx.currentTime, 0.01);
      return muted;
    },
  };
}
