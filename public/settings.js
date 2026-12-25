// The settings menu. In the desktop app the app stores the settings and moves the window;
// in a browser they live in localStorage and only fullscreen is available.
const KEY = 'recoil.settings';
const app = window.recoilApp ?? null;
const $ = (id) => document.getElementById(id);

export function createSettings({ onToggle }) {
  let values = { mode: 'windowed', size: 'fill', lockMouse: true, sensitivity: 1 };
  if (app) values = app.settings();
  else try { Object.assign(values, JSON.parse(localStorage.getItem(KEY))); } catch { /* first visit or storage blocked */ }

  const settings = {
    inApp: !!app,
    get lockMouse() { return values.lockMouse; },
    get sensitivity() { return values.sensitivity; },
    get isOpen() { return !$('settings').hidden; },
    open() { toggle(true); },
    close() { toggle(false); },
    toggleFullscreen,
  };

  function toggle(open) {
    if (settings.isOpen === open) return;
    $('settings').hidden = !open;
    if (open) $('resume').focus();
    else document.activeElement?.blur();
    onToggle(open);
  }

  function set(changes) {
    if (app) { app.set(changes); Object.assign(values, changes); }
    else {
      Object.assign(values, changes);
      try { localStorage.setItem(KEY, JSON.stringify(values)); } catch { /* lasts until reload */ }
    }
    render();
  }

  function setMode(mode) {
    if (app) set({ mode });
    else if (mode === 'fullscreen') document.documentElement.requestFullscreen?.().catch(() => {});
    else if (document.fullscreenElement) document.exitFullscreen();
  }

  function toggleFullscreen() { setMode(currentMode() === 'fullscreen' ? 'windowed' : 'fullscreen'); }
  function currentMode() { return app ? values.mode : document.fullscreenElement ? 'fullscreen' : 'windowed'; }

  function render() {
    const mode = currentMode();
    for (const button of $('mode').children) button.setAttribute('aria-pressed', button.value === mode);
    $('size').value = values.size;
    $('size').disabled = mode === 'fullscreen';
    $('lockMouse').checked = values.lockMouse;
    $('sensitivity').value = values.sensitivity;
    $('sensitivity').disabled = !values.lockMouse;
    $('sensitivityValue').textContent = `${Number(values.sensitivity).toFixed(1)}x`;
    document.documentElement.classList.toggle('titlebar', !!app && mode === 'windowed');
  }

  for (const el of document.querySelectorAll('[data-app]')) el.hidden = !app;
  $('mode').addEventListener('click', (e) => { if (e.target.value) setMode(e.target.value); });
  $('size').addEventListener('change', (e) => set({ size: e.target.value }));
  $('lockMouse').addEventListener('change', (e) => set({ lockMouse: e.target.checked }));
  $('sensitivity').addEventListener('input', (e) => set({ sensitivity: Number(e.target.value) }));
  $('resume').addEventListener('click', settings.close);
  for (const button of document.querySelectorAll('[data-window]')) {
    button.addEventListener('click', () => app.window(button.dataset.window));
  }
  for (const button of document.querySelectorAll('[data-settings]')) button.addEventListener('click', settings.open);
  $('joinForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('joinNote').textContent = 'Connecting...';
    $('joinNote').textContent = await app.join($('address').value) ?? 'Joining...';
  });
  app?.onChange((next) => { values = next; render(); });
  document.addEventListener('fullscreenchange', render);
  render();
  return settings;
}
