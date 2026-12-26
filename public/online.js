// The start screen's controls for inviting someone over the internet and for joining a game.
import { PROBLEMS, guestOf, openInvite, parseCode } from './p2p.js';

const GIVE_UP_AFTER = 8;                 // failed attempts in a row to get back into a friend's game
const app = window.recoilApp ?? null;
const $ = (id) => document.getElementById(id);

export function createOnline({ net, serverUrl, onChange, onReturn }) {
  let invite = null;                     // { code, up } once the player asked for a code
  let friend = null;                     // { code, connected, failures } while in, or on the way to, a friend's game

  const online = {
    /** Code that leads to the current game, or null when it is only on the local network. */
    get code() { return friend?.connected ? friend.code : invite?.up ? invite.code : null; },
    get isGuest() { return friend !== null; },
    render,
  };

  function render(canShare) {
    $('invite').hidden = !canShare || friend !== null;
    $('inviteOpen').hidden = invite !== null;
    $('inviteReady').hidden = !invite?.up;
    $('inviteReady').querySelector('code').textContent = invite?.code ?? '';
    $('inviteNote').textContent = !invite ? '' : invite.up ? 'Send this code to your friend. It works while Recoil is open.' : 'Getting a code...';
    $('joinForm').hidden = friend ? friend.connected : !canShare;
    $('leave').hidden = !friend;
  }

  function note(text) { $('joinNote').textContent = text; }

  function joinFriend(code) {
    friend = { code, connected: false, failures: 0 };
    note('Connecting to your friend...');
    const open = guestOf(code);
    net.use((handlers) => open({
      ...handlers,
      onOpen() {
        Object.assign(friend, { connected: true, failures: 0 });
        note('');
        handlers.onOpen();
      },
      onClose(reason) {
        if (!friend) return;
        if (friend.connected && ++friend.failures < GIVE_UP_AFTER) handlers.onClose();
        else leave(PROBLEMS[friend.connected ? 'lost' : reason]);
      },
    }));
    onChange();
  }

  /** Back to the game on this computer. */
  function leave(why = '') {
    friend = null;
    note(why);
    net.use(null);
    onReturn();
    onChange();
  }

  $('inviteOpen').addEventListener('click', () => {
    invite = { code: '', up: false };
    openInvite({
      serverUrl,
      onChange(next) {
        invite = next;
        onChange();
        if (!next.up) $('inviteNote').textContent = 'Could not reach the invite service. Trying again...';
      },
    });
    onChange();
  });
  if (app) $('address').placeholder = 'Code or address';
  $('copy').hidden = !navigator.clipboard;
  $('copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(invite.code); } catch { return; }
    $('copy').textContent = 'Copied';
    setTimeout(() => { $('copy').textContent = 'Copy'; }, 1500);
  });
  $('leave').addEventListener('click', () => leave());
  $('joinForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (friend) return;
    const text = $('address').value, code = parseCode(text);
    if (code && code === invite?.code) note('That is your own code. Your friend types it on their computer.');
    else if (code) joinFriend(code);
    else if (app) {
      note('Connecting...');
      note(await app.join(text) ?? 'Joining...');
    } else note('That is not an invite code. It looks like BCDF-2345.');
  });
  return online;
}
