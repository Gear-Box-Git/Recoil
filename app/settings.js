// Screen settings: validation, storage and where the window goes. No Electron imports, so tests can use it.
import { readFileSync, writeFileSync } from 'node:fs';

export const MODES = ['fullscreen', 'borderless', 'windowed'];
export const SIZES = ['fill', '1280x720', '1600x900', '1920x1080', '2560x1440'];
export const DEFAULTS = { mode: 'fullscreen', size: 'fill', lockMouse: true, sensitivity: 1 };

/** Keeps only known, valid values: the page that sends these may come from another computer. */
export function clean(input, current = DEFAULTS) {
  const s = { ...current };
  if (MODES.includes(input?.mode)) s.mode = input.mode;
  if (SIZES.includes(input?.size)) s.size = input.size;
  if (typeof input?.lockMouse === 'boolean') s.lockMouse = input.lockMouse;
  if (Number.isFinite(input?.sensitivity)) s.sensitivity = Math.min(3, Math.max(0.2, input.sensitivity));
  return s;
}

export function load(file) {
  try { return clean(JSON.parse(readFileSync(file, 'utf8'))); } catch { return { ...DEFAULTS }; }
}

export function save(file, settings) {
  try { writeFileSync(file, JSON.stringify(settings)); } catch { /* not worth interrupting a game for */ }
}

/** Window rectangle for a mode on a display, or null when the window should be maximised or fullscreen. */
export function boundsFor({ mode, size }, display) {
  if (mode === 'fullscreen' || (mode === 'windowed' && size === 'fill')) return null;
  if (size === 'fill') return display.bounds;
  const area = mode === 'windowed' ? display.workArea : display.bounds;
  const [w, h] = size.split('x').map(Number);
  const width = Math.min(w, area.width), height = Math.min(h, area.height);
  return { x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + (area.height - height) / 2), width, height };
}

/** "192.168.1.20", "192.168.1.20:3001" or the full link -> URL of the game, or null. */
export function gameUrl(text) {
  const m = /^\s*(?:http:\/\/)?([a-z0-9.-]{1,253})(?::(\d{1,5}))?\/?\s*$/i.exec(String(text));
  if (!m) return null;
  const port = Number(m[2] ?? 3000);
  return port > 0 && port < 65536 ? `http://${m[1].toLowerCase()}:${port}` : null;
}
