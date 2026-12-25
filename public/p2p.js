// Internet play: a direct WebRTC link between two copies of the game.
//
// The host's page gets an invite code and passes everything its guest sends to its own game server,
// so to that server a guest looks like any other player. The guest's page talks to the link instead
// of a WebSocket. Two public services help the players find each other, then drop out:
export const SIGNAL_URL = 'wss://0.peerjs.com/peerjs?key=peerjs';                                   // swaps the connection details
export const ICE_SERVERS = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];   // tells a player their public address
// Some mobile and office networks block direct links. A TURN relay added to ICE_SERVERS would cover those.

const PREFIX = 'recoil-';
const ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ23456789';      // no vowels, so codes never spell words
const CONNECT_TIMEOUT = 15000;
const SILENCE = 2500;                    // a guest who says nothing for this long is gone, ms
const SIGNAL_BEAT = 5000;
const SIGNAL_RETRY = 3000;
const BACKED_UP = 16 * 1024;             // unsent bytes above which droppable messages are skipped

export const PROBLEMS = {
  signal: 'Could not reach the invite service. Check your internet connection, or try again later.',
  code: 'No game with that code. Check it, and that your friend still has Recoil open.',
  busy: 'Someone else is already playing in that game.',
  version: 'You two have different versions of Recoil. Both need the same one.',
  blocked: 'Found your friend, but one of your networks blocks direct connections. Try another network, such as a phone hotspot.',
  lost: 'The connection to your friend was lost.',
};

// ---- codes ---------------------------------------------------------------------
export function randomText(length) {
  let text = '';
  while (text.length < length) {
    const [byte] = crypto.getRandomValues(new Uint8Array(1));
    if (byte < 252) text += ALPHABET[byte % 28];      // 252 = 9 * 28, so every letter is equally likely
  }
  return text;
}

export function newCode() { return `${randomText(4)}-${randomText(4)}`; }

/** "bcdf 2345" -> "BCDF-2345", or null when it is not an invite code. */
export function parseCode(text) {
  const m = new RegExp(`^\\s*([${ALPHABET}]{4})[\\s-]?([${ALPHABET}]{4})\\s*$`, 'i').exec(text);
  return m && `${m[1]}-${m[2]}`.toUpperCase();
}

/** Short hash of the rules. Both players simulate the match, so both need identical ones. */
export function fingerprint(source) {
  let hash = 0x811c9dc5;
  for (const char of source.replace(/\r\n/g, '\n')) hash = Math.imul(hash ^ char.codePointAt(0), 0x01000193) >>> 0;
  return hash.toString(16);
}

let rules;
function loadRules() {
  rules ??= fetch('/shared/game.js').then((res) => res.text()).then(fingerprint);
  rules.catch(() => { rules = null; });
  return rules;
}

/** Snapshots, aim and pings are outdated by the next one: better lost than late. */
export function isDroppable(text) {
  const msg = JSON.parse(text);
  return msg.t === 'aim' || msg.t === 'ping' || msg.t === 'pong' || (msg.t === 'snap' && msg.e.length === 0);
}

// ---- the invite service --------------------------------------------------------
function openSignal(id, token, { onOpen, onMessage, onClose }) {
  const ws = new WebSocket(`${SIGNAL_URL}&id=${id}&token=${token}`);
  let done = false;
  const beat = setInterval(() => send({ type: 'HEARTBEAT' }), SIGNAL_BEAT);
  function send(msg) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg)); }
  function close() { done = true; clearInterval(beat); ws.close(); }
  function fail(reason) { if (!done) { close(); onClose(reason); } }
  ws.onclose = () => fail('signal');
  ws.onmessage = (e) => {
    if (done) return;
    const msg = JSON.parse(e.data);
    if (msg.type === 'OPEN') onOpen?.();
    else if (msg.type === 'ID-TAKEN') fail('taken');
    else if (msg.type === 'ERROR') fail('signal');
    else onMessage(msg);
  };
  return { send, close };
}

// ---- the direct link -------------------------------------------------------------
/** One side of a link. `signal(payload)` sends to the other side's accept(). */
function createLink({ signal, onOpen, onMessage, onClose }) {
  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
  const sure = pc.createDataChannel('sure', { negotiated: true, id: 0 });
  const fast = pc.createDataChannel('fast', { negotiated: true, id: 1, ordered: false, maxRetransmits: 0 });
  let opened = false, closed = false, work = Promise.resolve();
  const timer = setTimeout(close, CONNECT_TIMEOUT, 'blocked');

  const inOrder = (task) => { work = work.then(() => closed || task()).catch(() => close('blocked')); };
  const describe = async () => {
    await pc.setLocalDescription();
    signal({ sdp: pc.localDescription.toJSON() });
  };
  function close(reason = 'lost') {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    pc.close();
    onClose(reason);
  }

  pc.onicecandidate = (e) => { if (e.candidate) signal({ candidate: e.candidate.toJSON() }); };
  pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') close(opened ? 'lost' : 'blocked'); };
  for (const channel of [sure, fast]) {
    channel.onopen = () => {
      if (opened || closed || sure.readyState !== 'open' || fast.readyState !== 'open') return;
      opened = true;
      clearTimeout(timer);
      onOpen();
    };
    channel.onclose = () => close();
    channel.onmessage = (e) => { if (!closed) onMessage(e.data); };
  }

  return {
    close,
    offer() { inOrder(describe); },
    accept({ sdp, candidate }) {
      inOrder(async () => {
        if (sdp) {
          await pc.setRemoteDescription(sdp);
          if (sdp.type === 'offer') await describe();
        } else if (candidate) await pc.addIceCandidate(candidate);
      });
    },
    send(text) {
      const droppable = isDroppable(text);
      const channel = droppable ? fast : sure;
      if (channel.readyState !== 'open' || (droppable && channel.bufferedAmount > BACKED_UP)) return;
      channel.send(text);
    },
  };
}

