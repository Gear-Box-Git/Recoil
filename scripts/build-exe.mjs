// Builds dist/Recoil.exe, a single Windows file that needs nothing installed.
// Works from any OS: npm install && npm run build:exe
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit';

if (Number(process.versions.node.split('.')[0]) < 20) throw new Error('Building needs Node 20 or newer.');
process.chdir(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
mkdirSync('dist', { recursive: true });

// 1. The Windows build of the Node.js version running this script (the two must match).
const release = `https://nodejs.org/dist/${process.version}`;
const nodeExe = `dist/node-${process.version}.exe`;
const get = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
};
if (!existsSync(nodeExe)) {
  console.log(`Downloading Node.js ${process.version} for Windows...`);
  const [exe, sums] = await Promise.all([get(`${release}/win-x64/node.exe`), get(`${release}/SHASUMS256.txt`)]);
  const hash = createHash('sha256').update(exe).digest('hex');
  if (!sums.toString().split('\n').includes(`${hash}  win-x64/node.exe`)) throw new Error('node.exe failed its checksum');
  writeFileSync(nodeExe, exe);
}

// 2. Server code as one file, plus the web page files, packed into a blob.
await build({
  entryPoints: ['server/launcher.js'], outfile: 'dist/launcher.cjs', bundle: true, platform: 'node', format: 'cjs',
  target: 'node20', logLevel: 'warning',
  banner: { js: 'const __selfUrl = require("node:url").pathToFileURL(process.execPath).href;' },
  define: { 'import.meta.url': '__selfUrl' },
});
const files = ['shared/game.js', ...readdirSync('public').map((name) => `public/${name}`)];
writeFileSync('dist/sea.json', JSON.stringify({
  main: 'dist/launcher.cjs', output: 'dist/sea.blob', disableExperimentalSEAWarning: true,
  assets: Object.fromEntries(files.map((name) => [name, name])),
}));
execFileSync(process.execPath, ['--experimental-sea-config', 'dist/sea.json'], { stdio: 'inherit' });

// 3. Name and icon, which also drops Node's own signature since it no longer applies.
const exe = NtExecutable.from(readFileSync(nodeExe), { ignoreCert: true });
const resources = NtExecutableResource.from(exe);
const info = Resource.VersionInfo.fromEntries(resources.entries)[0];
const [major, minor, patch] = version.split('.').map(Number);
info.setFileVersion(major, minor, patch, 0);
info.setProductVersion(major, minor, patch, 0);
for (const lang of info.getAllLanguagesForStringValues()) {
  info.setStringValues(lang, { ProductName: 'Recoil', FileDescription: 'Recoil', InternalName: 'Recoil',
    OriginalFilename: 'Recoil.exe', CompanyName: '', LegalCopyright: 'Contains Node.js, see nodejs.org for its license' });
}
info.outputToResourceEntries(resources.entries);
const icon = Data.IconFile.from(pngToIco(readFileSync('scripts/icon.png'))).icons.map((item) => item.data);
for (const group of Resource.IconGroupEntry.fromEntries(resources.entries)) {
  Resource.IconGroupEntry.replaceIconsForResource(resources.entries, group.id, group.lang, icon);
}

// 4. The blob goes in as a resource, and a marker inside node.exe tells it to run the blob.
const blob = readFileSync('dist/sea.blob');
const RCDATA = 10;
resources.entries.push({ type: RCDATA, id: 'NODE_SEA_BLOB', lang: 1033, codepage: 0,
  bin: blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.length) });
resources.outputResource(exe);
const out = Buffer.from(exe.generate());
const fuse = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2:';
const at = out.indexOf(`${fuse}0`);
if (at < 0 || out.indexOf(`${fuse}0`, at + 1) >= 0) throw new Error('Could not find the marker in node.exe');
out.write('1', at + fuse.length);
writeFileSync('dist/Recoil.exe', out);
console.log('Built dist/Recoil.exe');

/** An .ico holding one 256 px PNG. */
function pngToIco(png) {
  const head = Buffer.alloc(22);
  head.writeUInt16LE(1, 2);            // type: icon
  head.writeUInt16LE(1, 4);            // one image; its 0 x 0 size means 256
  head.writeUInt16LE(1, 10);
  head.writeUInt16LE(32, 12);
  head.writeUInt32LE(png.length, 14);
  head.writeUInt32LE(22, 18);
  return Buffer.concat([head, png]);
}
