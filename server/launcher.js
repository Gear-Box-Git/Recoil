// Entry point of Recoil.exe: joins a game on the network if there is one, otherwise hosts.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { get } from 'node:http';
import path from 'node:path';
import { getRawAsset } from 'node:sea';
import { ROOT, banner, start } from './app.js';
import { announce, findGame } from './discovery.js';

const FIRST_PORT = 3000, LAST_PORT = 3010;
const args = process.argv.slice(2);

/** Opens the game in its own window with Edge or Chrome, or else in the default browser. */
function openWindow(url) {
  if (args.includes('--no-window')) return;
  const { ProgramFiles, LOCALAPPDATA } = process.env;
  const x86 = process.env['ProgramFiles(x86)'];
  const browser = [
    [x86, 'Microsoft/Edge/Application/msedge.exe'], [ProgramFiles, 'Microsoft/Edge/Application/msedge.exe'],
    [ProgramFiles, 'Google/Chrome/Application/chrome.exe'], [x86, 'Google/Chrome/Application/chrome.exe'],
    [LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe'],
  ].filter(([dir]) => dir).map(([dir, file]) => path.join(dir, file)).find((file) => existsSync(file));
  const [command, params] = browser
    ? [browser, [`--app=${url}`, '--start-maximized']]
    : ['rundll32.exe', ['url.dll,FileProtocolHandler', url]];
  spawn(command, params, { detached: true, stdio: 'ignore' })
    .on('error', () => console.log(`  Open ${url} in your browser.`))
    .unref();
}

/** Null when the game answers at this URL, else the reason it does not. */
function probe(url) {
  return new Promise((resolve) => {
    const req = get(url, { agent: false, timeout: 3000 }, (res) => {
      let page = '';
      res.on('data', (chunk) => { page += chunk; });
      res.on('end', () => resolve(page.includes('<title>Recoil</title>') ? null : 'unexpected answer'));
    });
    req.on('timeout', () => req.destroy(new Error('no answer')));
    req.on('error', (err) => resolve(err.code ?? err.message));
  });
}

async function join() {
  const game = await findGame();
  if (!game) return false;
  const url = `http://${game.local ? 'localhost' : game.address}:${game.port}`;
  const problem = await probe(url);
  if (problem) {
    console.log(`  Found a game at ${url} but could not connect to it (${problem}).`);
    console.log('  On that computer, allow Recoil through the Windows firewall, then start this again.');
    console.log('  Hosting a separate game here instead.');
    return false;
  }
  console.log(`  Found a game. Joining ${url}\n\n  You can close this window.`);
  openWindow(url);
  setTimeout(() => {}, 5000);          // leave the message up for a moment, then exit
  return true;
}

async function host() {
  const load = async (file) => Buffer.from(getRawAsset(path.relative(ROOT, file).replaceAll('\\', '/')));
  for (let port = FIRST_PORT; ; port++) {
    try {
      await start({ port, load });
      announce(port);
      console.log(banner(port, 'Recoil'));
      console.log('  The other player can also just run Recoil.exe: it finds this game by itself.');
      console.log('  Keep this window open while you play: closing it ends the game.\n');
      openWindow(`http://localhost:${port}`);
      return;
    } catch (err) {
      if (!['EADDRINUSE', 'EACCES'].includes(err.code) || port === LAST_PORT) throw err;
    }
  }
}

async function main() {
  process.title = 'Recoil';
  if (!args.includes('--host')) {
    console.log('\n  RECOIL\n\n  Looking for a game on your network...');
    if (await join()) return;
  }
  await host();
}

main().catch((err) => {
  console.error(`\n  Recoil could not start: ${err.message}\n\n  This window closes in 30 seconds.`);
  setTimeout(() => process.exit(1), 30000);
});
