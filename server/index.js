// Command line entry: node server/index.js [port]
import { banner, start } from './app.js';
import { announce } from './discovery.js';

const wanted = process.argv[2] ?? process.env.PORT ?? '3000';
const port = Number(wanted);
if (!/^\d+$/.test(wanted) || port > 65535) {
  console.error(`"${wanted}" is not a valid port. Usage: node server/index.js [port]`);
  process.exit(1);
}
try {
  const game = await start({ port });
  announce(game.port);
  console.log(banner(game.port));
} catch (err) {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${port} is already in use. Is Recoil already running? `
      + `Close it, or pick another port: node server/index.js ${port === 65535 ? 3000 : port + 1}`);
  } else {
    console.error(`Could not start on port ${port}: ${err.message}`);
  }
  process.exit(1);
}