// ---- host ------------------------------------------------------------------------
/** Keeps an invite open until the page closes. onChange({ code, up }) runs whenever either changes. */
export function openInvite({ serverUrl, onChange }) {
  const token = randomText(12);
  let code = newCode(), version, signal, guest = null;

  function prepare() {
    loadRules().then((v) => { version = v; listen(); }, () => setTimeout(prepare, SIGNAL_RETRY));
  }

  function listen() {
    signal = openSignal(PREFIX + code, token, {
      onOpen() { onChange({ code, up: true }); },
      onMessage: receive,
      onClose(reason) {
        if (reason === 'taken') code = newCode();
        onChange({ code, up: false });
        setTimeout(listen, reason === 'taken' ? 0 : SIGNAL_RETRY);
      },
    });
  }

  function receive({ type, src, payload }) {
    if (!payload) return;
    if (type === 'CANDIDATE' && guest?.src === src && guest.attempt === payload.attempt) guest.link.accept(payload);
    if (type !== 'OFFER') return;
    const reply = (kind, body) => signal.send({ type: kind, dst: src, payload: { attempt: payload.attempt, ...body } });
    if (payload.version !== version) return reply('ANSWER', { error: 'version' });
    if (guest && guest.src !== src) return reply('ANSWER', { error: 'busy' });
    guest?.link.close();                   // the same player, back after losing the connection
    const mine = guest = { src, attempt: payload.attempt, link: createGuest(reply, () => { if (guest === mine) guest = null; }) };
    guest.link.accept(payload);
  }

  /** A link whose messages go to and from a seat on this computer's game server. */
  function createGuest(reply, onGone) {
    let ws, watch, heard;
    const link = createLink({
      signal: (body) => reply(body.sdp ? 'ANSWER' : 'CANDIDATE', body),
      onOpen() {
        ws = new WebSocket(serverUrl);
        ws.onmessage = (e) => link.send(e.data);
        ws.onclose = () => link.close();
        heard = performance.now();
        watch = setInterval(() => { if (performance.now() - heard > SILENCE) link.close(); }, 500);
      },
      onMessage(text) {
        heard = performance.now();
        if (ws?.readyState === WebSocket.OPEN) ws.send(text);
      },
      onClose() {
        clearInterval(watch);
        ws?.close();
        onGone();
      },
    });
    return link;
  }

  prepare();
}

// ---- guest -----------------------------------------------------------------------
/** Returns an opener for net.use(): every call makes one attempt to reach the host of `code`. */
export function guestOf(code) {
  const id = `${PREFIX}guest-${randomText(12)}`, token = randomText(12);
  let attempt = 0;

  return ({ onOpen, onMessage, onClose }) => {
    const current = ++attempt, dst = PREFIX + code;
    let link = null, signal = null, over = false;
    const timer = setTimeout(finish, CONNECT_TIMEOUT, 'signal');      // until the invite service answers

    function finish(reason) {
      if (over) return;
      over = true;
      clearTimeout(timer);
      signal?.close();
      link?.close();
      onClose(reason);
    }

    loadRules().then((version) => {
      if (over) return;
      signal = openSignal(id, token, {
        onOpen() {
          clearTimeout(timer);
          link = createLink({
            signal: (body) => signal.send({ type: body.sdp ? 'OFFER' : 'CANDIDATE', dst, payload: { attempt: current, version, ...body } }),
            onOpen() { signal.close(); onOpen(); },
            onMessage,
            onClose: finish,
          });
          link.offer();
        },
        onMessage({ type, src, payload }) {
          if (src !== dst) return;
          if (type === 'EXPIRE' || type === 'LEAVE') finish('code');
          else if (payload?.attempt !== current) return;
          else if (payload.error) finish(payload.error in PROBLEMS ? payload.error : 'lost');
          else link.accept(payload);
        },
        onClose: () => finish('signal'),
      });
    }, () => finish('lost'));

    return { send: (text) => link?.send(text), close: () => finish('lost') };
  };
}
