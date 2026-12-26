// The mouse. While captured, the real cursor is held by the browser and we move our own crosshair,
// so it can never leave the game or land on a second monitor.
const INSET = 14;                         // keeps the whole crosshair visible at the borders, px
const RETRY_MS = 500, RETRIES = 4;         // browsers refuse to recapture for about a second after Esc

export function createPointer(canvas, { sensitivity, onLost }) {
  let wanted = false, tries = 0, timer;
  const pointer = {
    x: innerWidth / 2,
    y: innerHeight / 2,
    get captured() { return document.pointerLockElement === canvas; },
    /** Ask for the mouse to be held (true) or given back (false). */
    capture(on) {
      wanted = on;
      clearTimeout(timer);
      tries = 0;
      if (on) request();
      else if (pointer.captured) document.exitPointerLock();
    },
  };

  function request() {
    if (!wanted || pointer.captured || !canvas.requestPointerLock) return;
    Promise.resolve(canvas.requestPointerLock()).catch(() => {
      if (wanted && ++tries < RETRIES) timer = setTimeout(request, RETRY_MS);
    });
  }

  function follow(e) {
    if (!pointer.captured) { pointer.x = e.clientX; pointer.y = e.clientY; return; }
    const box = canvas.getBoundingClientRect(), k = sensitivity();
    pointer.x = Math.min(box.right - INSET, Math.max(box.left + INSET, pointer.x + e.movementX * k));
    pointer.y = Math.min(box.bottom - INSET, Math.max(box.top + INSET, pointer.y + e.movementY * k));
  }
  addEventListener('pointermove', follow);
  addEventListener('pointerdown', (e) => { if (!pointer.captured) follow(e); }, true);

  document.addEventListener('pointerlockchange', () => {
    if (pointer.captured && !wanted) document.exitPointerLock();   // granted after we changed our mind
    if (pointer.captured || !wanted) return;
    wanted = false;                        // Esc, or switching to another window
    onLost();
  });
  return pointer;
}
