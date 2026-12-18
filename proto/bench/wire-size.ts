// The bytes raw output and cellwire frames take with and without per-message
// deflate, from the recordings alone (no browser). Frames are cut at most every
// 16ms of recorded time, which is as often as the paced stream sends.
import path from 'node:path';
import { readFileSync } from 'node:fs';
import zlib from 'node:zlib';
import { LibGhosttyVt, ScreenEncoder } from '../cellwire/src/server';
const vt = await LibGhosttyVt.load(readFileSync(path.join(import.meta.dir, '../cellwire/wasm/ghostty-vt.wasm')));
for (const name of ['htop', 'claude', 'cjk', 'fullscreen', 'bulk']) {
  const d = readFileSync(path.join(import.meta.dir, 'rec', `${name}.rec`));
  const s = vt.create({ cols: 120, rows: 36 }); const e = new ScreenEncoder(s);
  // frames every 16ms of recorded time, as the paced stream would send at most
  let i = 0, nextT = 0, cw = 0, raw = 0, frames = 0;
  const zc = zlib.createDeflateRaw(); const zr = zlib.createDeflateRaw();
  let cwz = 0, rawz = 0; const encMs: number[] = []; let writeMs = 0;
  zc.on('data', (b) => (cwz += b.length)); zr.on('data', (b) => (rawz += b.length));
  const flush = (z: zlib.DeflateRaw) => new Promise<void>((r) => z.flush(zlib.constants.Z_SYNC_FLUSH, () => r()));
  while (i < d.length) {
    const t = d.readDoubleLE(i), len = d.readUInt32LE(i + 8); const c = d.subarray(i + 12, i + 12 + len); i += 12 + len;
    { const t = performance.now(); s.write(c); writeMs += performance.now() - t; } raw += len; zr.write(c); await flush(zr);
    if (t >= nextT || i >= d.length) { const te = performance.now(); const f = e.encode(); encMs.push(performance.now() - te); if (f) { cw += f.length; frames++; zc.write(f); await flush(zc); } nextT = t + 16; }
  }
  const f = e.encode(); if (f) { cw += f.length; zc.write(f); await flush(zc); }
  encMs.sort((a, b) => a - b);
  console.log(name.padEnd(10), 'raw', raw, 'raw+deflate', rawz, '| cellwire', cw, 'cellwire+deflate', cwz, 'frames', frames,
    '| vt write ms', writeMs.toFixed(1), 'encode p50/p95/max ms', encMs[encMs.length >> 1].toFixed(3), encMs[Math.floor(encMs.length * 0.95)].toFixed(3), encMs[encMs.length - 1].toFixed(2));
}
