import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { test } from 'node:test';
import { fingerprint, isDroppable, newCode, parseCode } from '../public/p2p.js';

globalThis.crypto ??= webcrypto;         // Node 18

test('invite codes survive being typed by hand', () => {
  for (let i = 0; i < 200; i++) {
    const code = newCode();
    assert.match(code, /^[B-Z2-9]{4}-[B-Z2-9]{4}$/);
    assert.equal(parseCode(code), code);
    assert.equal(parseCode(` ${code.toLowerCase().replace('-', '')} `), code);
    assert.equal(parseCode(code.replace('-', ' ')), code);
  }
});

test('addresses are not mistaken for invite codes', () => {
  for (const text of ['', '192.168.1.20', '192.168.1.20:3000', 'gaming-pc', 'BCDF-234', 'BCDF-23456', 'ABCD-2345']) {
    assert.equal(parseCode(text), null, text);
  }
});

test('the rules fingerprint notices changes but not line endings', () => {
  assert.equal(fingerprint('a\nb'), fingerprint('a\r\nb'));
  assert.notEqual(fingerprint('GRAVITY = 430'), fingerprint('GRAVITY = 431'));
});

test('only messages that go stale may be lost', () => {
  const droppable = (msg) => isDroppable(JSON.stringify(msg));
  assert.ok(droppable({ t: 'aim', a: 1 }));
  assert.ok(droppable({ t: 'snap', s: {}, e: [] }));
  assert.ok(!droppable({ t: 'snap', s: {}, e: [{ type: 'death' }] }));
  for (const t of ['fire', 'ready', 'rematch', 'welcome', 'lobby']) assert.ok(!droppable({ t }), t);
});
