# Recoil

A 1v1 arena game for two computers, on the same network or over the internet. Shooting is the only way to move: every shot throws you the other way.

![A round in progress](docs/screenshot.png)

## Play on Windows with Recoil.exe

Nothing to install. Copy `Recoil.exe` to both computers.

1. Run it on the first computer. If the Windows firewall asks, allow it on private networks.
2. Run it on the second computer. It finds the first one by itself and joins.
3. Both click **Play**.

The first computer runs the game, so closing it there ends the match. If the second one does not find it, type the address shown on the first computer's start screen into "Or join their game", or open that address in a browser.

The exe is not code-signed, so Windows may show "Windows protected your PC": choose **More info**, then **Run anyway**. It unpacks itself on every start, which takes a few seconds.

To build it yourself (any OS, Node.js 22 or newer): `npm install`, then `npm run build:exe`. It lands in `dist/`. `npm run app` starts the app without building.

## Play over the internet

Both players need the same version of Recoil. No account, port forwarding or server of your own is needed.

1. One player clicks **Invite over the internet** and sends the code, such as `BCDF-2345`, to the other.
2. The other types it into "Or join their game" and clicks **Join**.
3. Both click **Play**. If the connection drops, the game reconnects by itself.

The game runs on the inviting player's computer, and the two computers talk directly to each other. That means:

- Two free public services help set up the connection, and carry no game traffic: the [PeerJS](https://peerjs.com) cloud server swaps the connection details, and Google's and Cloudflare's STUN servers tell each computer its public address. If PeerJS is down, codes do not work; LAN play still does.
- The two players' computers learn each other's IP address, so share codes with people you trust.
- Some mobile, office and school networks block direct connections. The game says so when that happens. Another network usually helps; a TURN relay can be added to `ICE_SERVERS` in `public/p2p.js`.

## Screen and mouse settings

Press **Esc** in a match, or **Settings** on the start screen.

- **Screen:** fullscreen, borderless or windowed, with a window size for the last two. In a browser, only fullscreen and windowed.
- **Keep mouse in the game:** on by default. The mouse cannot leave the game during a match. Esc frees it.
- **Mouse speed:** applies while the mouse is kept in the game.

## Play with Node.js

You need [Node.js](https://nodejs.org) 18 or newer on one computer. There is nothing to install.

1. On the host computer, in this folder: `npm start`
2. Host opens <http://localhost:3000>.
3. The other player opens the "Opponent" link printed in the terminal (also shown on the start screen), for example `http://192.168.1.20:3000`.
4. Both click **Play**.

If the link does not open on the second computer, check that both are on the same network and that the host's firewall allows Node.js on private networks. Guest Wi-Fi often blocks devices from reaching each other. To use another port: `npm start -- 8080`.

To try it alone, open two browser windows side by side.

## Controls

| Input | Action |
| --- | --- |
| Mouse | Aim |
| Left click | Shoot, and get pushed the opposite way |
| R | Rematch, on the winner screen |
| Esc | Settings, and frees the mouse |
| M / F | Mute / fullscreen (F11 and Alt+Enter also work in the app) |

## Rules

- One hit wins the round, unless a shield blocks it. First to 5 wins the match. If both players die on the same instant, the round is replayed.
- You have 3 shots. Touching a wall, floor or platform reloads them. A landing reloads at once; staying put, or a very short hop, takes 0.35 s, so nobody can brace against a wall and fire forever.
- After 20 seconds the edges turn deadly and close in. Platforms always stay inside them and stay safe.
- Your own bullets cannot hit you.

## Pickups

The first one appears 2 seconds into a round, and the next one 5 seconds after someone takes it. Fly through it to take it. They appear at spots about equally far from both players, and everything resets each round.

| Pickup | Effect |
| --- | --- |
| Shield (green) | Blocks one bullet. It does not save you from the closing edges. |
| Triple shot (yellow) | Your next 3 shots fire three bullets each, for one ammo. |
| Bouncing bullets (purple) | Bullets from your next 3 shots bounce off surfaces twice. |
| Endless ammo (white) | Shooting uses no ammo for 4 seconds. |

## Tuning

Gravity, recoil, bullet speed, ammo, pickups and the rest are constants at the top of [`shared/game.js`](shared/game.js). Edit, restart the server, refresh both browsers (or rebuild the exe). Screen shake is `SHAKE` at the top of `public/render.js`.

## How it works

- `shared/game.js`: rules and physics at 120 ticks per second, used by both the server and the browsers.
- `server/`: zero-dependency web and WebSocket server. It decides every hit.
- `app/`: the desktop app (Electron): its window, screen settings, and finding or hosting a game.
- `public/vendor/`: the [PeerJS](https://github.com/peers/peerjs) client (MIT licence), loaded only for internet play.
- `server/discovery.js`: the search for games on the network.
- `public/net.js`: runs your own shots immediately and reconciles with the server, so movement has no network delay.
- `public/p2p.js`, `public/online.js`: invite codes and the direct WebRTC link. The host's page passes its guest's messages to its own server.
- `public/render.js`, `public/audio.js`: drawing, effects and synthesised sound.

Run the tests with `npm test`.

## Builds and releases

GitHub Actions tests, builds and starts `Recoil.exe` on Windows for every pull request and every change to the default branch ([`build.yml`](.github/workflows/build.yml)). `Recoil.exe` and `Recoil.zip` are at the bottom of each run's page.

To publish a release: raise the version with `npm version <new version> --no-git-tag-version`, merge that, then open **Actions > Build Recoil for Windows > Run workflow** and tick **Publish a release**. Each version can be released once.
