import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULTS, boundsFor, clean, gameUrl, load } from '../app/settings.js';

const display = { bounds: { x: 1920, y: 0, width: 1920, height: 1080 }, workArea: { x: 1920, y: 0, width: 1920, height: 1040 } };

test('settings from the page are validated', () => {
  assert.deepEqual(clean({ mode: 'evil', size: '9x9', lockMouse: 'no', sensitivity: NaN, extra: 1 }), DEFAULTS);
  assert.deepEqual(clean(null), DEFAULTS);
  assert.equal(clean({ sensitivity: 99 }).sensitivity, 3);
  assert.equal(clean({ mode: 'borderless' }, { ...DEFAULTS, size: '1280x720' }).size, '1280x720');
  assert.deepEqual(load('/no/such/file'), DEFAULTS);
});

test('window placement stays on the current display', () => {
  assert.equal(boundsFor({ mode: 'fullscreen', size: '1280x720' }, display), null);
  assert.equal(boundsFor({ mode: 'windowed', size: 'fill' }, display), null);
  assert.deepEqual(boundsFor({ mode: 'borderless', size: 'fill' }, display), display.bounds);
  assert.deepEqual(boundsFor({ mode: 'windowed', size: '1280x720' }, display), { x: 2240, y: 160, width: 1280, height: 720 });
  assert.deepEqual(boundsFor({ mode: 'windowed', size: '2560x1440' }, display), display.workArea);
});

test('game addresses', () => {
  assert.equal(gameUrl('192.168.1.20'), 'http://192.168.1.20:3000');
  assert.equal(gameUrl(' http://Gaming-PC:3001/ '), 'http://gaming-pc:3001');
  for (const bad of ['', 'file:///etc', 'javascript:alert(1)', '1.2.3.4:99999', 'a b', 'http://x/y']) assert.equal(gameUrl(bad), null, bad);
});
