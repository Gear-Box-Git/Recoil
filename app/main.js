// The desktop app: joins a game on the network if there is one, otherwise hosts one, in its own window.
import { BrowserWindow, Menu, app, dialog, ipcMain, screen } from 'electron';
import { get } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { start } from '../server/app.js';
import { announce, findGame } from '../server/discovery.js';
import { boundsFor, clean, gameUrl, load, save } from './settings.js';

const FIRST_PORT = 3000, LAST_PORT = 3010;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

app.commandLine.appendSwitch('disable-component-update');   // the game needs nothing from it

let win, settings, hosting = null;

// ---- window ------------------------------------------------------------------
function createWindow() {
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    width: 1280, height: 720, minWidth: 640, minHeight: 400,
    show: false, frame: false, backgroundColor: '#07080f', title: 'Recoil', icon: path.join(HERE, 'icon.png'),
    webPreferences: { preload: path.join(HERE, 'preload.cjs'), backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' },
  });
  // The window only ever shows the game page that this process chose.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('before-input-event', (e, key) => {
    if (key.type !== 'keyDown' || key.isAutoRepeat) return;
    if (key.key === 'F11' || (key.alt && key.key === 'Enter')) { e.preventDefault(); toggleFullscreen(); }
  });
  win.on('closed', () => app.quit());
}

function applyScreen() {
  const display = screen.getDisplayMatching(win.getBounds());
  const bounds = boundsFor(settings, display);
  if (settings.mode === 'fullscreen') win.setFullScreen(true);
  else {
    if (win.isFullScreen()) win.setFullScreen(false);
    if (win.isMaximized()) win.unmaximize();
    if (bounds) win.setBounds(bounds);
    else win.maximize();
  }
}

function change(input) {
  const next = clean(input, settings);
  const moved = next.mode !== settings.mode || next.size !== settings.size;
  settings = next;
  save(settingsFile(), settings);
  if (moved) applyScreen();
  win.webContents.send('settings', settings);
}

function toggleFullscreen() {
  change({ mode: settings.mode === 'fullscreen' ? 'windowed' : 'fullscreen' });
}

ipcMain.on('settings:get', (e) => { e.returnValue = settings; });
ipcMain.on('settings:set', (e, input) => change(input));
ipcMain.on('window', (e, action) => {
  if (action === 'minimize') win.minimize();
  else if (action === 'maximize') { if (win.isMaximized()) win.unmaximize(); else win.maximize(); }
  else if (action === 'quit') win.close();
});
ipcMain.handle('join', async (e, address) => {
  const url = gameUrl(address);
  if (!url) return 'That is not an invite code or an address. They look like BCDF-2345 and 192.168.1.20:3000.';
  const problem = await probe(url);
  if (problem) return `No game answered at ${url} (${problem}).`;
  // Answer the page first: opening the other game replaces it.
  setImmediate(async () => {
    await win.loadURL(url);
    stopHosting();
  });
  return null;
});

// ---- finding or hosting a game -----------------------------------------------
/** Null when a game answers at this URL, else the reason it does not. */
function probe(url) {
  return new Promise((resolve) => {
    const req = get(url, { agent: false, timeout: 3000 }, (res) => {
      let page = '';
      res.on('data', (chunk) => { page += chunk; });
      res.on('end', () => resolve(page.includes('<title>Recoil</title>') ? null : 'something else is running there'));
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', (err) => resolve(err.code ?? err.message));
  });
}

async function host() {
  for (let port = FIRST_PORT; ; port++) {
    try {
      const game = await start({ port });
      hosting = { game, beacon: announce(port) };
      return `http://localhost:${port}`;
    } catch (err) {
      if (!['EADDRINUSE', 'EACCES'].includes(err.code) || port === LAST_PORT) throw err;
    }
  }
}

function stopHosting() {
  if (!hosting) return;
  const { game, beacon } = hosting;
  hosting = null;
  try { beacon.close(); } catch { /* never opened */ }
  game.close();
}

async function findOrHost() {
  const found = process.argv.includes('--host') ? null : await findGame();
  if (found) {
    const url = `http://${found.local ? 'localhost' : found.address}:${found.port}`;
    const problem = await probe(url);
    if (!problem) return url;
    dialog.showMessageBox(win, { type: 'warning', title: 'Recoil', message: `Found a game at ${url} but could not connect.`,
      detail: `On that computer, allow Recoil through the Windows firewall, then start this again. (${problem})` });
  }
  return host();
}

app.whenReady().then(async () => {
  settings = load(settingsFile());
  createWindow();
  await win.loadFile(path.join(HERE, 'splash.html'));
  win.show();
  applyScreen();
  await win.loadURL(await findOrHost());
}).catch((err) => {
  if (win?.isDestroyed()) return;                    // closed while still starting
  dialog.showErrorBox('Recoil could not start', String(err.message));
  app.quit();
});
app.on('window-all-closed', () => app.quit());
