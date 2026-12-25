// Internet play: a direct WebRTC link between two copies of the game.
//
// The host's page gets an invite code and passes everything its guest sends to its own game server,
// so to that server a guest looks like any other player. The guest's page talks to the link instead
// of a WebSocket. Two free public services help the players find each other and carry no game traffic:
export const SIGNAL = {};                // PeerJS client options; empty means the public PeerJS cloud, which swaps the connection details
export const ICE_SERVERS = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];   // tells a player their public address
// Some mobile and office networks block direct links. A TURN relay added to ICE_SERVERS would cover those.

const PREFIX = 'recoil-';
const ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ23456789';      // no vowels, so codes never spell words
const FAST_CHANNEL = 100;                // both sides open it under this number, so it needs no handshake
const CONNECT_TIMEOUT = 15000;
const SILENCE = 2500;                    // a guest who says nothing for this long is gone, ms
const SIGNAL_RETRY = 3000;
const REFUSAL_TIME = 1000;               // for the reason to arrive before the link closes, ms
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

let library;
/** The PeerJS client is only loaded, and its service only contacted, once someone wants to play over the internet. */
async function openPeer(id) {
  library ??= import('/vendor/peerjs-1.5.5.min.js');
  await library;
  return new window.Peer(id, { ...SIGNAL, debug: 0, config: { iceServers: ICE_SERVERS } });
}

// ---- the direct link -------------------------------------------------------------
/** Wraps a PeerJS connection and adds a second channel on which late messages are dropped instead of waited for. */
function createLink(conn, { onOpen, onMessage, onClose }) {
  let fast = null, opened = false, closed = false;
  const timer = setTimeout(close, CONNECT_TIMEOUT, 'blocked');
  const receive = (text) => { if (!closed && typeof text === 'string') onMessage(text); };

  function close(reason = 'lost') {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    conn.close();
    onClose(reason);
  }

  conn.on('open', () => {
    if (closed) return;
    fast = conn.peerConnection.createDataChannel('fast', { negotiated: true, id: FAST_CHANNEL, ordered: false, maxRetransmits: 0 });
    fast.onmessage = (e) => receive(e.data);
    opened = true;
    clearTimeout(timer);
    onOpen();
  });
  conn.on('data', receive);
  conn.on('close', () => close(opened ? 'lost' : 'blocked'));
  conn.on('error', () => close(opened ? 'lost' : 'blocked'));

  return {
    close,
    send(text) {
      if (closed || !opened) return;
      if (!isDroppable(text) || fast.readyState === 'connecting') conn.send(text);
      else if (fast.readyState === 'open' && fast.bufferedAmount <= BACKED_UP) fast.send(text);
    },
  };
}

// ---- host ------------------------------------------------------------------------
/** Keeps an invite open until the page closes. onChange({ code, up }) runs whenever either changes. */
export function openInvite({ serverUrl, onChange }) {
  let code = newCode(), used = false, version, peer, guest = null;

  async function listen() {
    try {
      version = await loadRules();
      peer = await openPeer(PREFIX + code);
    } catch { return retry(); }
    peer.on('open', () => { used = true; onChange({ code, up: true }); });
    peer.on('connection', welcome);
    peer.on('error', (err) => { if (err.type === 'unavailable-id' && !used) code = newCode(); });
    peer.on('disconnected', retry);      // from the invite service only: a guest who is already in stays in
  }

  function retry() {
    onChange({ code, up: false });
    setTimeout(() => { if (peer && !peer.destroyed) peer.reconnect(); else listen(); }, SIGNAL_RETRY);
  }

  function welcome(conn) {
    const { version: theirs, player } = conn.metadata ?? {};
    if (theirs !== version) return refuse(conn, 'version');
    if (guest && guest.player !== player) return refuse(conn, 'busy');
    guest?.link.close();                 // the same player, back after losing the connection
    const mine = guest = { player, link: seatGuest(conn, serverUrl, () => { if (guest === mine) guest = null; }) };
  }

  listen();
}

function refuse(conn, reason) {
  const link = createLink(conn, {
    onOpen() {
      link.send(JSON.stringify({ t: 'refused', reason }));
      setTimeout(link.close, REFUSAL_TIME);
    },
    onMessage() {},
    onClose() {},
  });
}

/** A link whose messages go to and from a seat on this computer's game server. */
function seatGuest(conn, serverUrl, onGone) {
  let ws, watch, heard;
  const link = createLink(conn, {
    onOpen() {
      ws = new WebSocket(serverUrl);
      ws.onmessage = (e) => link.send(e.data);
      ws.onclose = () => link.close();
      heard = performance.now();
      watch = setInterval(() => { if (performance.now() - heard > SILENCE) link.close(); }, 500);
    },
    onMessage(text) {
      heard = performance.now();
      if (ws.readyState === WebSocket.OPEN) ws.send(text);
    },
    onClose() {
      clearInterval(watch);
      ws?.close();
      onGone();
    },
  });
  return link;
}

// ---- guest -----------------------------------------------------------------------
/** Returns an opener for net.use(): every call makes one attempt to reach the host of `code`. */
export function guestOf(code) {
  const player = randomText(12);         // lets the host recognise us when we come back

  return ({ onOpen, onMessage, onClose }) => {
    let link = null, peer = null, accepted = false, over = false;
    const timer = setTimeout(finish, CONNECT_TIMEOUT, 'signal');      // until the invite service answers

    function finish(reason) {
      if (over) return;
      over = true;
      clearTimeout(timer);
      link?.close();
      peer?.destroy();
      onClose(reason);
    }

    async function start() {
      const version = await loadRules();
      const opening = await openPeer(`${PREFIX}guest-${randomText(12)}`);
      if (over) return opening.destroy();
      peer = opening;
      peer.on('error', (err) => {
        if (err.type === 'peer-unavailable') finish('code');
        else if (!link) finish('signal');
      });
      peer.on('open', () => {
        if (link) return;
        clearTimeout(timer);
        link = createLink(peer.connect(PREFIX + code, { reliable: true, serialization: 'raw', metadata: { version, player } }), {
          onOpen() {},                     // the first message tells whether the host lets us in
          onMessage(text) {
            const refusal = text.startsWith('{"t":"refused"') && JSON.parse(text).reason;
            if (refusal) return finish(refusal in PROBLEMS ? refusal : 'lost');
            if (!accepted) {
              accepted = true;
              peer.disconnect();           // the invite service has done its part
              onOpen();
            }
            onMessage(text);
          },
          onClose: finish,
        });
      });
    }

    start().catch(() => finish('signal'));
    return { send: (text) => link?.send(text), close: () => finish('lost') };
  };
}
