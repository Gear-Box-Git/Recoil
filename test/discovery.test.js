import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { announce, broadcastAddress, findGame } from '../server/discovery.js';

test('broadcast addresses', () => {
  assert.equal(broadcastAddress({ address: '192.168.1.20', netmask: '255.255.255.0' }), '192.168.1.255');
  assert.equal(broadcastAddress({ address: '10.1.2.3', netmask: '255.255.240.0' }), '10.1.15.255');
});

test('finds an announced game, and gives up when there is none', async () => {
  const port = 47831;
  assert.equal(await findGame({ port, timeout: 200 }), null);
  const host = announce(3456, port);
  await once(host, 'listening');
  const game = await findGame({ port, timeout: 1000 });
  host.close();
  assert.equal(game?.port, 3456);
  assert.equal(game.local, true);
});
