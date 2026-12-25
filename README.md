# Recoil

A 1v1 LAN arena game. Shooting is the only way to move: every shot throws you the other way.

![A round in progress](docs/screenshot.png)

## Play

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
| M / F | Mute / fullscreen |

## Rules

- One hit wins the round. First to 5 wins the match. If both players die on the same instant, the round is replayed.
- You have 3 shots. Touching a wall, floor or platform reloads them. A landing reloads at once; staying put, or a very short hop, takes 0.35 s, so nobody can brace against a wall and fire forever.
- After 20 seconds the edges turn deadly and close in. Platforms always stay inside them and stay safe.
- Your own bullets cannot hit you.

## Tuning

Gravity, recoil, bullet speed, ammo and the rest are constants at the top of [`shared/game.js`](shared/game.js). Edit, restart the server, refresh both browsers. Screen shake is `SHAKE` at the top of `public/render.js`.

## How it works

- `shared/game.js`: rules and physics at 120 ticks per second, used by both the server and the browsers.
- `server/`: zero-dependency web and WebSocket server. It decides every hit.
- `public/net.js`: runs your own shots immediately and reconciles with the server, so movement has no network delay.
- `public/render.js`, `public/audio.js`: drawing, effects and synthesised sound.

Run the tests with `npm test`.
